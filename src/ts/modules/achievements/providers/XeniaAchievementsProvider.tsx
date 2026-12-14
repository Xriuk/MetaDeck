import { call, callable, fetchNoCors, FileSelectionType, openFilePicker } from "@decky/api";
import { SteamAppTypeShortcut, type AchievementsData, type EntryData, type IDDictionary } from "../../../Interfaces";
import Logger from "../../../logger";
import { t, getLanguageTitle, type Language, getCurrentLanguage, getAutoLanguageOptions } from "../../../useTranslations";
import type { ProviderConfig, ProviderCache } from "../../Provider";
import { AchievementsProvider } from "../AchievementsProvider";
import { FaXbox } from "react-icons/fa";
import { getLaunchCommand, romRegex } from "../../../shortcuts";
import { closestWithLimit, copyToClipboard, getAppDetails, getAppHeader, toasterToast } from "../../../util";
import { RAWGMetadataProvider } from "../../metadata/providers/RAWGMetadataProvider";
import { DialogControlsSection, Field, TextField, DialogButton, Toggle, Dropdown, SliderField, DialogControlsSectionHeader } from "@decky/ui";
import React, { useState } from "react";
import { Markdown } from "../../../markdown";
import { useMetaDeckState } from "../../../MetaDeckState";
import { cloneDeep } from "lodash-es";
import { removeAfterAndIncluding, removeBeforeAndIncluding } from "../../GamesDBResult";
import { IdOverrideComponent } from "../../IdOverrideComponent";
import { IdOverrideDlcComponent } from "../../IdOverrideDlcComponent";
import type { DBoxMarketplaceProductsResponse } from "../../../resolvers/XeniaMarketplaceResolver";
import xeniaProfile from '../../../../../assets/xenia-profile.jpg';

const langMap: Partial<Record<Language, number>> = {
	'en': 1, // US
	'ja': 2,
	'de': 3,
	'fr': 4,
	'es': 5,

	'it': 6,
	'ko': 7,
	'zhTw': 8,
	'pt': 9,
	'zhCn': 10,
	
	'pl': 11,
	'ru': 12
};

enum TrueAchievementsFlags{
	StoryCompleted = 1 << 1,
	TimeDate = 1 << 4,
	CumulativeMinus = 1 << 9,
	MultiplePlaythroughsRequired = 1 << 10,
	PartlyDiscontinuedUnobtainable = 1 << 11,
	Level = 1 << 13,
	Discontinued = 1 << 16,
	Unobtainable = 1 << 17,
	Missable = 1 << 19,
	Viral = 1 << 22,
	CumulativePlus = 1 << 23,
	Collectable = 1 << 24,
	DifficultySpecific = 1 << 26,
	MainStoryline = 1 << 27,
	OnlineGameMode = 1 << 31
}

const dlcPackedOffset = 2000;

// - DLC/Update achievements are stored inside /home/deck/Emulation/roms/xbox360/content/0000000000000000/<gameTitleId> (16 zeroes):
// /00000002/<dlcContentId>: folder which may contain "spa.bin" file which is like "default.xex". If "spa.bin" is not present,
// the DLC may still have achievemens through a title update
// /000B0000/<updateContentId>: folder which contains "default.xexp" file which needs to be patched onto "default.xex" with XexTool
// - /home/deck/Emulation/roms/xbox360/content/0000000000000000/<gameTitleId>/Headers:
// contains folders above, with files with NULL-terminated string of 2-bytes chars starting at offset 8 for the DLC/update title
// /00000002/<dlcContentId>.header
// /000B0000/<updateContentId>.header
type XeniaAchievement = {
	id: number;
	name: string;
	description_achieved: string;
	description_unachieved: string;
	icon_id: number;
	gamerscore: number;
	flags?: {
		type?: 'Completion' | 'Leveling' | 'Unlock' | 'Event' | 'Tournament' | 'Checkpoint' | 'Other';
		secret: boolean;
		earned_online: boolean;
		earned: boolean;
		edited: boolean;
	};

	unlock_time?: number; // Only in status call

	icon: string;
};

type XeniaGameContent = {
	list: {
		name: string;
		banner?: string;
	}[];
	achievements: Record<number, number>;
};

type XeniaGameAchievements = {
	achievements: XeniaAchievement[];
	dlcs?: XeniaGameContent;
	tus?: XeniaGameContent;
	rarity?: Record<number, number | null>;
	taFlags?: Record<number, number>; // TrueAchievements flags bitmask
};

type XeniaGameAchievementsStats = XeniaGameAchievements & {
	progress?: Record<number, XeniaAchievement>;
};

export interface XeniaAchievementsProviderConfig extends ProviderConfig<'xenia'>{
	// Like /home/deck/Emulation/roms/xbox360/content/<A010000011AA1111>/FFFE07D1/00010000/<A010000011AA1111>
	user_path: string | null;
	// https://github.com/xenia-project/xenia/blob/95a5c3ee250f80c3b9d139658649d9ffb6db3eec/src/xenia/xbox.h#L327-L346
	// https://github.com/XboxChef/XeXtractor/blob/5fb6d8b17e5d38a6100590ce43962fb0df07770b/XDBF.cs#L126
	language: number | null; // null will try to guess or fallback to english
	openxbl_api_key: string;

	gamerscore: boolean;
	description_locked: boolean | null; // null: show locked/unlocked, true: show locked, false: show unlocked

	achievement_types: boolean; // Mutually exclusive with ta_flags
	dlcs: boolean;
	title_updates: boolean | null; // null: show as DLC, true/false: show/hide prefixes or create separate sets/add to base

	ta_flags: boolean; // Mutually exclusive with achievement_types
	ta_hide_unachievable: boolean;
	ta_fuzziness: number;
	ta_overrides: IDDictionary;

	dbox_fuzziness: number;
	dbox_overrides: IDDictionary; 	// Packed appId and TU index or DLC index + dlcPackedOffset (for offset)
									// (note, this is different from the indexes returned in AchievementData.dlcs):
									// marketplace product id guid

	dlc_ownership: boolean; // If true will check if the DLCs/TUs are owned/installed
	dlc_overrides: IDDictionary; // Packed appId and dlcId: ''
}

export interface XeniaAchievementsProviderCache extends ProviderCache{
	game_achievements: Record<number, XeniaGameAchievements | null>; // Cached without icons, or from RAWG
}

export class XeniaAchievementsProvider extends AchievementsProvider<"xenia">{
	identifier = "xenia" as const;
	title = t("providerCompatdataXenia");

	logger = new Logger(this.identifier);

	private xenia_get_all_achievements_game = callable<[string, string, number], string>("xenia_get_all_achievements_game");

