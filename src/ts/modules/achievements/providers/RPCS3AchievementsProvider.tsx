import { call, callable, fetchNoCors, FileSelectionType, openFilePicker } from "@decky/api";
import Logger from "../../../logger";
import { t, getLanguageTitle, getCurrentLanguage, type Language, getAutoLanguageOptions } from "../../../useTranslations";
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

const langMap: Partial<Record<Language, string>> = {
	'ja': '00',
	'en': '01', // US
	'fr': '02',
	'es': '03',
	'de': '04',

	'it': '05',
	'nl': '06',
	'pt': '07',
	'ptBr': '17',
	'ru': '08',

	'ko': '09',
	'zhCn': '11',
	'zhTw': '10',
	'fi': '12',
	'sv': '13',
									
	'da': '14',
	'no': '15',
	'pl': '16',
	// '18' is en UK
	'tr': '19'
};

// Hierarchy: set > group (gid)/pid (000 + N + -1) > trophies
// ICON0.PNG - Base game icon
// GR001.PNG - Group icon
// TROP000.PNG - Trophy icon
type RPCS3GameTrophies = {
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
		pid: string; // If gid is not null pid is ignored, if gid is null and pid is not "000" (except Platinum, id = "000"), then it is assumed to be a generic dlc
		gid?: string; // If non null is named dlc
		hidden?: boolean;
		type: 'P' | 'G' | 'S' | 'B';
		name: string;
		detail?: string;

		icon: string;
	}[];
	rarity?: Pick<UserThinTrophy, 'trophyId' | 'trophyEarnedRate'>[];
};

type RPCS3TrophyStatus = {
	unlocked?: boolean;
	unlock_time_utc?: number; // UNIX timestamp
};

type RPCS3GameTrophiesStats = RPCS3GameTrophies & {
	progress?: Record<string, RPCS3TrophyStatus>
};

export interface RPCS3AchievementsProviderConfig extends ProviderConfig<'rpcs3_npwr'>{
	// Like /home/deck/Emulation/storage/rpcs3/dev_hdd0/home/00000001
	user_path: string;
	// https://github.com/justin-delano/PlayniteAchievements/blob/24b1bcab770277a645ef93f52795823739e0ae0e/source/Providers/RPCS3/Rpcs3TrophyParser.cs#L789
	// https://www.psdevwiki.com/ps3/Languages
	language: string | null; // null will try to guess or fallback to english
	psn_npsso: string; // 64-chars token to access PSN API

	trophy_categories: boolean;
	trophy_sets: boolean; // Multiple trophy sets
	trophy_groups: boolean; // Multiple groups inside one trophy set (Main (000) + ... + Default (-1))

	dlc_ownership: boolean; // If true will check if the DLCs in trophy groups are owned/installed
	dlc_overrides: IDDictionary; // Packed appId and dlcId: ''
}

export interface RPCS3AchievementsProviderCache extends ProviderCache{
	game_trophies: Record<number, Record<string, RPCS3GameTrophies> | null>; // Cached without icons, or from RAWG, for each trophy id
}

/**
 * Retrieves trophies from RPCS3 for installed games and folders, even not yet installed trophies
 * (for games which have not been run yet), and optionally retrieves trophies rarity from PSN
 */
export class RPCS3AchievementsProvider extends AchievementsProvider<'rpcs3'>{
	identifier = "rpcs3" as const;
	title = t("providerCompatdataRPCS3");

	logger = new Logger(this.identifier);

	private rpcs3_check_user_path = callable<[string], string | null>("rpcs3_check_user_path");
	private rpcs3_get_all_trophies_game = callable<[string, string], string>("rpcs3_get_all_trophies_game");
	private rpcs3_get_all_trophies_user = callable<[string, string], string>("rpcs3_get_all_trophies_user");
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

	// Retrieve selected language, try guessing, or default to english
	get language(): string{
		return this.config.language
			?? langMap[getCurrentLanguage()]
			?? langMap['en']!;
	}

