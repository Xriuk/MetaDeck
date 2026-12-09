import { call, callable, fetchNoCors, FileSelectionType, openFilePicker } from "@decky/api";
import Logger from "../../../logger";
import { t, getLanguageTitle, getCurrentLanguage, type Language, getAutoLanguageOptions, isValidLanguage } from "../../../useTranslations";
import type { ProviderConfig, ProviderCache } from "../../Provider";
import { AchievementsProvider } from "../AchievementsProvider";
import { SteamAppTypeShortcut, type AchievementsData, type IDDictionary } from "../../../Interfaces";
import { getUserTrophiesEarnedForTitle, type AuthTokensResponse, type UserThinTrophy } from "psn-api";
import { copyToClipboard, fetchNoCorsLegacyTimeout, getAppDetails, getAppHeader, toasterToast } from "../../../util";
import { getLaunchCommand, romRegex } from "../../../shortcuts";
import { rpcs3RomPathRegex, type MultiIdRPCS3Resolver } from "../../resolvers/MultiId/MultiIdRPCS3Resolver";
import { SiPlaystation3 } from "react-icons/si";
import { useState } from "react";
import { useMetaDeckState } from "../../../MetaDeckState";
import { DialogButton, DialogControlsSection, DialogControlsSectionHeader, Dropdown, Field, TextField, Toggle } from "@decky/ui";
import React from "react";
import { Markdown } from "../../../markdown";
import { RAWGMetadataProvider } from "../../metadata/providers/RAWGMetadataProvider";
import { cloneDeep } from "lodash-es";
import { separator } from "../../resolvers/MultiId/MultiIdResolver";
import { closest, distance } from "fastest-levenshtein";
import { IdOverrideComponent } from "../../IdOverrideComponent";
import rpcs3Profile from '../../../../../assets/rpcs3-profile.jpg';

const psnHeaders = {
	"Content-Type": "application/x-www-form-urlencoded",
	Authorization: "Basic MDk1MTUxNTktNzIzNy00MzcwLTliNDAtMzgwNmU2N2MwODkxOnVjUGprYTV0bnRCMktxc1A="
};

type SerialStationStoreProducts = {
	items: {
		id: string;
		localization?: {
			name?: string;
			release_date?: string; // ISO timestamp
		};
	}[];
};

// https://www.psdevwiki.com/ps3/Languages
export const ps3Languages = {
	'ja': '00',
	'en': '01', // US
	'fr': '02',
	'es': '03',
	'de': '04',

	'it': '05',
	'nl': '06',
	'pt': '07',
	'ru': '08',
	'ko': '09',

	'ch': '10', // Country
	'zh': '11',
	'fi': '12',
	'sv': '13',
	'da': '14',

	'no': '15',
	'pl': '16',
	'br': '17', // Country
	'gb': '18', // Country (UK)
	'tr': '19'
} as const;

// Hierarchy: set > group (gid) (000 + N) > trophies
// ICON0.PNG - Base game icon
// GR001.PNG - Group icon
// TROP000.PNG - Trophy icon
export type PlayStationTrophies = {
	npcommid?: string;
	game?: {
		name?: string;
		detail?: string;
	};
	groups?: {
		id: string;
		name?: string;
		detail?: string;
		content_ids?: string[]; // RAP files to check for ownership/installation of DLC
	}[];
	trophies: {
		id: string;
		pid: string;
		gid?: string; // If non null is named dlc
		hidden?: boolean;
		type: 'P' | 'G' | 'S' | 'B';
		name: string;
		detail?: string;

		icon: string;
	}[];
	rarity?: Pick<UserThinTrophy, 'trophyId' | 'trophyEarnedRate'>[];
};

export type PlaystationTrophyStatus = {
	unlocked?: boolean;
	unlock_time_utc?: number; // UNIX timestamp
};

export type PlayStationTrophiesStats = PlayStationTrophies & {
	progress?: Record<string, PlaystationTrophyStatus>
};

export interface RPCS3AchievementsProviderConfig extends ProviderConfig<'rpcs3_npwr'>{
	// Like /home/deck/Emulation/storage/rpcs3/dev_hdd0/home/00000001
	user_path: string;
	// https://github.com/justin-delano/PlayniteAchievements/blob/24b1bcab770277a645ef93f52795823739e0ae0e/source/Providers/RPCS3/Rpcs3TrophyParser.cs#L789
	language: keyof typeof ps3Languages | null; // null will try to guess or fallback to english
	psn_npsso: string; // 64-chars token to access PSN API

	trophy_categories: boolean;
	trophy_sets: boolean; // Multiple trophy sets
	trophy_sets_single_platinum: boolean; // Show a single platinum group instead of one for each trophy set
	trophy_groups: boolean; // Multiple groups inside one trophy set (Main (000) + ...)

	dlc_ownership: boolean; // If true will check if the DLCs in trophy groups are owned/installed
	dlc_overrides: IDDictionary; // Packed appId and dlcId: ''
}

export interface RPCS3AchievementsProviderCache extends ProviderCache{
	game_trophies: Record<number, Record<string, PlayStationTrophies> | null>; // Cached without icons, or from RAWG, for each trophy id
}

/**
 * Retrieves trophies from RPCS3 for installed games and folders, even not yet installed trophies
 * (for games which have not been run yet), and optionally retrieves trophies rarity from PSN
 */
export class RPCS3AchievementsProvider extends AchievementsProvider<'rpcs3'>{
	identifier = "rpcs3" as const;
	title = t("providerCompatdataRPCS3");

	logger = new Logger(this.identifier);

