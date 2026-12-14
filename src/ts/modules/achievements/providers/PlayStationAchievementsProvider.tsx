import type { getUserTrophiesEarnedForTitle, UserThinTrophy } from "psn-api";
import type { ProviderCache, ProviderConfig } from "../../Provider";
import type { AchievementsData, IDDictionary } from "../../../Interfaces";
import { AchievementsProvider } from "../AchievementsProvider";
import { RAWGMetadataProvider } from "../../metadata/providers/RAWGMetadataProvider";
import type { SteamAppDetails } from "../../../SteamTypes";
import type { MultiIdSerialStationResolver } from "../../../resolvers/MultiId/SerialStation/MultiIdSerialStationResolver";
import { separator } from "../../../resolvers/MultiId/MultiIdResolver";
import { fetchNoCorsLegacyTimeout, getAppDetails, getAppHeader } from "../../../util";
import { cloneDeep } from "lodash-es";
import type Logger from "../../../logger";
import type { SerialStationStoreProducts } from "../../metadata/providers/SerialStationMetadataProvider";
import { fetchNoCors } from "@decky/api";
import { closest, distance } from "fastest-levenshtein";
import { t } from "../../../useTranslations";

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

export interface PlayStationAchievementsProviderConfig<
	Resolvers extends 'rpcs3_npwr' | 'shadps4_npwr' | 'vita3k_npwr',
	Languages extends string>
		extends ProviderConfig<Resolvers>{

	user_path: string;
	language: Languages | null; // null will try to guess or fallback to english

	trophy_categories: boolean;
	trophy_sets: boolean; // Multiple trophy sets
	trophy_sets_single_platinum: boolean; // Show a single platinum group instead of one for each trophy set
	trophy_groups: boolean; // Multiple groups inside one trophy set (Main (000) + ...)

	dlc_ownership: boolean; // If true will check if the DLCs in trophy groups are owned/installed
	dlc_overrides: IDDictionary; // Packed appId and dlcId: ''
}

export interface PlayStationAchievementsProviderCache extends ProviderCache{
	game_trophies: Record<number, Record<string, PlayStationTrophies> | null>; // Cached without icons, or from RAWG, for each trophy id
}

export type PlayStationProvideContext = {
	trophyIds: string[];
	details: SteamAppDetails;
	titleIds: string[] | undefined;
};

