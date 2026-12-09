import { call, callable, fetchNoCors, FileSelectionType, openFilePicker } from "@decky/api";
import { inheritSettings, SteamAppTypeShortcut, type AchievementsData, type IDDictionary } from "../../../Interfaces";
import Logger from "../../../logger";
import { getAutoLanguageOptions, getCurrentLanguage, getLanguageTitle, isValidLanguage, t, type Language } from "../../../useTranslations";
import type { ProviderCache, ProviderConfig } from "../../Provider";
import { separator } from "../../resolvers/MultiId/MultiIdResolver";
import type { MultiIdShadPS4Resolver } from "../../resolvers/MultiId/MultiIdShadPS4Resolver";
import { AchievementsProvider } from "../AchievementsProvider";
import { SiPlaystation4 } from "react-icons/si";
import { ps3Languages, RPCS3AchievementsProvider, type PlayStationTrophies, type PlayStationTrophiesStats, type PlaystationTrophyStatus } from "./RPCS3AchievementsProvider";
import { cloneDeep } from "lodash-es";
import { RAWGMetadataProvider } from "../../metadata/providers/RAWGMetadataProvider";
import type { getUserTrophiesEarnedForTitle } from "psn-api";
import { fetchNoCorsLegacyTimeout, getAppDetails, getAppHeader, toasterToast } from "../../../util";
import type { SerialStationStoreProducts } from "../../metadata/providers/SerialStationMetadataProvider";
import { closest, distance } from "fastest-levenshtein";
import { DialogControlsSection, DialogControlsSectionHeader, Field, TextField, DialogButton, Dropdown, Toggle } from "@decky/ui";
import React, { useState } from "react";
import { Markdown } from "../../../markdown";
import { useMetaDeckState } from "../../../MetaDeckState";
import { IdOverrideComponent } from "../../IdOverrideComponent";
import shadPs4Profile from "../../../../../assets/shadps4-profile.jpg";

// https://www.psdevwiki.com/ps3/Languages
const ps4Languages = {
	...ps3Languages,

	'la': '20', // Country
	'ar': '21',
	'ca': '22', // Country (fr-CA)
	'cs': '23',
	'hu': '24',

	'el': '25',
	'ro': '26',
	'th': '27',
	'vi': '28',
	'in': '29',

	'uk': '30'
} as const;

export interface ShadPS4AchievementsProviderConfig extends ProviderConfig<'shadps4_npwr'>{
	// Like /home/deck/.local/share/shadPS4/home/1000
	user_path: string;
	// https://www.psdevwiki.com/ps3/Languages
	language: keyof typeof ps4Languages | null; // null will try to guess or fallback to english

	trophy_categories: boolean;
	trophy_sets: boolean; // Multiple trophy sets
	trophy_sets_single_platinum: boolean; // Show a single platinum group instead of one for each trophy set
	trophy_groups: boolean; // Multiple groups inside one trophy set (Main (000) + ...)

	dlc_ownership: boolean; // If true will check if the DLCs in trophy groups are owned/installed
	// Like /home/deck/Emulation/storage/shadps4/dlc
	dlcs_path: string;
	dlc_overrides: IDDictionary; // Packed appId and dlcId: ''
}

export interface ShadPS4AchievementsProviderCache extends ProviderCache{
	game_trophies: Record<number, Record<string, PlayStationTrophies> | null>; // Cached without icons, or from RAWG, for each trophy id
}

/**
 * Retrieves trophies from ShadPS4 for installed games and folders, even not yet installed trophies
 * (for games which have not been run yet), and optionally retrieves trophies rarity from PSN
 */
export class ShadPS4AchievementsProvider extends AchievementsProvider<'shadps4'>{
	identifier = "shadps4" as const;
	title = t("providerAchievementsShadPS4");

	logger = new Logger(this.identifier);

	private shadps4_get_all_trophies_installed = callable<[string, string, typeof ps4Languages[keyof typeof ps4Languages]], string>("shadps4_get_all_trophies_installed");
	private shadps4_get_all_trophies_game = callable<[string, string, typeof ps4Languages[keyof typeof ps4Languages]], string>("shadps4_get_all_trophies_game");

	private _rpcs3Provider?: RPCS3AchievementsProvider;
	get rpcs3Provider(): RPCS3AchievementsProvider{
		if(!this._rpcs3Provider){
			this._rpcs3Provider = this.module.providers.find(p => p instanceof RPCS3AchievementsProvider);
			if(!this._rpcs3Provider)
				this._rpcs3Provider = new RPCS3AchievementsProvider(this.module);
		}

		return this._rpcs3Provider;
	}