	private rpcs3_get_all_trophies_game = callable<[string, typeof ps3Languages[keyof typeof ps3Languages]], string>("rpcs3_get_all_trophies_game");
	private rpcs3_get_trophy_icon_game = callable<[string, string], string>("rpcs3_get_trophy_icon_game");
	private rpcs3_get_group_icon_game = callable<[string, string], string>("rpcs3_get_group_icon_game");

	private _username?: string;
	private _psnTokens?: AuthTokensResponse;
	private _psnTokensExpiration?: Date;

	private _rawgProvider?: RAWGMetadataProvider;
	get rawgProvider(): RAWGMetadataProvider{
		if(!this._rawgProvider){
			this._rawgProvider = this.state.modules.metadata.providers.find(p => p instanceof RAWGMetadataProvider);
			if(!this._rawgProvider)
				this._rawgProvider = new RAWGMetadataProvider(this.state.modules.metadata);
		}

		return this._rawgProvider;
	}

	get rpcs3Resolver(): MultiIdRPCS3Resolver{
		return this.state.resolvers.rpcs3;
	}

	override get isValid(): boolean {
		return super.isValid && !!this.userPath && !!this.resolvers[0].hddPath;
	}


	get userPath(): string{
		return this.config.user_path;
	}

	set userPath(data: string){
		this.config.user_path = data;
		void this.saveConfig();
	}

	get language(): keyof typeof ps3Languages{
		return this.config.language
			?? this.getDefaultLanguage();
	}

	set language(language: keyof typeof ps3Languages | null){
		let current = this.language;
		this.config.language = language;
		void this.saveConfig();

		if(current != this.language)
			void this.clearModuleCache();
	}

	get PSNNPSSO(): string
	{
		return this.config.psn_npsso;
	}

	set PSNNPSSO(data: string)
	{
		this.config.psn_npsso = data;
		void this.saveConfig();
	}


	get trophyCategories(): boolean{
		return this.config.trophy_categories;
	}

	set trophyCategories(data: boolean){
		let current = this.trophyCategories;
		this.config.trophy_categories = data;
		void this.saveConfig();

		if(current != data)
			void this.clearModuleCache();
	}

	get trophySets(): boolean{
		return this.config.trophy_sets;
	}

	set trophySets(data: boolean){
		let current = this.trophySets;
		this.config.trophy_sets = data;
		void this.saveConfig();

		if(current != data)
			void this.clearModuleCache();
	}

	get trophySetsSinglePlatinum(): boolean{
		return this.config.trophy_sets_single_platinum;
	}

	set trophySetsSinglePlatinum(data: boolean){
		let current = this.trophySetsSinglePlatinum;
		this.config.trophy_sets_single_platinum = data;
		void this.saveConfig();

		if(current != data)
			void this.clearModuleCache();
	}

	get trophyGroups(): boolean{
		return this.config.trophy_groups;
	}

	set trophyGroups(data: boolean){
		let current = this.trophyGroups;
		this.config.trophy_groups = data;
		void this.saveConfig();

		if(current != data)
			void this.clearModuleCache();
	}


	get dlcOwnership(): boolean{
		return this.config.dlc_ownership;
	}

	set dlcOwnership(data: boolean){
		let current = this.dlcOwnership;
		this.config.dlc_ownership = data;
		void this.saveConfig();

		if(current != data)
			void this.clearModuleCache();
	}

	get dlcOverrides(): IDDictionary{
		return this.config.dlc_overrides;
	}

	set dlcOverrides(data: IDDictionary)
	{
		let current = this.dlcOverrides;
		this.config.dlc_overrides = data;
		void this.saveConfig();

		if(current != data)
			void this.clearModuleCache();
	}


	get gameTrophies(): Record<number, Record<string, PlayStationTrophies> | null>{
		return this.cache.game_trophies;
	}

	private getDefaultLanguage(): keyof typeof ps3Languages{
		let lang = getCurrentLanguage();
		
		// Try matching the full language
		if((ps3Languages as any)[lang])
			return lang as any;

		// Try matching specific cases 
		if(lang === "es419")
			return "es";
		else if(lang === "ptBr")
			return "br";
		else if(lang === "zhCn")
			return "zh";
		else if(lang === "zhTw")
			return "ch";

		// Default to english
		return "en";
	}

	private async checkUserPath(silent = false){
		if(!this.userPath)
			return;

		
		try{
			this._username = await call<[string], string | null>("rpcs3_check_user_path", this.userPath) ?? undefined;
			if(!this._username)
				throw new Error("");

			if(!this.resolvers[0].hddPath)
				this.resolvers[0].hddPath = this.userPath.split('/dev_hdd0/home/')[0] + '/dev_hdd0';
		}
		catch{
			if(!silent){
				toasterToast(t("rpcs3PathError"), this);

				this.userPath = "";
				if(this.resolvers[0].hddPath)
					this.resolvers[0].hddPath = "";
			}
		}
	}