	set language(language: string | null){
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


	get gameTrophies(): Record<number, Record<string, RPCS3GameTrophies> | null>{
		return this.cache.game_trophies;
	}

	private async checkUserPath(silent = false){
		if(!this.userPath)
			return;

		
		try{
			this._username = await this.rpcs3_check_user_path(this.userPath) ?? undefined;
			if(!this._username)
				throw new Error("");

			if(!this.resolvers[0].hddPath)
				this.resolvers[0].hddPath = this.userPath.split('/dev_hdd0/home/')[0] + '/dev_hdd0/';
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
				// DEV: https://github.com/SteamDeckHomebrew/decky-loader/issues/960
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
					/*const accessCodeResponse = await fetchNoCors('https://ca.account.sony.com/api/authz/v3/oauth/authorize?' + new URLSearchParams({
							access_type: "offline",
							client_id: "09515159-7237-4370-9b40-3806e67c0891",
							redirect_uri: "com.scee.psxandroid.scecompcall://redirect",
							response_type: "code",
							scope: "psn:mobile.v2.core psn:clientapp"
						}).toString(), {
						headers: {
							Cookie: `npsso=${this.state.settings.rpcs3.npsso}`
						},
						redirect: 'manual'
					});
					if(!accessCodeResponse.headers.get("location")?.includes("?code=")){
						throw new Error(`
							There was a problem retrieving your PSN access code. Is your NPSSO code valid?
							To get a new NPSSO code, visit https://ca.account.sony.com/api/v1/ssocookie.`);
					}
					const accessCode = new URLSearchParams(accessCodeResponse.headers.get("location")!.split("redirect/")[1]).get('code')!;*/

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
		let trophies: Record<string, RPCS3GameTrophiesStats> = {}; // Trophies for each id
		let fromGameFolder: Record<string, boolean> = {}; // True if retrieved from game folder (0 achieved)
		let notCached: string[] = []; // List of not previously cached trophy ids
		for(let trophyId of trophyIds){
			if(this.gameTrophies[appId]?.[trophyId])
				trophies[trophyId] = cloneDeep(this.gameTrophies[appId][trophyId]);
			else {
				// Try retrieving the trophies from the user directory first
				let result = await this.rpcs3_get_all_trophies_user(this.userPath, trophyId) ?? null;
				trophies[trophyId] = JSON.parse(result ?? '{}') as RPCS3GameTrophies;

				// If we found nothing we search the game folder
				if(!trophies[trophyId].trophies?.length){
					if(romFolder)
						result = await this.rpcs3_get_all_trophies_game(romFolder + "/TROPDIR/" + trophyId + "/TROPHY.TRP", this.language) ?? null;
					else{
						if(titleId)
							result = await this.rpcs3_get_all_trophies_game(this.resolvers[0].hddPath + "game/" + titleId + "/TROPDIR/" + trophyId + "/TROPHY.TRP", this.language) ?? null;
						else
							result = '';
					}

					if(result){
						trophies[trophyId] = JSON.parse(result ?? '{}') as RPCS3GameTrophies;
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

			if(this._psnTokens){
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

						this.logger.debug(`${appId} PSN token refresh error`, e);
						this._psnTokens = undefined;
						this._psnTokensExpiration = undefined;
					}
				}

				if(this._psnTokens){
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
								// npServiceName=trophy: PS3 trophies
								let rarity: Awaited<ReturnType<typeof getUserTrophiesEarnedForTitle>> = await (await fetchNoCorsLegacyTimeout(
									`https://m.np.playstation.com/api/trophy/v1/users/${accountId}/npCommunicationIds/${trophyId}/trophyGroups/all/trophies?npServiceName=trophy`,
									'GET',
									{
										headers: {
											Authorization: `Bearer ${this._psnTokens.accessToken}`,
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
			}
			if(this.rawgProvider.enabled && this.rawgProvider.apiKey){
				const rawgAchievements = await this.rawgProvider.getAchievementsForGame(appId);

				// If we have trophies we'll need to match them with local ones, but we need english titles
				if(rawgAchievements?.length){
					let trophiesNames: Record<string, Record<string, string>> = {}; // trophyId: { English name: trophy id ("001", "002") }
					if(this.language === langMap['en']){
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
								result = await call<[string, string], string>("rpcs3_get_all_trophies_game", romFolder + "/TROPDIR/" + trophyId + "/TROPHY.TRP", langMap['en']!) ?? null;
							else{
								if(titleId)
									result = await call<[string, string], string>("rpcs3_get_all_trophies_game", this.resolvers[0].hddPath + "game/" + titleId + "/TROPDIR/" + trophyId + "/TROPHY.TRP", langMap['en']!) ?? null;
								else
									result = '';
							}

							if(result){
								trophiesNames[trophyId] = {};

								let englishTrophies = JSON.parse(result ?? '{}') as RPCS3GameTrophies;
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
			// DEV: maybe retrieve one for each trophyId?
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
							trophy.icon = await this.rpcs3_get_trophy_icon_game(this.resolvers[0].hddPath + "game/" + titleId + "/TROPDIR/" + trophyId + "/TROPHY.TRP", trophy.id) ?? '';
					}
				}
			}
		}

		// Retrieve progress for non-game trophies (actually played)
		for(let trophyId of trophyIds){
			if(!fromGameFolder[trophyId] && trophies[trophyId]){
				let result = await call<[string, string], string>("rpcs3_get_all_trophies_status", this.userPath, trophyId) ?? null;
				trophies[trophyId].progress = JSON.parse(result ?? '{}') as Record<string, RPCS3TrophyStatus>;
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
		let multipleGroups = Object.values(trophies).some(t => t.groups?.length ||
			t.trophies.some(tt => tt.gid != null || (!tt.gid && tt.pid !== '000' && tt.id !== '000'))) && this.trophyGroups;
		let genericDlcIndex = -1;
		let i = 0;
		let baseGame = -1;
		let dlcs = -1;
		let dlcsAchievements: AchievementsData['groups'][number]['achievements'][] =
			this.trophyCategories ? [[], [], [], [], []] : [[]];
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
			if(multipleGroups){
				if(trophies[trophyId].groups)
					groups.push(...trophies[trophyId].groups);
				if(multipleSets || trophyId === trophyIds[trophyIds.length-1]){
					groups.push({
						id: '-1', // Generic DLCs
						name: t("otherDlcsAchievementSet")
					});
					dlcs = i + groups.length - 1;
				}
			}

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
					if(group.id === '-1'){
						if(genericDlcIndex === -1){
							result.dlcs ??= [];
							result.dlcs.push({
								name: groupNameOrId,
								owned: true, // Generic DLCs are always "owned", since we don't know which DLC(s) we are referring to...
								image: getAppHeader(appId)
							});
							genericDlcIndex = result.dlcs.length-1;
						}
						dlcIndex = genericDlcIndex;
					}
					else{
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
								dlc.image = await this.rpcs3_get_group_icon_game(this.resolvers[0].hddPath + "game/" + titleId + "/TROPDIR/" + trophyId + "/TROPHY.TRP", group.id) ?? '';
						}

						if(!dlc.image)
							dlc.image = getAppHeader(appId);
					}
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
						},
						{
							name: baseName + t("rpcs3TrophiesSetPlatinum"),
							dlc: dlcIndex,
							achievements: []
						}
					);
				}
			}

			// Add trophies
			for(let trophy of trophies[trophyId].trophies){
				// Check in which group the trophy would fall in,
				// >= 0 the offset is local (multipleSets and multipleGroups),
				// < 0 the offset is absolute (negated) - 1 (multipleGroups),
				// Number.NEGATIVE_INFINITY is dlcs (added at the end)
				let trophyGroupId = 0;
				let groupName: string | undefined;
				if(multipleGroups){
					// DLC
					// Generic DLC
					// Global base game
					// https://github.com/justin-delano/PlayniteAchievements/blob/8d0b23da5f3c9abf20134e2724175ddcbaadc75d/source/Providers/RPCS3/Rpcs3Scanner.cs#L2811-L2824
					if(trophy.gid != null && trophy.gid !== '0' && trophy.gid !== '000' && trophy.gid !== 'default' && trophy.gid !== 'base'){
						trophyGroupId = groups.findIndex(g => g.id === trophy.gid);
						let dlc = result.groups[i + trophyGroupId]?.dlc;
						groupName = (dlc !== undefined ? result.dlcs?.[dlc]?.name : undefined);
					}
					else if(trophy.pid !== '000' && trophy.id !== '000'){
						trophyGroupId = (multipleSets ? groups.findIndex(g => g.id === '-1') : Number.NEGATIVE_INFINITY);
						groupName = (multipleSets ? trophySetName + ' - ' : '') + t("otherDlcsAchievementSet");
					}
					else if(!multipleSets && baseGame !== -1)
						trophyGroupId = -(baseGame + 1);
				}

				let groupId: number;
				if(trophyGroupId === Number.NEGATIVE_INFINITY)
					groupId = 0;
				else{
					groupId = (trophyGroupId >= 0 ?
							(multipleSets || multipleGroups ? i : 0) + trophyGroupId :
							(-trophyGroupId - 1)) *
						(this.trophyCategories ? 5 : 1);
				}

				//this.logger.debug(`${appId} trophy group`, trophy.id, trophy.gid, trophyGroupId, groupId);
				
				let achieved = trophies[trophyId].progress?.[trophy.id]?.unlocked === true;

				let trophyIdInt = parseInt(trophy.id, 10);
				let rate = trophies[trophyId].rarity?.find(t => t.trophyId === trophyIdInt)?.trophyEarnedRate;

				let trophyCategory: string | undefined = undefined;
				if(this.trophyCategories){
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
						groupId += 4;
						if(!this.module.hasAchievementSetsSupport)
							trophyCategory = "💎";
						break;
					}
				}

				(trophyGroupId === Number.NEGATIVE_INFINITY ?
					dlcsAchievements[groupId] :
					result.groups[groupId].achievements)
				.push({
					bAchieved: achieved,
					bHidden: trophy.hidden === true,
					flAchieved: rate ? parseFloat(rate) : 0,
					rtUnlocked:
						(achieved && trophies[trophyId].progress?.[trophy.id]?.unlock_time_utc) ?
							trophies[trophyId].progress[trophy.id].unlock_time_utc! :
							0,
					strDescription: [
						(!this.module.hasAchievementSetsSupport ? groupName : undefined),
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

		// Add DLCs achievements
		if(dlcs === -1)
			dlcs = 0;

		//this.logger.debug(`${appId} DLCs`, dlcs, dlcsAchievements);

		for(let i = 0; i < dlcsAchievements.length; i++){
			result.groups[(dlcs * dlcsAchievements.length) + i].achievements.push(...dlcsAchievements[i]);
		}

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

	override settingsComponent = () => {
		const { loadingData } = useMetaDeckState();
		const [userPath, setUserPath] = useState(this.userPath);
		const [username, setUsername] = useState(this._username);
		const [language, setLanguage] = useState(this.config.language);
		const [PSNNPSSO, setPSNNPSSO] = useState(this.PSNNPSSO);

		const [trophyCategories, setTrophyCategories] = useState(this.trophyCategories);
		const [trophySets, setTrophySets] = useState(this.trophySets);
		const [trophyGroups, setTrophyGroups] = useState(this.trophyGroups);

		const [dlcOwnership, setDlcOwnership] = useState(this.dlcOwnership);
		const [dlcOverrides, setDlcOverrides] = useState(this.dlcOverrides);


		const currentLanguage = getCurrentLanguage();
		const defaultLanguage = langMap[currentLanguage] ? currentLanguage : 'en';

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
			this.resolvers[0].hddPath = user ? user.split('/dev_hdd0/home/', 1)[0] + '/dev_hdd0/' : '';

			if(user && user.length >= 'rpcs3/dev_hdd0/home/00000001'.length)
				void check();
		};

		return (
			<>
				<DialogControlsSection>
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
							rgOptions={getAutoLanguageOptions(getLanguageTitle(defaultLanguage))
								.concat(Object.entries(langMap)
									.map(([lang, id]) => ({ data: id, label: getLanguageTitle(lang as Language) }))
									.sort((a, b) => a.label.localeCompare(b.label)))}
							selectedOption={language}
							disabled={loadingData.loading}
							onChange={(newVal) => {
								setLanguage(newVal.data);
								this.language = newVal.data;
							}} />
					</Field>
				</DialogControlsSection>

				<DialogControlsSection>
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
					this.module.hasAchievementSetsSupport && <DialogControlsSection>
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
}