export abstract class PlayStationAchievementsProvider<
	Identifier extends 'rpcs3' | 'shadps4' | 'vita3k', // Achievement provider and Title id resolver identifiers
	Languages extends string,
	ProvideContext extends PlayStationProvideContext = PlayStationProvideContext>
		extends AchievementsProvider<Identifier>{

	protected abstract logger: Logger;

	protected abstract psnAccounts: string[];

	private _rawgProvider?: RAWGMetadataProvider;
	get rawgProvider(): RAWGMetadataProvider{
		if(!this._rawgProvider){
			this._rawgProvider = this.state.modules.metadata.providers.find(p => p instanceof RAWGMetadataProvider);
			if(!this._rawgProvider)
				this._rawgProvider = new RAWGMetadataProvider(this.state.modules.metadata);
		}

		return this._rawgProvider;
	}

	abstract get titleIdResolver(): MultiIdSerialStationResolver<Identifier>;

	get userPath(): string{
		return this.config.user_path;
	}

	set userPath(data: string){
		this.config.user_path = data;
		void this.saveConfig();
	}

	get language(): Languages{
		return (this.config.language as any)
			?? this.getDefaultLanguage();
	}

	set language(language: Languages | null){
		let current = this.language;
		this.config.language = language as any;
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


	protected abstract getDefaultLanguage(): Languages;

	protected async getProvideContext(appId: number, trophyIds?: string[]): Promise<ProvideContext | undefined>{
		if(this.gameTrophies[appId] === null)
			return undefined;
		
		trophyIds ??= (await this.resolve(appId))?.toString().split(separator)!;
		if(!trophyIds?.length){
			this.gameTrophies[appId] = null;
			return undefined;
		}

		const details = await getAppDetails(appId);
		if (!details){
			this.gameTrophies[appId] = null;
			return undefined;
		}
		
		// Resolved id is multi, the first one is the actual title id of the installed game
		let titleIds = (await this.titleIdResolver.resolve(appId))?.toString().split(separator);

		return {
			trophyIds,
			details,
			titleIds
		} as any;
	}

	// Returns retrieved trophies (if any), and frue/false if retrieved from game folder (0 achieved)
	protected abstract getAllTrophies(context: ProvideContext, trophyIdIndex: number, language: Languages): Promise<[PlayStationTrophies | undefined, boolean]>;

	public abstract getPsnAccessToken(): Promise<string | undefined>;

	protected abstract getTrophyIcon(context: ProvideContext, trophyIdIndex: number, trophyId: string, trophiesFromGameFolder: boolean): Promise<string>;

	protected abstract getAllTrophiesStatus(context: ProvideContext, trophyIdIndex: number): Promise<Record<string, PlaystationTrophyStatus>>;

	protected abstract checkDlcOwned(context: ProvideContext, trophyIdIndex: number, dlcContentIds: string[]): Promise<boolean>;

	protected abstract getDlcIcon(context: ProvideContext, trophyIdIndex: number, groupId: string, trophiesFromGameFolder: boolean): Promise<string>;

	override async provide(appId: number): Promise<AchievementsData | undefined> {
		let context = await this.getProvideContext(appId);
		if(!context)
			return undefined; // Game trophies already cached

		// Retrieve from cache first, since trophies data does not change
		let trophies: Record<string, PlayStationTrophiesStats> = {}; // Trophies for each id
		let fromGameFolder: Record<string, boolean> = {}; // True if retrieved from game folder (0 achieved)
		let notCached: string[] = []; // List of not previously cached trophy ids
		for(let i = 0; i < context.trophyIds.length; i++){
			let trophyId = context.trophyIds[i];

			if(this.gameTrophies[appId]?.[trophyId])
				trophies[trophyId] = cloneDeep(this.gameTrophies[appId][trophyId]);
			else {
				let [setTrophies, setFromGameFolder] = await this.getAllTrophies(context, i, this.language);
				
				if(setTrophies?.trophies?.length){
					trophies[trophyId] = setTrophies;
					fromGameFolder[trophyId] = setFromGameFolder;

					notCached.push(trophyId);
				}
			}
		}

		// Retrieve trophies rarity, from PSN or RAWG,
		// Also if we have RAWG we retrieve trophies icons to save on data size instead of using base 64,
		// Also retrieve DLCs content ids to check for ownership later
		if(notCached.length){
			if(!this.gameTrophies[appId])
				this.gameTrophies[appId] = {};

			let psnAccessToken = await this.getPsnAccessToken();
			if(psnAccessToken){
				// Try PSN accounts with most games/trophies in order (https://psnprofiles.com),
				// since PSN API requires an account to see trophies rarity but the we have no official user here...
				for(let trophyId of notCached){
					for(let accountId of this.psnAccounts){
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
			if(this.rawgProvider.isValid){
				const rawgAchievements = await this.rawgProvider.getAchievementsForGame(appId);

				// If we have trophies we'll need to match them with local ones, but we need english titles
				if(rawgAchievements?.some(a => a.image?.includes("rawg.io"))){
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
						let notCachedContext = (await this.getProvideContext(appId, notCached))!;
						for(let i = 0; i < notCached.length; i++){
							let trophyId = notCached[i];

							trophiesNames[trophyId] = {};

							// Try English (US), fallback to English (UK), even if it might not be present
							let [setTrophies, _] = await this.getAllTrophies(notCachedContext, i, 'en' as any);
							if(!setTrophies?.trophies.length)
								[setTrophies, _] = await this.getAllTrophies(notCachedContext, i, 'gb' as any);

							if(setTrophies?.trophies.length){
								for(let trophy of setTrophies.trophies){
									trophiesNames[trophyId][trophy.name] = trophy.id;
								}
							}
						}
					}

					if(Object.keys(trophiesNames).length){
						this.logger.debug("Matching RAWG achievements with trophy names", rawgAchievements, trophiesNames);

						for(let trophyId of notCached){
							let setTrophies = !trophies[trophyId].rarity;
							if(setTrophies)
								trophies[trophyId].rarity = [];
							for(let achievement of rawgAchievements){
								// Skip images not hosted on RAWG
								if(!achievement.image?.includes("rawg.io"))
									continue;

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
			if(dlcs && context.titleIds?.length){
				for(let titleId of context.titleIds){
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
		for(let i = 0; i < context.trophyIds.length; i++){
			let trophyId = context.trophyIds[i];

			for(let trophy of trophies[trophyId].trophies){
				if(!trophy.icon)
					trophy.icon = (await this.getTrophyIcon(context, i, trophy.id, fromGameFolder[trophyId])) ?? '';
			}
		}

		// Retrieve progress for non-game trophies (actually played)
		for(let i = 0; i < context.trophyIds.length; i++){
			let trophyId = context.trophyIds[i];

			if(!fromGameFolder[trophyId] && trophies[trophyId]){
				trophies[trophyId].progress = await this.getAllTrophiesStatus(context, i);
				this.logger.debug(`${appId} (${trophyId}) progress: `, trophies.progress);
			}
			else
				this.logger.debug(`${appId} (${trophyId}) no progress yet`);
		}

		let result: AchievementsData = {
			title: context.details.strDisplayName,
			id: context.trophyIds.join(', '),

			groups: []
		};

		let ownedDlcOverrides = Object.keys(this.dlcOverrides)
			.map(id => this.module.unpackAppAndDlcIds(+id))
			.filter(([a, _]) => a === appId)
			.map(([_, d]) => d);

		let multipleSets = (context.trophyIds.length > 1 && this.trophySets);
		let hasSinglePlatinumSet = this.trophyCategories && multipleSets && this.trophySetsSinglePlatinum;
		let multipleGroups = Object.values(trophies).some(t => t.groups?.length ||
			t.trophies.some(tt => tt.gid != null)) && this.trophyGroups;
		let j = 0;
		let baseGame = -1;
		for(let i = 0; i < context.trophyIds.length; i++){
			let trophyId = context.trophyIds[i];

			let isBaseSet = i === 0;

			// Prepare groups and retrieve absolute indexes
			let groups: NonNullable<(typeof trophies)[number]['groups']> = [];
			// Base game
			if(isBaseSet || multipleSets){
				groups.push({
					id: null!,
					name: ''
				});
				if(baseGame === -1)
					baseGame = j;
			}
			// DLCs
			if(multipleGroups && trophies[trophyId].groups)
				groups.push(...trophies[trophyId].groups);

			let trophySetName = (trophies[trophyId].game?.name ?? trophyId);

			// If multipleSets is false but multipleGroups is true we use the "base game" set (0) group of the first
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
					if(!isOwned)
						isOwned = await this.checkDlcOwned(context, i, group.content_ids!);
					dlc.owned = isOwned;

					dlc.image = (await this.getDlcIcon(context, i, group.id, fromGameFolder[trophyId])) ?? '';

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
					// https://github.com/justin-delano/PlayniteAchievements/blob/3aa335410848f621e50088e4c92acd2befd2d0e6/source/Providers/ShadPS4/ShadPS4Scanner.cs#L954-L963
					if(trophy.gid != null && trophy.gid !== '0' && trophy.gid !== '000' && trophy.gid !== 'default' && trophy.gid !== 'base'){
						trophyGroupId = groups.findIndex(g => g.id === trophy.gid);
						let dlc = result.groups[j + trophyGroupId]?.dlc;
						groupName = (dlc !== undefined ? result.dlcs?.[dlc]?.name : undefined);
					}
					else if(!multipleSets && baseGame !== -1)
						trophyGroupId = -(baseGame + 1);
				}

				let groupId = (trophyGroupId >= 0 ?
						(multipleSets || multipleGroups ? j : 0) + trophyGroupId :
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

			j += groups.length;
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
}