	override async mount(): Promise<void> {
		await this.checkUserPath();

		if(this.PSNNPSSO){
			try{
				const accessCodeResponse = await DeckyPluginLoader.legacyFetchNoCors(
					'https://ca.account.sony.com/api/authz/v3/oauth/authorize?' + new URLSearchParams({
						access_type: "offline",
						client_id: "09515159-7237-4370-9b40-3806e67c0891",
						redirect_uri: "com.scee.psxandroid.scecompcall://redirect",
						response_type: "code",
						scope: "psn:mobile.v2.core psn:clientapp"
					}).toString(),
					{
						method: 'GET',
						headers: {
							Cookie: `npsso=${this.PSNNPSSO}`
						},
						allow_redirects: false
					});
				if(!accessCodeResponse.success || typeof accessCodeResponse.result === 'string' || !accessCodeResponse.result?.headers["Location"]?.includes("?code=")){
					toasterToast(t("apiKeyError"), this);

					this.PSNNPSSO = "";
				}
				else{
					const accessCode = new URLSearchParams(accessCodeResponse.result.headers["Location"]!.split("redirect/")[1]).get('code')!;
					const psnTokens = await (await fetchNoCors('https://ca.account.sony.com/api/authz/v3/oauth/token', {
						method: 'POST',
						headers: psnHeaders,
						body: new URLSearchParams({
							code: accessCode,
							redirect_uri: "com.scee.psxandroid.scecompcall://redirect",
							grant_type: "authorization_code",
							token_format: "jwt"
						}).toString()
					})).json();
					this._psnTokens = {
						accessToken: psnTokens.access_token,
						expiresIn: psnTokens.expires_in,
						idToken: psnTokens.id_token,
						refreshToken: psnTokens.refresh_token,
						refreshTokenExpiresIn: psnTokens.refresh_token_expires_in,
						scope: psnTokens.scope,
						tokenType: psnTokens.token_type
					};
					this._psnTokensExpiration = new Date();
					this._psnTokensExpiration.setSeconds(this._psnTokensExpiration.getSeconds() + this._psnTokens.expiresIn - 10);
				}
			}
			catch{
				toasterToast(t("apiKeyError"), this);

				this.PSNNPSSO = "";
			}
		}
	}