	private _rawgProvider?: RAWGMetadataProvider;
	get rawgProvider(): RAWGMetadataProvider{
		if(!this._rawgProvider){
			this._rawgProvider = this.state.modules.metadata.providers.find(p => p instanceof RAWGMetadataProvider);
			if(!this._rawgProvider)
				this._rawgProvider = new RAWGMetadataProvider(this.state.modules.metadata);
		}

		return this._rawgProvider;
	}

	override get isValid(): boolean {
		return super.isValid && !!this.userPath;
	}

	get userPath(): string
	{
		return this.config.user_path ?? '';
	}

	set userPath(data: string)
	{
		this.config.user_path = data;
		void this.saveConfig();
	}

	// Retrieve selected language, try guessing, or default to english
	get language(): number{
		return this.config.language
			?? langMap[getCurrentLanguage()]
			?? langMap['en']!;
	}

	set language(language: number | null){
		let current = this.language;
		this.config.language = language;
		void this.saveConfig();

		if(current != this.language)
			void this.clearModuleCache();
	}

	get openXBLApiKey(): string{
		return this.config.openxbl_api_key;
	}

	set openXBLApiKey(data: string){
		this.config.openxbl_api_key = data;
		void this.saveConfig();
	}
	

	get gamerscore(): boolean
	{
		return this.config.gamerscore;
	}

	set gamerscore(data: boolean)
	{
		let current = this.gamerscore;
		this.config.gamerscore = data;
		void this.saveConfig();

		if(current != data)
			void this.clearModuleCache();
	}

	get descriptionLocked(): boolean | null
	{
		return this.config.description_locked;
	}

	set descriptionLocked(data: boolean | null)
	{
		let current = this.descriptionLocked;
		this.config.description_locked = data;
		void this.saveConfig();

		if(current != data)
			void this.clearModuleCache();
	}


	get achievementTypes(): boolean
	{
		return this.config.achievement_types;
	}

	set achievementTypes(data: boolean)
	{
		let current = this.achievementTypes;
		this.config.achievement_types = data;
		if(data)
			this.config.ta_flags = !data; // Mutually exclusive
		void this.saveConfig();

		if(current != data)
			void this.clearModuleCache();
	}

	get dlcs(): boolean
	{
		return this.config.dlcs;
	}

	set dlcs(data: boolean)
	{
		let current = this.dlcs;
		this.config.dlcs = data;
		void this.saveConfig();

		if(current != data)
			void this.clearModuleCache();
	}

	get titleUpdates(): boolean | null
	{
		return this.config.title_updates;
	}

	set titleUpdates(data: boolean | null)
	{
		let current = this.titleUpdates;
		this.config.title_updates = data;
		void this.saveConfig();

		if(current != data)
			void this.clearModuleCache();
	}


	get taFlags(): boolean
	{
		return this.config.ta_flags;
	}

	set taFlags(data: boolean)
	{
		let current = this.taFlags;
		this.config.ta_flags = data;
		if(data)
			this.config.achievement_types = !data; // Mutually exclusive
		void this.saveConfig();

		if(current != data)
			void this.clearModuleCache();
	}

	get taHideUnachievable(): boolean
	{
		return this.config.ta_flags;
	}

	set taHideUnachievable(data: boolean)
	{
		let current = this.taFlags;
		this.config.ta_flags = data;
		if(data)
			this.config.achievement_types = !data; // Mutually exclusive
		void this.saveConfig();

		if(current != data)
			void this.clearModuleCache();
	}

	get taFuzziness(): number{
		return this.config.ta_fuzziness;
	}

	set taFuzziness(fuzziness: number){
		this.config.ta_fuzziness = fuzziness;
		void this.saveConfig();
	}

	get taOverrides(): IDDictionary{
		return this.config.ta_overrides;
	}

	set taOverrides(data: IDDictionary){
		this.config.ta_overrides = data;
		void this.saveConfig();
	}


	get dboxFuzziness(): number{
		return this.config.dbox_fuzziness;
	}

	set dboxFuzziness(fuzziness: number){
		this.config.dbox_fuzziness = fuzziness;
		void this.saveConfig();
	}

	get dboxOverrides(): IDDictionary{
		return this.config.dbox_overrides;
	}