	private _rawgProvider?: RAWGMetadataProvider;
	get rawgProvider(): RAWGMetadataProvider{
		if(!this._rawgProvider){
			this._rawgProvider = this.state.modules.metadata.providers.find(p => p instanceof RAWGMetadataProvider);
			if(!this._rawgProvider)
				this._rawgProvider = new RAWGMetadataProvider(this.state.modules.metadata);
		}

		return this._rawgProvider;
	}

	get shadPs4Resolver(): MultiIdShadPS4Resolver{
		return this.state.resolvers.shadps4;
	}

	override get isValid(): boolean {
		return super.isValid && !!this.userPath && !!this.resolvers[0].romsPath;
	}


	get userPath(): string{
		return this.config.user_path;
	}

	set userPath(data: string){
		this.config.user_path = data;
		void this.saveConfig();
	}

	get language(): keyof typeof ps4Languages{
		return this.config.language
			?? this.getDefaultLanguage();
	}

	set language(language: keyof typeof ps4Languages | null){
		let current = this.language;
		this.config.language = language;
		void this.saveConfig();

		if(current != this.language)
			void this.clearModuleCache();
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

	get dlcsPath(): string{
		return this.config.dlcs_path;
	}

	set dlcsPath(data: string){
		this.config.dlcs_path = data;
		void this.saveConfig();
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

	// Adds support for "la" (previously mapped to "es")
	private getDefaultLanguage(): keyof typeof ps4Languages{
		let lang = getCurrentLanguage();
		
		// Try matching the full language
		if((ps4Languages as any)[lang])
			return lang as any;

		// Try matching specific cases 
		if(lang === "es419")
			return "la";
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
		if(this.userPath && !await call<[string], boolean>("shadps4_check_user_path", this.userPath) && !silent){
			toasterToast(t("shadPs4PathError"), this);

			this.userPath = "";
		}
	}

	private async checkRomsPath(silent = false){
		if(this.resolvers[0].romsPath && !await call<[string], boolean>("shadps4_check_roms_path", this.resolvers[0].romsPath) &&!silent){
			toasterToast(t("shadPs4PathError"), this);

			this.resolvers[0].romsPath = "";
		}
	}

	private async checkDlcsPath(silent = false){
		if(this.dlcsPath && !await call<[string], boolean>("shadps4_check_dlcs_path", this.dlcsPath) && !silent){
			toasterToast(t("shadPs4PathError"), this);

			this.dlcsPath = "";
		}
	}

	override async mount(): Promise<void> {
		await this.checkUserPath();
		await this.checkRomsPath();
		await this.checkDlcsPath();
	}

	override async provide(appId: number): Promise<AchievementsData | undefined> {
		if(!this.userPath || !this.resolvers[0].romsPath)
			return undefined;

		// Trophy ids do not match trophy folders/files, so we retrieve both
		const trophyIds = (await this.resolve(appId))?.toString().split(separator);
		if(!trophyIds?.length)
			return undefined;

		const details = await getAppDetails(appId);
		if (!details){
			this.gameTrophies[appId] = null;
			return undefined;
		}

		// Resolved id is multi, the first one is the actual title id of the installed game
		let titleIds = (await this.shadPs4Resolver.resolve(appId))?.toString().split(separator);
		let titleId = titleIds?.[0];
		if(!titleId)
			return undefined;

		// DEV: cache
		const trophyFiles = await call<[string], string[]>('shadps4_get_trophy_dir_files', this.resolvers[0].romsPath + "/" + titleId);
		if(trophyFiles.length !== trophyIds.length)
			return undefined;

		// DEV: refactor all into a PlayStation base provider together with RPCS3 and Vita3K
		
		// Retrieve from cache first, since trophies data does not change
		let trophies: Record<string, PlayStationTrophiesStats> = {}; // Trophies for each id
		let fromGameFolder: Record<string, boolean> = {}; // True if retrieved from game folder (0 achieved)
		let notCached: string[] = []; // List of not previously cached trophy ids
		for(let i = 0; i < trophyIds.length; i++){
			let trophyId = trophyIds[i];
			let trophyFile = trophyFiles[i];

			if(this.gameTrophies[appId]?.[trophyId])
				trophies[trophyId] = cloneDeep(this.gameTrophies[appId][trophyId]);
			else {
				// Try retrieving the installed trophies first
				let result = await this.shadps4_get_all_trophies_installed(this.userPath, trophyId, ps4Languages[this.language]) ?? null;
				trophies[trophyId] = JSON.parse(result ?? '{}') as PlayStationTrophies;

				// If we found nothing we search the game folder
				if(!trophies[trophyId].trophies?.length){
					result = await this.shadps4_get_all_trophies_game(this.resolvers[0].romsPath + "/" + titleId + "/sce_sys/trophy/" + trophyFile, trophyId, ps4Languages[this.language]);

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

			let psnAccessToken = await this.rpcs3Provider.getPsnAccessToken();
			if(psnAccessToken){
				// Try PSN accounts with most PS4 games/trophies in order (https://psnprofiles.com/leaderboard/ps4),
				// since PSN API requires an account to see trophies rarity but the we have no official user here...
				const psnAccounts = [
					'7532533859249281768',
					'8982354720274779799',
					'2191369749394868808'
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
							let trophyFile = trophyFiles[trophyIds.indexOf(trophyId)];

							// Try retrieving the installed trophies first,
							// fallback to game folder
							let result = await this.shadps4_get_all_trophies_installed(this.userPath, trophyId, ps4Languages[this.language]) ?? null;
							let englishTrophies: PlayStationTrophies | undefined;
							if(result)
								englishTrophies = JSON.parse(result ?? '{}');
							if(!englishTrophies?.trophies?.length){
								result = await this.shadps4_get_all_trophies_game(this.resolvers[0].romsPath + "/" + titleId + "/sce_sys/trophy/" + trophyFile, trophyId, ps4Languages['en']);
								if(result){
									trophiesNames[trophyId] = {};

									englishTrophies = JSON.parse(result ?? '{}');
								}
							}
							else
								trophiesNames[trophyId] = {};
							
							for(let trophy of (englishTrophies?.trophies ?? [])){
								trophiesNames[trophyId][trophy.name] = trophy.id;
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
			let trophyFile = trophyFiles[trophyIds.indexOf(trophyId)];

			for(let trophy of trophies[trophyId].trophies){
				if(!trophy.icon){
					// Retrieve from installed folder first, then default to game
					if(!fromGameFolder[trophyId])
						trophy.icon = await call<[string, string, string], string>("shadps4_get_trophy_icon_installed", this.userPath, trophyId, trophy.id) ?? '';
					
					if(!trophy.icon)
						trophy.icon = await call<[string, string], string>("shadps4_get_trophy_icon_game", this.resolvers[0].romsPath + "/" + titleId + "/sce_sys/trophy/" + trophyFile, trophy.id) ?? '';
				}
			}
		}

		// Retrieve progress for non-game trophies (actually played)
		for(let trophyId of trophyIds){
			if(!fromGameFolder[trophyId] && trophies[trophyId]){
				let result = await call<[string, string], string>("shadps4_get_all_trophies_status", this.userPath, trophyId) ?? null;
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
			let trophyFile = trophyFiles[trophyIds.indexOf(trophyId)];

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
					
					// Check if the DLC is owned, if we have no content ids we cannot verify so we consider it owned,
					// we only need to check for the entitlement label, which is the last segment (https://www.psdevwiki.com/ps4/Entitlement_Label)
					let isOwned = !this.dlcOwnership || !group.content_ids?.length || ownedDlcOverrides.includes(dlcIndex);
					if(!isOwned && this.dlcsPath){
						let contentIds = new Set(group.content_ids!
							.map(c => c.split('-').pop()!)
							.filter(c => !!c));

						for(let content_id of contentIds){
							isOwned = await call<[string, string, string], boolean>("shadps4_check_dlc", this.dlcsPath, titleId, content_id);
							if(isOwned)
								break;
						}
					}
					dlc.owned = isOwned;

					if(!fromGameFolder[trophyId])
						dlc.image = await call<[string, string, string], string>("shadps4_get_group_icon_installed", this.userPath, trophyId, group.id) ?? '';

					if(!dlc.image)
						dlc.image = await call<[string, string], string>("shadps4_get_group_icon_game", this.resolvers[0].romsPath + "/" + titleId + "/sce_sys/trophy/" + trophyFile, group.id) ?? '';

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
					// https://github.com/justin-delano/PlayniteAchievements/blob/3aa335410848f621e50088e4c92acd2befd2d0e6/source/Providers/ShadPS4/ShadPS4Scanner.cs#L954-L963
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

	override icon = <SiPlaystation4/>;

	override settingsComponent = () => {
		const { loadingData } = useMetaDeckState();
		const [romsPath, setRomsPath] = useState(this.resolvers[0].romsPath);
		const [userPath, setUserPath] = useState(this.userPath);
		const [language, setLanguage] = useState(this.config.language);

		const [trophyCategories, setTrophyCategories] = useState(this.trophyCategories);
		const [trophySets, setTrophySets] = useState(this.trophySets);
		const [trophySetsSinglePlatinum, setTrophySetsSinglePlatinum] = useState(this.trophySetsSinglePlatinum);
		const [trophyGroups, setTrophyGroups] = useState(this.trophyGroups);

		const [dlcOwnership, setDlcOwnership] = useState(this.dlcOwnership);
		const [dlcsPath, setDlcsPath] = useState(this.dlcsPath);
		const [dlcOverrides, setDlcOverrides] = useState(this.dlcOverrides);

		const romsPathMarkdown = t("shadPs4PathFolderDesc")
			.replace("{shadPs4Path}", '/home/deck/Emulation/roms/ps4')
			.replace("{shadPs4Folder}", 'shortcuts');
		const userPathMarkdown = t("shadPs4PathFolderDesc")
				.replace("{shadPs4Path}", '/home/deck/.local/share/shadPS4/home/<1000>')
				.replace("{shadPs4Folder}", 'savedata') + "  \n" + 
			t("shadPs4UserPathInstructions") + "  \n" + 
			`![ShadPS4 Manage Users](${shadPs4Profile})`;
		const dlcsPathMarkdown = t("shadPs4PathDesc")
			.replace("{shadPs4Path}", '/home/deck/Emulation/storage/shadps4/dlc');

		const languageTitle = (language: keyof typeof ps4Languages) => {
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
			else if(language === 'la')
				finalLanguage = "es419";
			else if(language === 'ca')
				finalLanguage = "fr";
			else
				finalLanguage = language as any;

			return (isValidLanguage(finalLanguage) ? getLanguageTitle(finalLanguage) : finalLanguage) +
				(language === 'en' || language === 'gb' ? ` (${(language === 'gb' ? 'GB' : 'US')})` : 
				(language === 'fr' || language === 'ca' ? ` (${(language === 'fr' ? 'FR' : 'CA')})` : ''));
		};

		return (
			<>
				<DialogControlsSection>
					<DialogControlsSectionHeader>{t("settings")}</DialogControlsSectionHeader>
					<Field
						label={t("romsPath")}
						description={
							<>
								<TextField
									value={romsPath}
									disabled={loadingData.loading}
									onChange={(event) => {
										setRomsPath(event.target.value);
										this.resolvers[0].romsPath = event.target.value; 
									}}/>
								<Markdown>{romsPathMarkdown}</Markdown>
							</>
						}>
						<DialogButton
							disabled={loadingData.loading}
							onClick={async () => {
								let result = await openFilePicker(FileSelectionType.FOLDER, romsPath && romsPath != '/home/deck/Emulation/roms/ps4' ? romsPath : '/home', false, true, undefined, undefined, true, true);
								let resultPath = result.path ?? '';
								setRomsPath(resultPath);
								this.resolvers[0].romsPath = resultPath; 
							}}>
							{t("browse")}
						</DialogButton>
					</Field>
					<Field
						label={t("userPath")}
						description={
							<>
								<TextField
									value={userPath}
									disabled={loadingData.loading}
									onChange={(event) => {
										setUserPath(event.target.value);
										this.userPath = event.target.value; 
									}}/>
								<Markdown>{userPathMarkdown}</Markdown>
							</>
						}>
						<DialogButton
							disabled={loadingData.loading}
							onClick={async () => {
								let result = await openFilePicker(FileSelectionType.FOLDER, userPath && userPath != '/home/deck/.local/share/shadPS4/home/1000' ? userPath : '/home', false, true, undefined, undefined, true, true);
								let resultPath = result.path ?? '';
								setUserPath(resultPath);
								this.userPath = resultPath; 
							}}>
							{t("browse")}
						</DialogButton>
					</Field>
					<Field
						label={t("language")}
						childrenContainerWidth={'fixed'}>
						<Dropdown
							rgOptions={getAutoLanguageOptions(languageTitle(this.getDefaultLanguage()))
								.concat(Object.entries(ps4Languages)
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

				{inheritSettings(this.rpcs3Provider, { inherited: true })()}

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
						<Field
							label={t("dlcsPath")}
							description={
								<>
									<TextField
										value={dlcsPath}
										disabled={(!dlcOwnership || loadingData.loading)}
										onChange={(event) => {
											setDlcsPath(event.target.value);
											this.dlcsPath = event.target.value; 
										}}/>
									<Markdown>{dlcsPathMarkdown}</Markdown>
								</>
							}>
							<DialogButton
								disabled={loadingData.loading}
								onClick={async () => {
									let result = await openFilePicker(FileSelectionType.FOLDER, dlcsPath && dlcsPath != '/home/deck/Emulation/storage/shadps4/dlc' ? dlcsPath : '/home', false, false, undefined, undefined, true, true);
									let resultPath = result.path ?? '';
									setDlcsPath(resultPath);
									this.dlcsPath = resultPath; 
								}}>
								{t("browse")}
							</DialogButton>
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