	override async provide(appId: number): Promise<AchievementsData | undefined> {
		if(this.gameTrophies[appId] === null)
			return undefined;
		
		// Trophy ids match trophy folders/files
		const trophyIds = (await this.resolve(appId))?.toString().split(separator);
		if(!trophyIds?.length){
			this.gameTrophies[appId] = null;
			return undefined;
		}

		const details = await getAppDetails(appId);
		if (!details){
			this.gameTrophies[appId] = null;
			return undefined;
		}
		
		const launchCommand = getLaunchCommand(details);
		const rom = launchCommand.match(romRegex)?.[0];
		if(!rom){
			this.gameTrophies[appId] = null;
			return undefined;
		}

		let romFolder = rom.match(new RegExp(rpcs3RomPathRegex))?.[1];
		
		// Resolved id is multi, the first one is the actual title id of the installed game
		let titleIds = (await this.rpcs3Resolver.resolve(appId))?.toString().split(separator);
		let titleId = titleIds?.[0];
		
		// Retrieve from cache first, since trophies data does not change
		let trophies: Record<string, PlayStationTrophiesStats> = {}; // Trophies for each id
		let fromGameFolder: Record<string, boolean> = {}; // True if retrieved from game folder (0 achieved)
		let notCached: string[] = []; // List of not previously cached trophy ids
		for(let trophyId of trophyIds){
			if(this.gameTrophies[appId]?.[trophyId])
				trophies[trophyId] = cloneDeep(this.gameTrophies[appId][trophyId]);
			else {
				// Try retrieving the trophies from the user directory first
				let result = await call<[string, string], string>("rpcs3_get_all_trophies_user", this.userPath, trophyId) ?? null;
				trophies[trophyId] = JSON.parse(result ?? '{}') as PlayStationTrophies;

				// If we found nothing we search the game folder
				if(!trophies[trophyId].trophies?.length){
					if(romFolder)
						result = await this.rpcs3_get_all_trophies_game(romFolder + "/TROPDIR/" + trophyId + "/TROPHY.TRP", ps3Languages[this.language]) ?? null;
					else{
						if(titleId)
							result = await this.rpcs3_get_all_trophies_game(this.resolvers[0].hddPath + "/game/" + titleId + "/TROPDIR/" + trophyId + "/TROPHY.TRP", ps3Languages[this.language]) ?? null;
						else
							result = '';
					}

					if(result){
						trophies[trophyId] = JSON.parse(result ?? '{}') as PlayStationTrophies;
						fromGameFolder[trophyId] = true;
					}
				}

				if(trophies[trophyId].trophies?.length)				
					notCached.push(trophyId);
			}
		}

		// Retrieve trophies rarity, from PSN or RAWG,
		// Also if we have RAWG we retrieve trophies icons to save on data size instead of using base 64,
		// Also retrieve DLCs to map to RAP files
		if(notCached.length){
			if(!this.gameTrophies[appId])
				this.gameTrophies[appId] = {};

			let psnAccessToken = await this.getPsnAccessToken();
			if(psnAccessToken){
				// Try PSN accounts with most PS3 games/trophies in order (https://psnprofiles.com/leaderboard/ps3),
				// since PSN API requires an account to see trophies rarity but the we have no official user here...
				const psnAccounts = [
					'69542030923328854',
					'8477639012129454573',
					'7390413838940571081'
				];
				for(let trophyId of notCached){
					for(let accountId of psnAccounts){
						try{
							// npServiceName=trophy: PS3, PS4, PS Vita trophies
							let rarity: Awaited<ReturnType<typeof getUserTrophiesEarnedForTitle>> = await (await fetchNoCorsLegacyTimeout(
								`https://m.np.playstation.com/api/trophy/v1/users/${accountId}/npCommunicationIds/${trophyId}/trophyGroups/all/trophies?npServiceName=trophy`,
								'GET',
								{
									headers: {
										Authorization: `Bearer ${psnAccessToken}`,
										"Content-Type": "application/json",
									}
								})).json();
							if(rarity.trophies.length){
								trophies[trophyId].rarity = rarity.trophies;
								this.logger.debug(`${appId} rarity: `, trophies[trophyId].rarity);
								break;
							}
						}
						catch{ }
					}
				}
			}
			if(this.rawgProvider.enabled && this.rawgProvider.apiKey){
				const rawgAchievements = await this.rawgProvider.getAchievementsForGame(appId);

				// If we have trophies we'll need to match them with local ones, but we need english titles
				if(rawgAchievements?.length){
					let trophiesNames: Record<string, Record<string, string>> = {}; // trophyId: { English name: trophy id ("001", "002") }
					if(this.language === 'en' || this.language === 'gb'){
						for(let trophyId of notCached){
							trophiesNames[trophyId] = {};

							for(let trophy of trophies[trophyId].trophies){
								trophiesNames[trophyId][trophy.name] = trophy.id;
							}
						}
					}
					else{
						for(let trophyId of notCached){
							let result: string;
							if(romFolder)
								result = await this.rpcs3_get_all_trophies_game(romFolder + "/TROPDIR/" + trophyId + "/TROPHY.TRP", ps3Languages['en']) ?? null;
							else{
								if(titleId)
									result = await this.rpcs3_get_all_trophies_game(this.resolvers[0].hddPath + "/game/" + titleId + "/TROPDIR/" + trophyId + "/TROPHY.TRP", ps3Languages['en']) ?? null;
								else
									result = '';
							}

							if(result){
								trophiesNames[trophyId] = {};

								let englishTrophies = JSON.parse(result ?? '{}') as PlayStationTrophies;
								for(let trophy of englishTrophies.trophies){
									trophiesNames[trophyId][trophy.name] = trophy.id;
								}
							}
						}
					}

					if(Object.keys(trophiesNames).length){
						this.logger.debug("Matching RAWG achievements with names", rawgAchievements, trophiesNames);
						for(let trophyId of notCached){
							let setTrophies = !trophies[trophyId].rarity;
							if(setTrophies)
								trophies[trophyId].rarity = [];
							for(let achievement of rawgAchievements){
								let trophyTrophyId = trophiesNames[trophyId][achievement.name];

								if(!trophyTrophyId)
									continue;

								if(setTrophies){
									trophies[trophyId].rarity!.push({
										trophyId: parseInt(trophyTrophyId, 10),
										trophyEarnedRate: achievement.percent
									});
								}

								trophies[trophyId].trophies.find(t => t.id === trophyTrophyId)!.icon = achievement.image;
							}
						}
						this.logger.debug("Achievements not matched:", Object.entries(trophies).filter(t => t[1].trophies.some(t => !t.icon)));
					}
				}
			}

			// Retrieve the list of DLCs for the game
			let dlcs = notCached.reduce((acc, t) => acc + (trophies[t].groups?.length ?? 0), 0);
			let titleIdProducts: Record<string, SerialStationStoreProducts['items']> = {};
			if(dlcs && titleIds?.length){
				for(let titleId of titleIds){
					let products: SerialStationStoreProducts['items'] = [];
					let offset = 0;
					while(true){
						let response = await fetchNoCors('https://api.serialstation.com/v1/store/products?' + new URLSearchParams({
							top_category: 'ADD_ON',
							title_id_search: titleId,
							limit: '100',
							offset: offset.toString()
						}).toString());
						if(!response.ok)
							break;

						let body: SerialStationStoreProducts = await response.json();
						products.push(...body.items);

						if(body.items.length < 100)
							break;
						else
							offset += 100;
					}

					if(products.length >= dlcs)
						titleIdProducts[titleId] = products;
				}

				this.logger.debug(`${appId} DLCs: `, titleIdProducts);
			}

			for(let trophyId of notCached){
				if(trophies[trophyId].groups?.length){
					for(let group of trophies[trophyId].groups){
						let name = ((group.name ?? '') + (group.detail ?? '')).toLowerCase(); // Lowercase for efficiency
						if(!name)
							continue;

						// Retrieve the closest DLCs by name
						try{
							group.content_ids = Object.values(titleIdProducts)
								.flatMap(products => {
									let productsWithNames = products
										.filter(p => !!p.localization?.name!);
									let closestName = closest(name, productsWithNames.map(p => p.localization!.name!.toLowerCase()));
									// If the distance is the same as the length then it is completely unrelated (eg: a different alphabet)
									return closestName && distance(name, closestName) < name.length ?
										productsWithNames
											.filter(p => p.localization?.name?.toLowerCase() === closestName)
											.map(p => p.id) :
										[];
								});
						}
						catch{
							continue;
						}
					}
				}

				if(trophies[trophyId].trophies.length)
					this.gameTrophies[appId][trophyId] = cloneDeep(trophies[trophyId]);
			}

			if(!Object.keys(this.gameTrophies[appId]).length)
				this.gameTrophies[appId] = null;
		}

		if(!Object.keys(trophies).length){
			if(!notCached.length)
				this.gameTrophies[appId] = null;
			
			return undefined;
		}

		// Retrieve trophies icons if needed
		for(let trophyId of trophyIds){
			for(let trophy of trophies[trophyId].trophies){
				if(!trophy.icon){
					// Retrieve from user folder first, then default to game
					if(!fromGameFolder[trophyId])
						trophy.icon = await call<[string, string, string], string>("rpcs3_get_trophy_icon_user", this.userPath, trophyId, trophy.id) ?? '';
					
					if(!trophy.icon){
						if(romFolder)
							trophy.icon = await this.rpcs3_get_trophy_icon_game(romFolder + "/TROPDIR/" + trophyId + "/TROPHY.TRP", trophy.id) ?? '';
						else if(titleId)
							trophy.icon = await this.rpcs3_get_trophy_icon_game(this.resolvers[0].hddPath + "/game/" + titleId + "/TROPDIR/" + trophyId + "/TROPHY.TRP", trophy.id) ?? '';
					}
				}
			}
		}

		// Retrieve progress for non-game trophies (actually played)
		for(let trophyId of trophyIds){
			if(!fromGameFolder[trophyId] && trophies[trophyId]){
				let result = await call<[string, string], string>("rpcs3_get_all_trophies_status", this.userPath, trophyId) ?? null;
				trophies[trophyId].progress = JSON.parse(result ?? '{}') as Record<string, PlaystationTrophyStatus>;
				this.logger.debug(`${appId} (${trophyId}) progress: `, trophies.progress);
			}
			else
				this.logger.debug(`${appId} (${trophyId}) no progress yet`);
		}

		let result: AchievementsData = {
			title: details.strDisplayName,
			id: trophyIds.join(', '),

			groups: []
		};

		let ownedDlcOverrides = Object.keys(this.dlcOverrides)
			.map(id => this.module.unpackAppAndDlcIds(+id))
			.filter(([a, _]) => a === appId)
			.map(([_, d]) => d);

		// (Base game, DLCs, generic DLCs) x N
		let multipleSets = (trophyIds.length > 1 && this.trophySets);
		let hasSinglePlatinumSet = this.trophyCategories && multipleSets && this.trophySetsSinglePlatinum;
		let multipleGroups = Object.values(trophies).some(t => t.groups?.length ||
			t.trophies.some(tt => tt.gid != null)) && this.trophyGroups;
		let i = 0;
		let baseGame = -1;
		for(let trophyId of trophyIds){
			let isBaseSet = trophyId === trophyIds[0];

			// Prepare groups and retrieve absolute indexes
			let groups: NonNullable<(typeof trophies)[number]['groups']> = [];
			// Base game
			if(isBaseSet || multipleSets){
				groups.push({
					id: null!,
					name: ''
				});
				if(baseGame === -1)
					baseGame = i;
			}
			// DLCs
			if(multipleGroups && trophies[trophyId].groups)
				groups.push(...trophies[trophyId].groups);

			let trophySetName = (trophies[trophyId].game?.name ?? trophyId);

			// If multipleSets is false but multipleGroups is true we use the "base game" set (0) and "generic dcls" group of the first
			for(let group of groups){
				let isBaseGroup = group.id == null;

				// Trophy Set 1 - DLCs
				// Trophy Set 1 - Group 1
				// ...
				let groupNameOrId = (group?.name ?? ((!multipleSets ? trophyId + '_' : '') + group.id));
				let groupName = (multipleSets ? (trophySetName + (!isBaseGroup ? ' - ' : '')) : '') +
					groupNameOrId;

				// Add DLCs
				let dlcIndex: number | undefined;
				if(!isBaseGroup){
					let dlc = {
						name: groupNameOrId
					} as NonNullable<AchievementsData['dlcs']>[number];

					result.dlcs ??= [];
					result.dlcs.push(dlc);
					dlcIndex = result.dlcs.length-1;
					
					// Check if the DLC is owned, if we have no content ids we cannot verify so we consider it owned
					let isOwned = !this.dlcOwnership || !group.content_ids?.length || ownedDlcOverrides.includes(dlcIndex);
					if(!isOwned){
						for(let content_id of group.content_ids!){
							isOwned = await call<[string, string], boolean>("rpcs3_check_rap_file", this.userPath, content_id);
							if(isOwned)
								break;
						}
					}
					dlc.owned = isOwned;

					if(!fromGameFolder[trophyId])
						dlc.image = await call<[string, string, string], string>("rpcs3_get_group_icon_user", this.userPath, trophyId, group.id) ?? '';

					if(!dlc.image){
						if(romFolder)
							dlc.image = await this.rpcs3_get_group_icon_game(romFolder + "/TROPDIR/" + trophyId + "/TROPHY.TRP", group.id) ?? '';
						else if(titleId)
							dlc.image = await this.rpcs3_get_group_icon_game(this.resolvers[0].hddPath + "/game/" + titleId + "/TROPDIR/" + trophyId + "/TROPHY.TRP", group.id) ?? '';
					}

					if(!dlc.image)
						dlc.image = getAppHeader(appId);
				}
				
				// Add groups
				// 1 + ... + 1 sets (trophyCategories=false)
				// 1 + 4 + ... + 1 + 4 sets (trophyCategories=true)
				result.groups.push({
					name: groupName,
					dlc: dlcIndex,
					achievements: []
				});
				if(this.trophyCategories){
					if(!multipleSets && multipleGroups && isBaseGroup)
						groupName = t("defaultAchievementSet");
					let baseName = (multipleSets || multipleGroups ? `${groupName} - ` : '');
					let platinum: (typeof result.groups)[number] = {
						name: ((!this.trophySetsSinglePlatinum || !isBaseGroup) ? baseName : '') + t("rpcs3TrophiesSetPlatinum"),
						dlc: dlcIndex,
						achievements: []
					};

					// We bring the single platinum to the top for multiple trophy sets
					if(hasSinglePlatinumSet)
						result.groups.push(platinum);
					result.groups.push(
						{
							name: baseName + t("rpcs3TrophiesSetBronze"),
							dlc: dlcIndex,
							achievements: []
						},
						{
							name: baseName + t("rpcs3TrophiesSetSilver"),
							dlc: dlcIndex,
							achievements: []
						},
						{
							name: baseName + t("rpcs3TrophiesSetGold"),
							dlc: dlcIndex,
							achievements: []
						}
					);
					if(!hasSinglePlatinumSet)
						result.groups.push(platinum);
				}
			}

			// Add trophies
			for(let trophy of trophies[trophyId].trophies){
				// Check in which group the trophy would fall in,
				// >= 0 the offset is local (multipleSets and multipleGroups),
				// < 0 the offset is absolute (negated) - 1 (multipleGroups)
				let trophyGroupId = 0;
				let groupName: string | undefined;
				if(this.trophySetsSinglePlatinum && trophy.type === 'P' && baseGame !== -1)
					trophyGroupId = -(baseGame + 1);
				else if(multipleGroups){
					// DLC
					// Global base game
					// https://github.com/justin-delano/PlayniteAchievements/blob/8d0b23da5f3c9abf20134e2724175ddcbaadc75d/source/Providers/RPCS3/Rpcs3Scanner.cs#L2811-L2824
					if(trophy.gid != null && trophy.gid !== '0' && trophy.gid !== '000' && trophy.gid !== 'default' && trophy.gid !== 'base'){
						trophyGroupId = groups.findIndex(g => g.id === trophy.gid);
						let dlc = result.groups[i + trophyGroupId]?.dlc;
						groupName = (dlc !== undefined ? result.dlcs?.[dlc]?.name : undefined);
					}
					else if(!multipleSets && baseGame !== -1)
						trophyGroupId = -(baseGame + 1);
				}

				let groupId = (trophyGroupId >= 0 ?
						(multipleSets || multipleGroups ? i : 0) + trophyGroupId :
						(-trophyGroupId - 1)) *
					(this.trophyCategories ? 5 : 1);

				//this.logger.debug(`${appId} trophy group`, trophy.id, trophy.gid, trophyGroupId, groupId);
				
				let achieved = trophies[trophyId].progress?.[trophy.id]?.unlocked === true;

				let trophyIdInt = parseInt(trophy.id, 10);
				let rate = trophies[trophyId].rarity?.find(t => t.trophyId === trophyIdInt)?.trophyEarnedRate;

				let trophyCategory: string | undefined = undefined;
				if(this.trophyCategories){
					if(hasSinglePlatinumSet)
						groupId += 1;

					switch(trophy.type){
					case 'B':
						groupId += 1;
						if(!this.module.hasAchievementSetsSupport)
							trophyCategory = "🟧";
						break;
					case 'S':
						groupId += 2;
						if(!this.module.hasAchievementSetsSupport)
							trophyCategory = "⬜";
						break;
					case 'G':
						groupId += 3;
						if(!this.module.hasAchievementSetsSupport)
							trophyCategory = "🟨";
						break;
					case 'P':
						if(!hasSinglePlatinumSet)
							groupId += 4;
						if(!this.module.hasAchievementSetsSupport)
							trophyCategory = "💎";
						break;
					}
				}

				result.groups[groupId].achievements.push({
					bAchieved: achieved,
					bHidden: trophy.hidden === true,
					flAchieved: rate ? parseFloat(rate) : 0,
					rtUnlocked:
						(achieved && trophies[trophyId].progress?.[trophy.id]?.unlock_time_utc) ?
							trophies[trophyId].progress[trophy.id].unlock_time_utc! :
							0,
					strDescription: [
						(!this.module.hasAchievementSetsSupport ? groupName :
							(multipleSets && this.trophySetsSinglePlatinum && trophy.type === 'P' && baseGame !== -1 ? trophySetName : undefined)),
						trophyCategory,
						trophy.detail
					].filter(d => d).join(' - '),
					strID: trophyId + "_" + trophy.id,
					strImage: trophy.icon,
					strName: trophy.name
				});
			}

			i += groups.length;
		}

		//this.logger.debug(`${appId} DLCs`, dlcs);

		return result;
	}