	set dboxOverrides(data: IDDictionary){
		this.config.dbox_overrides = data;
		void this.saveConfig();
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


	get gameAchievements(): Record<number, XeniaGameAchievements | null>{
		return this.cache.game_achievements;
	}

	override async mount(): Promise<void> {
		// Try auto-detecting
		if(this.config.user_path == null)
			this.userPath = await call<[], string | null>("xenia_try_autodetect_user_path") ?? '';

		if(this.userPath){
			try{
				if(!await call<[string], boolean>("xenia_check_user_path", this.userPath))
					throw new Error("");
			}
			catch{
				toasterToast(t("xeniaPathError"), this);

				this.userPath = "";
			}
		}
	}

	protected async getAllTAForGame(appId: number): Promise<EntryData[]>{
		if(this.taOverrides[appId] === 0)
			return [];

		const details = await getAppDetails(appId);
		if(!details)
			return [];

		let response = await fetchNoCors('https://www.trueachievements.com/search-results?' + new URLSearchParams({
			cat: 'games',
			search: details.strDisplayName
		}).toString());
		if(!response.ok)
			return [];

		// Results
		let body = removeAfterAndIncluding(removeAfterAndIncluding(removeBeforeAndIncluding(removeBeforeAndIncluding(await response.text(), '<div class="section-hdr">'), '</div>'), '<div class="pagination bottomlinks">'), '</div>');

		const parser = new DOMParser();
		const doc = parser.parseFromString(body, "text/html");

		this.logger.debug('getAllTAForGame', appId, doc.body);

		let result: EntryData[] = [];
		for(let rowNode of doc.body.children){
			if(rowNode.nodeName !== 'A')
				continue;

			let name = '';
			for(let node of rowNode.children){
				if(!node.classList.contains('sst-game-info'))
					continue;

				for(let infoNode of node.children){
					if(infoNode.classList.contains('sst-game-name'))
						name = infoNode.textContent ?? '';
					else if(infoNode.classList.contains('sst-game-platforms') && name){
						for(let platformNode of infoNode.children){
							if(!platformNode.classList.contains('sst-platform-tag'))
								continue;

							if(platformNode.textContent === 'Xbox 360'){
								result.push({
									id: (rowNode as HTMLAnchorElement).getAttribute("href")!.split('/')[2],
									title: name
								});
							}
						}
					}
				}
				break;
			}
		}

		return result;
	}

	protected async pickDefaultTAEntry<Entry extends EntryData>(results: Entry[], appId: number): Promise<Entry[]>{
		const details = await getAppDetails(appId);
		if(!details)
			return [];

		const display_name = details.strDisplayName;
		const names = results.map(value => value.title);
		const closest_name = closestWithLimit(this.taFuzziness, display_name, names);

		return results.filter(value => value.title === closest_name);
	}

	// DLCs are product_type 8 and 15, we retrieve them all since we cannot filter by DLC name
	protected async getAllDBoxForGame(appId: number): Promise<EntryData[]>{
		if(this.dboxOverrides[appId] === 0)
			return [];

		const titleId = (await this.resolve(appId))?.toString();
		if(!titleId)
			return [];


		const retrieveCat = async (cat: number) => {
			let result: EntryData[] = [];

			let offset = 0;
			while(true){
				let response = await fetchNoCors('https://dbox.tools/api/marketplace/products/?' + new URLSearchParams({
					product_type: cat.toString(),
					title_id: titleId,
					limit: (100).toString(),
					offset: offset.toString()
				}).toString());
				if(!response.ok)
					break;

				let res: DBoxMarketplaceProductsResponse = await response.json();
				result.push(...res.items.map(i => ({
					title: i.default_title,
					id: i.product_id
				})));
				if(res.items.length < 100)
					break;

				offset += 100;
			}

			return result;
		}

		return [
			...(await retrieveCat(8)),
			...(await retrieveCat(15))
		].sort((a, b) => a.title.localeCompare(b.title));
	}

	protected async pickDefaultDBoxEntry<Entry extends EntryData>(results: Entry[], dlcName: string): Promise<Entry[]>{
		const names = results.map(value => value.title);
		const closest_name = closestWithLimit(this.taFuzziness, dlcName, names);

		return results.filter(value => value.title === closest_name);
	}

	// English name: achievement id
	protected async getAchievementsEnglishNames(
		achievements: XeniaGameAchievements,
		achievements_en: XeniaAchievement[] | undefined,
		rom: string,
		titleId: string): Promise<Record<string, number>>{

		let achievementsNames: Record<string, number> = {};
		if(this.language === langMap['en']){
			for(let achievement of achievements.achievements){
				achievementsNames[achievement.name] = achievement.id;
			}
		}
		else if(achievements_en?.length){
			for(let achievement of achievements_en){
				achievementsNames[achievement.name] = achievement.id;
			}
		}
		else{
			// DEV: should we try retrieving from DLCs? Maybe it's not worth it since this is just to retrieve the icons

			let result = await this.xenia_get_all_achievements_game(rom, titleId, langMap['en']!) ?? null;
			if(result){
				let englishAchievements = (JSON.parse(result ?? '[]') as XeniaAchievement[]);
				for(let achievement of englishAchievements){
					achievementsNames[achievement.name] = achievement.id;
				}
			}
		}

		return achievementsNames;
	}

	override async provide(appId: number): Promise<AchievementsData | undefined> {
		if(this.gameAchievements[appId] === null)
			return undefined;

		const titleId = (await this.resolve(appId))?.toString();
		if(!titleId){
			this.gameAchievements[appId] = null;
			return undefined;
		}

		const details = await getAppDetails(appId);
		if (!details){
			this.gameAchievements[appId] = null;
			return undefined;
		}
		
		const launchCommand = getLaunchCommand(details);
		const rom = launchCommand.match(romRegex)?.[0];
		if(!rom){
			this.gameAchievements[appId] = null;
			return undefined;
		}

		// Retrieve from cache first, since achievements data does not change
		let achievements: XeniaGameAchievementsStats;
		let achievements_en: XeniaAchievement[] | undefined;
		let achievementsNames: Record<string, number> | undefined; // English name: achievement id
		let source: 'dlcs_tus' | 'user' | 'game' | undefined;
		let progressRetrieved = false; // True if we retrieved progress
		if(this.gameAchievements[appId])
			achievements = cloneDeep(this.gameAchievements[appId]);
		else {
			achievements = { } as any;

			// Try retrieving the achievements from DLCs and title updates, we retrieve the longest set of achievements
			let result = await call<[string, string, string, number], string>("xenia_get_all_achievements_dlcs_title_updates", this.userPath, rom, titleId, this.language) ?? null;
			let dlcTu = JSON.parse(result ?? '{}') as {
				achievements: XeniaAchievement[],
				achievements_en: XeniaAchievement[],
				has_dlc: boolean,
				has_tu: boolean
			};
			achievements.achievements = dlcTu.achievements;
			achievements_en = dlcTu.achievements_en;
			if(achievements.achievements.length)
				source = 'dlcs_tus';
			else{
				// Retrieve progress, and maybe achievements from user
				result = await call<[string, string], string>("xenia_get_all_achievements_status", this.userPath, titleId) ?? null;
				achievements.progress = JSON.parse(result ?? '{}') as Record<number, XeniaAchievement>;
				progressRetrieved = true;

				// If we also have achievements (at least names) we populate them
				// DEV: we do this only if we have no DLCs or title updates, cause we don't know yet if they all get added or just when achieved
				achievements.achievements = Object.values(achievements.progress)
				if(achievements.achievements.every(a => a.name))
					source = 'user';
				else
					achievements.achievements = [];
			}

			// If we found nothing we search the game ROM
			if(!achievements.achievements.length){
				// Retrieve achievements info from the game rom
				result = await this.xenia_get_all_achievements_game(rom, titleId, this.language) ?? null;
				if(result)
					achievements.achievements = (JSON.parse(result ?? '[]') as XeniaAchievement[]);
				source = 'game';
			}

			// Retrieve achievements rarity, from Xbox Live or RAWG or compute it from Gamescore,
			// Also if we have RAWG we retrieve achievements icons to save on data size instead of using base 64
			if(this.openXBLApiKey){
				// Convert the title id from HEX to decimal
				let titleIdDec = Number("0x" + titleId);

				// Try XBL accounts with most Xbox 360 games/achievements in order
				// (https://www.trueachievements.com/leaderboard/gamer/achievementswon filtered by Xbox 360 platform),
				// since XBL API requires an account to see achievements rarity but we have no official user here...
				const xblAccounts = [
					'2681384242430661',
					'2745051201447500',
					'2533274806482793'
				];
				for(let accountId of xblAccounts){
					try{
						let response = await fetchNoCors(`https://api.xbl.io/v2/achievements/player/${accountId}/title/${titleIdDec}`, {
							headers: { 'X-Authorization': this.openXBLApiKey }
						});
						if(!response.ok){
							if(response.status === 403){
								toasterToast(t("apiKeyError"), this);

								this.logger.debug(`${appId} XBL key auth error`, await response.text());
								this.openXBLApiKey = '';
								break;
							}

							continue;
						}

						let result: {
							id: number;
							rarity?: {
								currentPercentage?: number;
							};
						}[] = [];
						while(true){
							let body: {
								content: {
									achievements: typeof result;
									pagingInfo?: {
										continuationToken: string | null
									};
								};
							} = await response.json();
							result.push(...body.content.achievements);
							
							if(!body.content.pagingInfo?.continuationToken)
								break;
							else{
								response = await fetchNoCors(`https://api.xbl.io/v2/achievements/player/${accountId}/title/${titleIdDec}/${body.content.pagingInfo.continuationToken}`, {
									headers: { 'X-Authorization': this.openXBLApiKey }
								});
								if(!response.ok){
									if(response.status === 403){
										toasterToast(t("apiKeyError"), this);

										this.logger.debug(`${appId} XBL key auth error`, await response.text());
										this.openXBLApiKey = '';
									}

									result = [];
									break;
								}
							}
						}

						if(result.length){
							achievements.rarity = {}
							for(let achievement of result){
								achievements.rarity[achievement.id] = achievement.rarity?.currentPercentage ?? null;
							}
							break;
						}

						if(!this.openXBLApiKey)
							break;
					}
					catch{ }
				}
			}
			if(this.rawgProvider.isValid){
				const rawgAchievements = await this.rawgProvider.getAchievementsForGame(appId);

				// If we have achievements we'll need to match them with local ones, but we need english titles
				if(rawgAchievements?.some(a => a.image?.includes("rawg.io"))){
					achievementsNames = await this.getAchievementsEnglishNames(achievements, achievements_en, rom, titleId);

					let setRarity = !achievements.rarity;

					if(Object.keys(achievementsNames).length){
						this.logger.debug("Matching RAWG achievements with names", rawgAchievements, achievementsNames);
						if(setRarity)
							achievements.rarity = {};
						for(let achievement of rawgAchievements){
							// Skip images not hosted on RAWG
							if(!achievement.image?.includes("rawg.io"))
								continue;

							let achievementId = achievementsNames[achievement.name];
							if(!achievementId)
								continue;

							if(setRarity)
								achievements.rarity![achievementId] = achievement.percent ? parseFloat(achievement.percent) : null;

							achievements.achievements.find(a => a.id === achievementId)!.icon = achievement.image;
						}
						this.logger.debug("Achievements not matched:", achievements.achievements.filter(a => !a.icon));
					}
				}
			}
			if(!achievements.rarity){
				achievements.rarity = {};

				for(let achievement of achievements.achievements){
					// Default rarity to Gamerscore, make an estimate
					// https://github.com/justin-delano/PlayniteAchievements/blob/24b1bcab770277a645ef93f52795823739e0ae0e/source/Providers/Xenia/XeniaScanner.cs#L159
					let achievedPerc: number | null = null;
					if(achievement.gamerscore > 0){
						// Exponential decay model: P(GS) = 100 * e^(-0.023 * GS)
						achievedPerc = 100.0 * Math.exp(-0.023 * achievement.gamerscore);

						// Clamp output between 0.0% and 100.0%
						achievedPerc = Math.max(0.0, Math.min(100.0, achievedPerc));
					}

					achievements.rarity[achievement.id] = achievedPerc;
				}
			}

			// Retrieve TrueAchievements achievement/DLC/TU mappings and flags
			// Also retrieve DLC banners from DBox
			if(achievements.achievements.length){
				let slug = this.taOverrides[appId];
				if(!slug){
					let results = await this.getAllTAForGame(appId);
					if(results.length){
						this.logger.debug("TrueAchievements results", results);

						let games = await this.pickDefaultTAEntry(results, appId);

						this.logger.debug(games[0]?.title ?? "", results.map(value => value.title));
						this.logger.debug("TrueAchievements games", games);

						slug = games[0]?.id!;
					}
				}

				if(slug){
					let response = await fetchNoCors(`https://www.trueachievements.com/game/${slug}/achievements`);
					if(response.ok){
						achievementsNames ??= await this.getAchievementsEnglishNames(achievements, achievements_en, rom, titleId);

						let body = removeAfterAndIncluding(removeBeforeAndIncluding(await response.text(), '</h1>'), '</article>'); // Page title -> End of body

						// Retrieve DLCs names and achievement names and match with achievementsNames below
						const parser = new DOMParser();
						const doc = parser.parseFromString(body, "text/html");

						let setName: string | undefined;
						let isTU = false;
						let isBase = true; // If we have no DLCs or TUs it's all base game achievements
						for(let node of doc.body.children){
							if(node.classList.contains('dlc')){
								setName = undefined;
								isTU = false;
								isBase = false;

								for(let childNode of node.children){
									if(!childNode.classList.contains('info'))
										continue;
									
									for(let infoNode of childNode.children){
										if(infoNode.classList.contains('img')){
											for(let imgNode of infoNode.children){
												if(imgNode.nodeName !== 'SPAN')
													continue;

												if((imgNode as HTMLSpanElement).textContent === 'Update')
													isTU = true;
											}
										}
										else if(infoNode.nodeName === 'H2'){
											let url = infoNode.firstElementChild;
											if(url?.nodeName === 'A')
												setName = (url as HTMLAnchorElement).text;
										}
									}

									if(setName){
										if(isTU){
											achievements.tus ??= {
												list: [],
												achievements: {}
											};
											achievements.tus.list.push({
												name: setName
											});
										}
										else{
											achievements.dlcs ??= {
												list: [],
												achievements: {}
											};
											achievements.dlcs.list.push({
												name: setName
											});
										}
									}

									break;
								}
							}
							else if(node.classList.contains('game'))
								isBase = true;
							else if(node.classList.contains('ach-panels') && (setName || isBase)){
								for(let childNode of node.children){
									if(childNode.nodeName !== 'LI')
										continue;
									
									let name: string | undefined;
									for(let liNode of childNode.children){
										if(liNode.nodeName === 'A' && liNode.classList.contains('title')){
											name = (liNode as HTMLAnchorElement).text;

											// Save set origin for DLCs/TUs
											if(name && !isBase && achievementsNames[name]){
												if(isTU){
													achievements.tus ??= {
														list: [],
														achievements: {}
													};
													achievements.tus.achievements[achievementsNames[name]] = achievements.tus.list.length - 1;
												}
												else{
													achievements.dlcs ??= {
														list: [],
														achievements: {}
													};
													achievements.dlcs.achievements[achievementsNames[name]] = achievements.dlcs.list.length - 1;
												}
											}
										}
										else if(liNode.classList.contains('info') && name && achievementsNames[name]){
											let flags = parseInt(liNode.querySelector("i[class^='flg-']")?.className.replace("flg-", "") ?? '0', 16);
											if(flags){
												achievements.taFlags ??= {};
												achievements.taFlags[achievementsNames[name]] = flags;
											}
										}
									}
								}

								// We do not reset setName because we might have multiple panels for the same achievement set
								// eg: spanning across ad banners
							}
						}

						// Retrieve banners
						if(achievements.dlcs?.list.length){
							let dboxDlcOverrides = Object.keys(this.dboxOverrides)
								.map(id => this.module.unpackAppAndDlcIds(+id))
								.filter(([a, d]) => a === appId && d >= dlcPackedOffset);
							
							let isAllOverwritten = achievements.dlcs.list.every((_, i) => dboxDlcOverrides.some(([_, d]) => d - dlcPackedOffset === i));
							let results = !isAllOverwritten ? await this.getAllDBoxForGame(appId) : [];

							if(!isAllOverwritten)
								this.logger.debug("DBox results", results);

							for(let i = 0; i < achievements.dlcs.list.length; i++){
								let id = this.module.packAppAndDlcIds(appId, dlcPackedOffset + i);
								let product_id = this.dboxOverrides[id];
								if(!product_id){
									let dlcs = await this.pickDefaultDBoxEntry(results, achievements.dlcs.list[i].name);

									this.logger.debug(dlcs[0]?.title ?? "", results.map(value => value.title));
									this.logger.debug("DBox DLCs", dlcs);

									product_id = dlcs[0]?.id;
								}
								
								// Xbox 360 marketplace content is served over HTTP (not HTTPS) so we need to fetch through the backend
								if(product_id){
									try{
										achievements.dlcs.list[i].banner = await call<[string], string>("xenia_get_banner_icon", product_id.toString());
									}
									catch{}
								}
							}
						}
					}

					this.logger.debug(`${appId} DLCs: `, achievements.dlcs);
					this.logger.debug(`${appId} TUs: `, achievements.tus);
					this.logger.debug(`${appId} Flags: `, achievements.taFlags);
				}
				else
					this.logger.debug(`${appId} no DLCs/TUs/flags info`);

				this.gameAchievements[appId] = cloneDeep(achievements);
				delete (this.gameAchievements[appId] as any).progress;
			}
			else
				this.gameAchievements[appId] = null;
		}

		if(!achievements.achievements.length)
			return undefined;

		// Retrieve achievements icons if needed
		for(let achievement of achievements.achievements){
			if(!achievement.icon){
				// Retrieve icon from user profile GPD first
				if(source === 'user')
					achievement.icon = await call<[string, string, number], string>("xenia_get_achievement_icon_user", this.userPath, titleId, achievement.icon_id) ?? '';
				
				// If not found retrieve from game ROM
				if(!achievement.icon)
					achievement.icon = await call<[string, string, number], string>("xenia_get_achievement_icon_game", rom, titleId, achievement.icon_id) ?? '';
			}
		}

		// Retrieve missing achievement icons from DLCs/TUs in bulk
		if(achievements.achievements.some(a => !a.icon)){
			// Cache all the icons in the backend
			await call<[string, string, string]>("xenia_cache_achievement_icons", this.userPath, rom, titleId);

			// Retrieve the cached icons
			for(let achievement of achievements.achievements){
				if(!achievement.icon)
					achievement.icon = await call<[string, number], string>("xenia_get_achievement_icon_cache", titleId, achievement.icon_id) ?? '';
			}

			// Clear the cache to save space
			await call<[string]>("xenia_clear_achievement_icons", titleId);
		}

		// Retrieve progress if using cached data (if the achivements were retrieved
		// from game it means we have no DLCs/TUs and no progress yet)
		if(!progressRetrieved && source !== 'game'){
			let result = await call<[string, string], string>("xenia_get_all_achievements_status", this.userPath, titleId) ?? null;
			achievements.progress = JSON.parse(result ?? '{}') as Record<number, XeniaAchievement>;
			this.logger.debug(`${appId} progress: `, achievements.progress);
		}
		else
			this.logger.debug(`${appId} no progress yet`);

		let result: AchievementsData = {
			title: details.strDisplayName,
			id: titleId,

			groups: []
		};

		let ownedDlcOverrides = Object.keys(this.dlcOverrides)
			.map(id => this.module.unpackAppAndDlcIds(+id))
			.filter(([a, _]) => a === appId)
			.map(([_, d]) => d);

		let multipleDLCs = (achievements.dlcs?.list.length && this.dlcs);
		let multipleTUs = (achievements.tus?.list.length && this.titleUpdates !== false);
		
		// Retrieve owned DLCs / TUs names
		let ownedDlcNames = await call<[string, string], string[]>("xenia_get_dlcs_owned_names", this.userPath, titleId);
		let ownedTuNames = await call<[string, string], string[]>("xenia_get_title_updates_owned_names", this.userPath, titleId);

		// Base game, title updates, DLCs
		for(let group of [{ name: '' } as NonNullable<typeof achievements.tus>['list'][number]]
			.concat(achievements.tus?.list ?? [])
			.concat(achievements.dlcs?.list ?? [])){

			let isBase = group.name === '';
			let isDlc = !isBase && achievements.dlcs?.list.includes(group);
			let multipleSets = (isDlc ? multipleDLCs : multipleTUs);

			// Add DLCs or TUs
			let dlcIndex: number | undefined;
			if(isDlc || (!isBase && this.titleUpdates === null)){
				let dlc = {
					name: group.name,
					image: group.banner
						?? getAppHeader(appId)
				} as NonNullable<AchievementsData['dlcs']>[number];

				result.dlcs ??= [];
				result.dlcs.push(dlc);
				dlcIndex = result.dlcs.length-1;

				// Check if the DLC/TU is owned
				dlc.owned = !this.dlcOwnership || ownedDlcOverrides.includes(dlcIndex) || !!closestWithLimit(5, group.name, (isDlc ? ownedDlcNames : ownedTuNames));

				// DEV: try retrieving game/dlc icon (id = 32768) if missing
				// https://github.com/XboxChef/XeXtractor/blob/807dd448c11d98e3dc8d428287cf0215c56244f2/XDBF.cs#L251
			}

			// Add groups
			if(isBase || multipleSets){
				// 1 + ... + 1 sets (achievementTypes=false, taFlags=false)
				// 1 + 11 + ... + 1 + 11 sets (achievementTypes=false, taFlags=true)
				// 1 + 6 + ... + 1 + 6 sets (achievementTypes=true, taFlags=false)
				result.groups.push({
					name: group.name,
					dlc: dlcIndex,
					achievements: []
				});
				if(this.taFlags){
					// Ordered by priority
					let baseName = (multipleSets ? `${(isBase ? t("defaultAchievementSet") : group.name)} - ` : "");
					result.groups.push(
						// 1
						{
							name: baseName + t("xeniaTaFlagsMultiplePlaythroughsRequired"),
							dlc: dlcIndex,
							achievements: []
						},
						{
							name: baseName + t("xeniaTaFlagsMissable"),
							dlc: dlcIndex,
							achievements: []
						},
						{
							name: baseName + t("xeniaTaFlagsStoryCompleted"),
							dlc: dlcIndex,
							achievements: []
						},
						{
							name: baseName + t("xeniaTaFlagsMainStoryline"),
							dlc: dlcIndex,
							achievements: []
						},
						{
							name: baseName + t("xeniaTaFlagsDifficultySpecific"),
							dlc: dlcIndex,
							achievements: []
						},
						// 6
						{
							name: baseName + t("xeniaTaFlagsTimeDate"),
							dlc: dlcIndex,
							achievements: []
						},
						{
							name: baseName + t("xeniaTaFlagsViral"),
							dlc: dlcIndex,
							achievements: []
						},
						{
							name: baseName + t("xeniaTaFlagsOnlineGameMode"),
							dlc: dlcIndex,
							achievements: []
						},
						{
							name: baseName + t("xeniaTaFlagsCollectable"),
							dlc: dlcIndex,
							achievements: []
						},
						{
							name: baseName + t("xeniaTaFlagsCumulative"),
							dlc: dlcIndex,
							achievements: []
						},
						// 11
						{
							name: baseName + t("xeniaTaFlagsLevel"),
							dlc: dlcIndex,
							achievements: []
						}
					);
				}
				else if(this.achievementTypes){
					let baseName = (multipleSets ? `${(isBase ? t("defaultAchievementSet") : group.name)} - ` : "");
					result.groups.push(
						// 1
						{
							name: baseName + t("xeniaAchievementTypeCompletion"),
							dlc: dlcIndex,
							achievements: []
						},
						{
							name: baseName + t("xeniaAchievementTypeLeveling"),
							dlc: dlcIndex,
							achievements: []
						},
						{
							name: baseName + t("xeniaAchievementTypeUnlock"),
							dlc: dlcIndex,
							achievements: []
						},
						{
							name: baseName + t("xeniaAchievementTypeEvent"),
							dlc: dlcIndex,
							achievements: []
						},
						{
							name: baseName + t("xeniaAchievementTypeTournament"),
							dlc: dlcIndex,
							achievements: []
						},
						// 6
						{
							name: baseName + t("xeniaAchievementTypeCheckpoint"),
							dlc: dlcIndex,
							achievements: []
						}
					);
				}
			}
		}

		for(let achievement of achievements.achievements){
			let tuIndex = achievements.tus?.achievements[achievement.id];
			let achievementGroupId = 0;
			if(tuIndex !== undefined){
				if(multipleTUs)
					achievementGroupId = 1 + tuIndex;
			}
			else {
				let dlcIndex = achievements.dlcs?.achievements[achievement.id];
				if(dlcIndex !== undefined && multipleDLCs)
					achievementGroupId = 1 + (achievements.tus?.list.length ?? 0) + dlcIndex;
			}

			let groupId = achievementGroupId * (this.taFlags ? 12 : (this.achievementTypes ? 7 : 1));

			//this.logger.debug(`${appId} achievement group`, achievement.id, tuIndex, dlcIndex, achievementGroupId, groupId);

			let achieved = achievement.flags?.earned === true ||
				achievement.flags?.earned_online === true ||
				!!achievements.progress?.[achievement.id]?.unlock_time;

			let unlocked: number;
			if(achieved && achievements.progress?.[achievement.id]?.unlock_time){
				const fileTimeBigInt = BigInt(achievements.progress[achievement.id].unlock_time!);
	
				// 100-nanosecond intervals between Jan 1, 1601 and Jan 1, 1970
				const WINDOWS_TICK_OFFSET = 116444736000000000n;
				
				// Convert ticks to Unix epoch milliseconds
				unlocked = Number((fileTimeBigInt - WINDOWS_TICK_OFFSET) / 10000000n);
			}
			else
				unlocked = 0;

			let achievementDescription: string | undefined = undefined;
			if(this.taFlags){
				let flags = achievements.taFlags?.[achievement.id] ?? 0;
				if(flags){
					if(flags & TrueAchievementsFlags.MultiplePlaythroughsRequired){
						groupId += 1;
						if(!this.module.hasAchievementSetsSupport)
							achievementDescription = t("xeniaTaFlagsMultiplePlaythroughsRequired");
					}
					else if(flags & TrueAchievementsFlags.Missable){
						groupId += 2;
						if(!this.module.hasAchievementSetsSupport)
							achievementDescription = t("xeniaTaFlagsMissable");
					}
					else if(flags & TrueAchievementsFlags.StoryCompleted){
						groupId += 3;
						if(!this.module.hasAchievementSetsSupport)
							achievementDescription = t("xeniaTaFlagsStoryCompleted");
					}
					else if(flags & TrueAchievementsFlags.MainStoryline){
						groupId += 4;
						if(!this.module.hasAchievementSetsSupport)
							achievementDescription = t("xeniaTaFlagsMainStoryline");
					}
					else if(flags & TrueAchievementsFlags.DifficultySpecific){
						groupId += 5;
						if(!this.module.hasAchievementSetsSupport)
							achievementDescription = t("xeniaTaFlagsDifficultySpecific");
					}
					else if(flags & TrueAchievementsFlags.TimeDate){
						groupId += 6;
						if(!this.module.hasAchievementSetsSupport)
							achievementDescription = t("xeniaTaFlagsTimeDate");
					}
					else if(flags & TrueAchievementsFlags.Viral){
						groupId += 7;
						if(!this.module.hasAchievementSetsSupport)
							achievementDescription = t("xeniaTaFlagsViral");
					}
					else if(flags & TrueAchievementsFlags.OnlineGameMode){
						groupId += 8;
						if(!this.module.hasAchievementSetsSupport)
							achievementDescription = t("xeniaTaFlagsOnlineGameMode");
					}
					else if(flags & TrueAchievementsFlags.Collectable){
						groupId += 9;
						if(!this.module.hasAchievementSetsSupport)
							achievementDescription = t("xeniaTaFlagsCollectable");
					}
					else if((flags & TrueAchievementsFlags.CumulativeMinus) || (flags & TrueAchievementsFlags.CumulativePlus)){
						groupId += 10;
						if(!this.module.hasAchievementSetsSupport)
							achievementDescription = t("xeniaTaFlagsCumulative");
					}
					else if(flags & TrueAchievementsFlags.Level){
						groupId += 11;
						if(!this.module.hasAchievementSetsSupport)
							achievementDescription = t("xeniaTaFlagsLevel");
					}
				}
			}
			else if(this.achievementTypes){
				switch(achievement.flags?.type){
				case 'Completion':
					groupId += 1;
					if(!this.module.hasAchievementSetsSupport)
						achievementDescription = t("xeniaAchievementTypeCompletion");
					break;
				case 'Leveling':
					groupId += 2;
					if(!this.module.hasAchievementSetsSupport)
						achievementDescription = t("xeniaAchievementTypeLeveling");
					break;
				case 'Unlock':
					groupId += 3;
					if(!this.module.hasAchievementSetsSupport)
						achievementDescription = t("xeniaAchievementTypeUnlock");
					break;
				case 'Event':
					groupId += 4;
					if(!this.module.hasAchievementSetsSupport)
						achievementDescription = t("xeniaAchievementTypeEvent");
					break;
				case 'Tournament':
					groupId += 5;
					if(!this.module.hasAchievementSetsSupport)
						achievementDescription = t("xeniaAchievementTypeTournament");
					break;
				case 'Checkpoint':
					groupId += 6;
					if(!this.module.hasAchievementSetsSupport)
						achievementDescription = t("xeniaAchievementTypeCheckpoint");
					break;
				}
			}

			let achievable = true;
			if(this.taHideUnachievable){
				let flags = achievements.taFlags?.[achievement.id];
				if(flags && ((flags & TrueAchievementsFlags.Discontinued) ||
					(flags & TrueAchievementsFlags.PartlyDiscontinuedUnobtainable) ||
					(flags & TrueAchievementsFlags.Unobtainable))){

					achievable = false;
				}
			}

			result.groups[groupId].achievements.push({
				bAchieved: achieved,
				bHidden: achievement.flags?.secret === true,
				flAchieved: achievements.rarity?.[achievement.id] ?? 0,
				rtUnlocked: unlocked,
				strDescription: [
					((this.gamerscore && achievement.gamerscore) ? `G ${achievement.gamerscore}` : undefined),
					achievementDescription,
					(((achieved && this.descriptionLocked == null) || this.descriptionLocked === false) ?
						achievement.description_achieved :
						achievement.description_unachieved)
				].filter(d => d).join(' - '),
				strID: achievement.id.toString(),
				strImage: achievement.icon,
				strName: achievement.name,
				achievable: achievable
			});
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

	override icon = <FaXbox/>;

	override settingsComponent = () => {
		const { loadingData } = useMetaDeckState();
		const [userPath, setUserPath] = useState(this.userPath ?? '');
		const [language, setLanguage] = useState(this.config.language);
		const [openXBLApiKey, setOpenXBLApiKey] = useState(this.openXBLApiKey);

		const [gamerscore, setGamerscore] = useState(this.gamerscore);
		const [descriptionLocked, setDescriptionLocked] = useState(this.descriptionLocked);

		const [achievementTypes, setAchievementTypes] = useState(this.achievementTypes);
		const [dlcs, setDlcs] = useState(this.dlcs);
		const [titleUpdates, setTitleUpdates] = useState(this.titleUpdates);

		const [taFlags, setTaFlags] = useState(this.taFlags);
		const [taHideUnachievable, setTaHideUnachievable] = useState(this.taHideUnachievable);
		const [taFuzziness, setTaFuzziness] = useState(this.taFuzziness);
		const [taOverrides, setTaOverrides] = useState(this.taOverrides);

		const [dboxFuzziness, setDboxFuzziness] = useState(this.dboxFuzziness);
		const [dboxOverrides, setDboxOverrides] = useState(this.dboxOverrides);

		const [dlcOwnership, setDlcOwnership] = useState(this.dlcOwnership);
		const [dlcOverrides, setDlcOverrides] = useState(this.dlcOverrides);


		const currentLanguage = getCurrentLanguage();
		const defaultLanguage = langMap[currentLanguage] ? currentLanguage : 'en';

		const authUrl = "https://xbl.io/login";
		const keysUrl = "https://xbl.io/dashboard/keys";

		const userPathMarkdown = t("xeniaUserPathDesc")
			.replace("{xeniaPath}", "/home/deck/Emulation/roms/xbox360/content/<A010000011AA1111>/FFFE07D1/00010000/<A010000011AA1111>")
			.replace("{xeniaFile}", "Account") + "  \n" +
			t("xeniaUserPathInstructions") + "  \n" +
			`![Xenia Profile Menu](${xeniaProfile})`;

		const achievementTypesMarkdown = (this.module.hasAchievementSetsSupport ? t("xeniaAchievementTypesSetsDesc") : t("xeniaAchievementTypesPrefixDesc")) + "  \n" +
			t("settingsMutuallyExclusive")
				.replace("{setting}", (this.module.hasAchievementSetsSupport ? t("xeniaTaFlagsSets") : t("xeniaTaFlagsPrefixes")));

		const taFlagsMarkdown = (this.module.hasAchievementSetsSupport ? t("xeniaTaFlagsSetsDesc") : t("xeniaTaFlagsPrefixesDesc")) + "  \n" +
			t("settingsMutuallyExclusive")
				.replace("{setting}", (this.module.hasAchievementSetsSupport ? t("xeniaAchievementTypesSets") : t("xeniaAchievementTypesPrefix"))) + "  \n" +
			t("moreInfoUrl")
				.replace('{url}', '[trueachievements.com](https://www.trueachievements.com/help/achievementflags)')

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
								let result = await openFilePicker(FileSelectionType.FOLDER, userPath || '/home', true, true, undefined, undefined, true, true);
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
					<DialogControlsSectionHeader>{t("settingsDetails")}</DialogControlsSectionHeader>
					<Field
						label={t("xeniaGamerscore")}
						description={t("xeniaGamerscoreDesc")}>
						<Toggle
							value={gamerscore}
							disabled={loadingData.loading}
							onChange={(checked) => {
								setGamerscore(checked);
								this.gamerscore = checked;
							}}/>
					</Field>
					<Field
						label={t('xeniaDescription')}
						description={t('xeniaDescriptionDesc')}
						childrenContainerWidth={'fixed'}>
						<Dropdown
							rgOptions={[
								{ data: null, label: t("xeniaDescriptionBoth") },
								{ data: true, label: t("xeniaDescriptionLocked") },
								{ data: false, label: t("xeniaDescriptionUnlocked") }
							]}
							selectedOption={descriptionLocked}
							disabled={loadingData.loading}
							onChange={(newVal) => {
								setDescriptionLocked(newVal.data);
								this.descriptionLocked = newVal.data;
							}} />
					</Field>
				</DialogControlsSection>

				<DialogControlsSection>
					<DialogControlsSectionHeader>{(this.module.hasAchievementSetsSupport ? t("settingsAchievementsSets") : t("settingsAchievementsPrefixes"))}</DialogControlsSectionHeader>
					<Field
						label={(this.module.hasAchievementSetsSupport ? t("xeniaAchievementTypesSets") : t("xeniaAchievementTypesPrefix"))}
						description={<Markdown>{achievementTypesMarkdown}</Markdown>}>
						<Toggle
							value={achievementTypes}
							disabled={loadingData.loading}
							onChange={(checked) => {
								setAchievementTypes(checked);
								this.achievementTypes = checked;
							}}/>
					</Field>
					<Field
						label={(this.module.hasAchievementSetsSupport ? t("xeniaDlcsSets") : t("xeniaDlcsPrefix"))}
						description={(this.module.hasAchievementSetsSupport ? t("xeniaDlcsSetsDesc") : t("xeniaDlcsPrefixDesc"))}>
						<Toggle
							value={dlcs}
							disabled={loadingData.loading}
							onChange={(checked) => {
								setDlcs(checked);
								this.dlcs = checked;
							}}/>
					</Field>
					{
						this.module.hasAchievementSetsSupport ?
							<Field
								label={t("xeniaTitleUpdatesSets")}
								description={t("xeniaTitleUpdatesSetsDesc")}
								childrenContainerWidth={'fixed'}>
								<Dropdown
									rgOptions={[
										{ data: true, label: t("settingsAchievementsCreateSetNormal") },
										{ data: null, label: t("settingsAchievementsCreateSetDlc") },
										{ data: false, label: t("settingsAchievementsCreateSetNone") }
									]}
									selectedOption={titleUpdates}
									disabled={loadingData.loading}
									onChange={(newVal) => {
										setTitleUpdates(newVal.data);
										this.titleUpdates = newVal.data;
									}} />
							</Field> :
							<Field
								label={t("xeniaTitleUpdatesPrefix")}
								description={t("xeniaTitleUpdatesPrefixDesc")}>
								<Toggle
									value={(titleUpdates ?? true)}
									disabled={loadingData.loading}
									onChange={(checked) => {
										setTitleUpdates(checked);
										this.titleUpdates = checked;
									}}/>
							</Field>
					}
				</DialogControlsSection>

				<DialogControlsSection>
					<DialogControlsSectionHeader>{t("xeniaTrueAchievements")}</DialogControlsSectionHeader>
					<Field
						label={(this.module.hasAchievementSetsSupport ? t("xeniaTaFlagsSets") : t("xeniaTaFlagsPrefixes"))}
						description={<Markdown>{taFlagsMarkdown}</Markdown>}>
						<Toggle
							value={taFlags}
							disabled={loadingData.loading}
							onChange={(checked) => {
								setTaFlags(checked);
								this.taFlags = checked;
							}}/>
					</Field>
					<Field
						label={t("xeniaTaHideUnachievable")}
						description={t("xeniaTaHideUnachievableDesc")}>
						<Toggle
							value={taHideUnachievable}
							disabled={loadingData.loading}
							onChange={(checked) => {
								setTaHideUnachievable(checked);
								this.taHideUnachievable = checked;
							}}/>
					</Field>
					<Field
						label={t("fuzziness")}
						description={
							<SliderField
								value={taFuzziness}
								disabled={loadingData.loading}
								min={0}
								max={20}
								step={1}
								showValue={true}
								resetValue={5}
								editableValue={true}
								validValues={'steps'}
								onChange={(value) => {
									setTaFuzziness(value);
									this.taFuzziness = value;
								}}
							/>
						} />
					<IdOverrideComponent
						source={this}
						value={taOverrides}
						disabled={loadingData.loading}
						onChange={(value) => {
							let oldValue = this.taOverrides;
							setTaOverrides(value);
							this.taOverrides = value;
							void this.onOverridesChange(oldValue, value);
						}}
						resultsForApp={(appId) => this.throttle(() => this.getAllTAForGame(appId))}
						defaultResults={(results, appId) => this.pickDefaultTAEntry(results, appId)} />
				</DialogControlsSection>

				{ this.module.hasAchievementSetsSupport && <DialogControlsSection>
						<DialogControlsSectionHeader>{t("xeniaDBox")}</DialogControlsSectionHeader>
						<Field
							label={t("fuzziness")}
							description={
								<SliderField
									value={dboxFuzziness}
									disabled={loadingData.loading}
									min={0}
									max={20}
									step={1}
									showValue={true}
									resetValue={5}
									editableValue={true}
									validValues={'steps'}
									onChange={(value) => {
										setDboxFuzziness(value);
										this.dboxFuzziness = value;
									}}
								/>
							} />
						<IdOverrideDlcComponent
							source={this}
							value={dboxOverrides}
							disabled={loadingData.loading}
							onChange={(value) => {
								// Overrides' ids are already packed
								let oldValue = this.dboxOverrides;
								setDboxOverrides(value);
								this.dboxOverrides = value;
								void this.onOverridesChange(oldValue, value);
							}}
							resultsForApp={(appId) => Promise.resolve(
								(this.gameAchievements[appId]?.tus?.list ?? [])
									.map((t, i) => ({ id: i, title: t.name }))
									.concat((this.gameAchievements[appId]?.dlcs?.list ?? [])
										.map((d, i) => ({ id: dlcPackedOffset + i, title: d.name }))))}
							resultsForDlc={(appId, _) => this.throttle(() => this.getAllDBoxForGame(appId))}
							packAppAndDlc={(appId, dlc) => this.module.packAppAndDlcIds(appId, dlc)}
							unpackAppAndDlc={(id) => this.module.unpackAppAndDlcIds(id)}
							defaultResults={async (results, appId, dlc) => {
								let entries = dlc >= dlcPackedOffset ? this.gameAchievements[appId]?.dlcs?.list : this.gameAchievements[appId]?.tus?.list;
								if(dlc >= dlcPackedOffset)
									dlc -= dlcPackedOffset;
								if(!entries?.[dlc])
									return [];
								else
									return this.pickDefaultDBoxEntry(results, entries![dlc].name);
							}} />
					</DialogControlsSection>
				}

				<DialogControlsSection>
					<DialogControlsSectionHeader>{t("xeniaOpenXbl")}</DialogControlsSectionHeader>
					<Field
						label={t("xeniaOpenXblApiKey")}
						description={
							<TextField
								value={openXBLApiKey}
								disabled={loadingData.loading}
								onChange={(event) => {
									setOpenXBLApiKey(event.target.value);
									this.openXBLApiKey = event.target.value;
								}}/>
						} />
					<Field description={
						<Markdown>{t("xeniaOpenXBLApiKeyInstructions")
							.replace("{openXblUrl}", `[xbl.io](${authUrl})`)
							.replace("{keysUrl}", `[xbl.io/dashboard/keys](${keysUrl})`)
							.replace("{button}", "Create New Key")}</Markdown>
					}>
						<DialogButton
							onClick={() => void copyToClipboard(authUrl)}>
							{t("copyAuthUrl")}
						</DialogButton>
						<DialogButton
							onClick={() => void copyToClipboard(keysUrl)}>
							{t("copyKeyUrl")}
						</DialogButton>
					</Field>
				</DialogControlsSection>

				{
					this.module.hasAchievementSetsSupport && <DialogControlsSection>
						<DialogControlsSectionHeader>{t("settingsAchievementsDlcs")}</DialogControlsSectionHeader>
						<Field
							label={t("xeniaDlcOwnership")}
							description={t("xeniaDlcOwnershipDesc")}>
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