	// Used for DLC overrides, backwards compatible
	protected override async onOverridesChange(oldOverrides: IDDictionary, newOverrides: IDDictionary): Promise<void> {
		// Retrieve changed ids: new values, values with changed ids and removed values,
		// and unpack the actual app ids
		let changedIds = Object.entries(newOverrides)
			.filter(([a, i]) => oldOverrides[a as any] !== i)
			.map(([a, _]) => a as unknown as number)
			.concat(Object.keys(oldOverrides).filter(a => !newOverrides[a as any]) as unknown as number[])
			.map(a => this.module.unpackAppAndDlcIds(+a)[0]);

		// Remove cache, not re-fetching because there might be a lot of entries, they will be fetched as needed
		await this.state.settings.runInDisabledSaveState(async () => {
			for(let changedId of changedIds){
				await this.module.removeCache(changedId);
			}
		});

		await this.saveCache();
	}

	override icon = <SiPlaystation3/>;

	override settingsComponent = (props?: { inherited?: boolean }) => {
		const { loadingData } = useMetaDeckState();
		const [userPath, setUserPath] = useState(this.userPath);
		const [username, setUsername] = useState(this._username);
		const [language, setLanguage] = useState(this.config.language);
		const [PSNNPSSO, setPSNNPSSO] = useState(this.PSNNPSSO);

		const [trophyCategories, setTrophyCategories] = useState(this.trophyCategories);
		const [trophySets, setTrophySets] = useState(this.trophySets);
		const [trophySetsSinglePlatinum, setTrophySetsSinglePlatinum] = useState(this.trophySetsSinglePlatinum);
		const [trophyGroups, setTrophyGroups] = useState(this.trophyGroups);

		const [dlcOwnership, setDlcOwnership] = useState(this.dlcOwnership);
		const [dlcOverrides, setDlcOverrides] = useState(this.dlcOverrides);

		const authUrl = "https://www.playstation.com";
		const tokenUrl = "https://ca.account.sony.com/api/v1/ssocookie";

		const markdown = t("rpcs3UserPathDesc")
				.replace("{rpcs3Path}", '/home/deck/Emulation/storage/rpcs3/dev_hdd0/home/<00000001>')
				.replace("{rpcs3File}", 'localusername') + "  \n" + 
			t("rpcs3UserPathInstructions") + "  \n" + 
			`![RPCS3 User Accounts](${rpcs3Profile})`;

		const check = async () => {
			await this.checkUserPath(true);
			if(this._username !== username)
				setUsername(this._username);
		};
		void check();

		const setUserAndHddPath = (user: string) => {
			if(user && user.endsWith('/'))
				user = user.substring(0, user.length-1);
			setUserPath(user);
			this.userPath = user;
			this.resolvers[0].hddPath = user ? user.split('/dev_hdd0/home/', 1)[0] + '/dev_hdd0' : '';

			if(user && user.length >= 'rpcs3/dev_hdd0/home/00000001'.length)
				void check();
		};

		const languageTitle = (language: keyof typeof ps3Languages) => {
			// getDefaultLanguage can return undefined if no language was loaded
			if(!language)
				return '';

			let finalLanguage: Language;
			if(language === 'br')
				finalLanguage = "ptBr";
			else if(language === 'zh')
				finalLanguage = 'zhCn';
			else if(language === 'ch')
				finalLanguage = 'zhTw';
			else if(language === 'gb')
				finalLanguage = 'en';
			else
				finalLanguage = language;

			return (isValidLanguage(finalLanguage) ? getLanguageTitle(finalLanguage) : finalLanguage) +
				(language === 'en' || language === 'gb' ? ` (${(language === 'gb' ? 'GB' : 'US')})` : "");
		};

		return (
			<>
				{
					!props?.inherited && <DialogControlsSection>
						<DialogControlsSectionHeader>{t("settings")}</DialogControlsSectionHeader>
						<Field
							label={t("userPath")}
							description={
								<>
									<TextField
										value={userPath}
										disabled={loadingData.loading}
										onChange={(event) => setUserAndHddPath(event.target.value)}/>
									{
										(!!username) && <Field
											label={t("detectedUser")}
											description={username}/>
									}
									<Markdown>{markdown}</Markdown>
								</>
							}>
							<DialogButton
								disabled={loadingData.loading}
								onClick={async () => {
									let result = await openFilePicker(FileSelectionType.FOLDER, userPath && userPath != '/home/deck/Emulation/storage/rpcs3/dev_hdd0/home/00000001' ? userPath : '/home', true, true, undefined, undefined, true, true);
									setUserAndHddPath(result.path ?? '');
								}}>
								{t("browse")}
							</DialogButton>
						</Field>
						<Field
							label={t("language")}
							childrenContainerWidth={'fixed'}>
							<Dropdown
								rgOptions={getAutoLanguageOptions(languageTitle(this.getDefaultLanguage()))
									.concat(Object.entries(ps3Languages)
										.map(([lang, id]) => ({ data: id, label: languageTitle(lang as any) }))
										.sort((a, b) => a.label.localeCompare(b.label)))}
								selectedOption={language}
								disabled={loadingData.loading}
								onChange={(newVal) => {
									setLanguage(newVal.data);
									this.language = newVal.data;
								}} />
						</Field>
					</DialogControlsSection>
				}

				{
					!props?.inherited && <DialogControlsSection>
						<DialogControlsSectionHeader>{(this.module.hasAchievementSetsSupport ? t("settingsAchievementsSets") : t("settingsAchievementsPrefixes"))}</DialogControlsSectionHeader>
						<Field
							label={(this.module.hasAchievementSetsSupport ? t("rpcs3TrophiesCatSets") : t("rpcs3TrophiesCatPrefixes"))}
							description={(this.module.hasAchievementSetsSupport ? t("rpcs3TrophiesCatSetsDesc") : t("rpcs3TrophiesCatPrefixesDesc"))}>
							<Toggle
								value={trophyCategories}
								disabled={loadingData.loading}
								onChange={(checked) => {
									setTrophyCategories(checked);
									this.trophyCategories = checked;
								}}/>
						</Field>
						<Field
							label={(this.module.hasAchievementSetsSupport ? t("rpcs3TrophiesSetSets") : t("rpcs3TrophiesSetPrefixes"))}
							description={(this.module.hasAchievementSetsSupport ? t("rpcs3TrophiesSetSetsDesc") : t("rpcs3TrophiesSetPrefixesDesc"))}>
							<Toggle
								value={trophySets}
								disabled={loadingData.loading}
								onChange={(checked) => {
									setTrophySets(checked);
									this.trophySets = checked;
								}}/>
						</Field>
						{
							this.module.hasAchievementSetsSupport && <Field
								label={t("rpcs3TrophiesSetSinglePlatinum")}
								description={t("rpcs3TrophiesSetSinglePlatinumDesc")}>
								<Toggle
									value={trophySetsSinglePlatinum}
									disabled={(loadingData.loading || !trophyCategories || !trophySets)}
									onChange={(checked) => {
										setTrophySetsSinglePlatinum(checked);
										this.trophySetsSinglePlatinum = checked;
									}}/>
							</Field>
						}
						<Field
							label={(this.module.hasAchievementSetsSupport ? t("rpcs3TrophiesGroupSets") : t("rpcs3TrophiesGroupPrefixes"))}
							description={(this.module.hasAchievementSetsSupport ? t("rpcs3TrophiesGroupSetsDesc") : t("rpcs3TrophiesGroupPrefixesDesc"))}>
							<Toggle
								value={trophyGroups}
								disabled={loadingData.loading}
								onChange={(checked) => {
									setTrophyGroups(checked);
									this.trophyGroups = checked;
								}}/>
						</Field>
					</DialogControlsSection>
				}

				<DialogControlsSection>
					<DialogControlsSectionHeader>{t("rpcs3Psn")}</DialogControlsSectionHeader>
					<Field
						label={t("rpcs3PsnApiKey")}
						description={
							<TextField
								value={PSNNPSSO}
								disabled={loadingData.loading}
								onChange={(event) => {
									setPSNNPSSO(event.target.value);
									this.PSNNPSSO = event.target.value;
								}}/>
						} />
					<Field description={
						<Markdown>{t("rpcs3PsnApiKeyInstructions")
							.replace("{playstationUrl}", `[www.playstation.com](${authUrl})`)
							.replace("{cookieUrl}", `[ca.account.sony.com/api/v1/ssocookie](${tokenUrl})`)
							.replace("{response}", "`{ \"npsso\": \"<" + t("rpcs3PsnApiKeyInstructionsResponse") + ">\", ... }`")}</Markdown>
					}>
						<DialogButton
							onClick={() => void copyToClipboard(authUrl)}>
							{t("copyAuthUrl")}
						</DialogButton>
						<DialogButton
							onClick={() => void copyToClipboard(tokenUrl)}>
							{t("copyTokenUrl")}
						</DialogButton>
					</Field>
				</DialogControlsSection>

				{
					!props?.inherited && this.module.hasAchievementSetsSupport && <DialogControlsSection>
						<DialogControlsSectionHeader>{t("settingsAchievementsDlcs")}</DialogControlsSectionHeader>
						<Field
							label={t("rpcs3DlcOwnership")}
							description={t("rpcs3DlcOwnershipDesc")}>
							<Toggle
								value={dlcOwnership}
								disabled={loadingData.loading}
								onChange={(checked) => {
									setDlcOwnership(checked);
									this.dlcOwnership = checked;
								}}/>
						</Field>
						{
							dlcOwnership && <IdOverrideComponent
								label={t("settingsDlcOverrides")}
								description={t("settingsDlcOverridesDesc")}
								source={this}
								value={dlcOverrides}
								disabled={loadingData.loading}
								onChange={(value) => {
									let oldValue = this.dlcOverrides;

									// Convert appId: dlc id to packed
									let newValue: IDDictionary = {};
									for(let appId in value){
										if(appStore.GetAppOverviewByAppID(+appId)?.app_type == SteamAppTypeShortcut)
											newValue[this.module.packAppAndDlcIds(+appId, +value[appId])] = '';
										else
											newValue[appId] = '';
									}

									setDlcOverrides(newValue);
									this.dlcOverrides = newValue;
									void this.onOverridesChange(oldValue, newValue);
								}}
								resultsForApp={async (appId) => {
									// Packed appId + dlcId comes from config,
									// just appId comes from dropdown options
									let [realAppId, _] = this.module.unpackAppAndDlcIds(appId);
									if(appStore.GetAppOverviewByAppID(realAppId)?.app_type == SteamAppTypeShortcut){
										return [{
											title: '',
											id: ''
										}];
									}
									else{
										let data = await this.provide(appId);
										return (data?.dlcs
											?.filter(d => d.name !== t("otherDlcsAchievementSet"))
											.map((d, i) => ({
												title: d.name,
												id: i
											})) ?? []);
									}
								}} />
						}
					</DialogControlsSection>
				}
			</>
		)
	}

	public async getPsnAccessToken(){
		if(!this._psnTokens)
			return undefined;

		// Refresh the token if needed
		if(this._psnTokensExpiration && new Date() >= this._psnTokensExpiration){
			try{
				const psnTokens = await (await fetchNoCors('https://ca.account.sony.com/api/authz/v3/oauth', {
					method: 'POST',
					headers: psnHeaders,
					body: new URLSearchParams({
						refresh_token: this._psnTokens.refreshToken,
						grant_type: "refresh_token",
						token_format: "jwt",
						scope: "psn:mobile.v2.core psn:clientapp"
					}).toString()
				})).json();
				this._psnTokens = {
					accessToken: psnTokens.access_token,
					expiresIn: psnTokens.expires_in,
					idToken: psnTokens.id_token,
					refreshToken: psnTokens.refresh_token,
					refreshTokenExpiresIn: psnTokens.refresh_token_expires_in,
					scope: psnTokens.scope,
					tokenType: psnTokens.token_type
				};
				this._psnTokensExpiration = new Date();
				this._psnTokensExpiration.setSeconds(this._psnTokensExpiration.getSeconds() + this._psnTokens.expiresIn - 10);
			}
			catch(e){
				toasterToast(t("apiKeyError"), this);

				this.logger.debug('PSN token refresh error', e);
				this._psnTokens = undefined;
				this._psnTokensExpiration = undefined;
			}
		}

		return this._psnTokens?.accessToken;
	}
}