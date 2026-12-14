import { FaClipboardCheck } from "react-icons/fa";
import { SteamAppTypeShortcut, StoreCategory, type AchievementsData } from "../../Interfaces";
import Logger from "../../logger";
import type { Mounts } from "../../System";
import { t } from "../../useTranslations";
import { Module, type ModuleCache, type ModuleConfig } from "../Module";
import type { AchievementsProvider } from "./AchievementsProvider";
import { afterPatch, beforePatch, callOriginal, DialogControlsSection, Field, findModuleExport, replacePatch, Toggle, type Patch } from "@decky/ui";
import type { AllAchievements, AppData, GlobalAchievements, Hook, SteamAppDetails, SteamAppOverview } from "../../SteamTypes";
import { grayScaleIcon, stateTransaction } from "../../util";
import { useMetaDeckState } from "../../MetaDeckState";
import { useState } from "react";
import React from "react";
import { RetroAchievementsAchievementsProvider, type RetroAchievementsAchievementsProviderCache, type RetroAchievementsAchievementsProviderConfig } from "./providers/RetroAchievementsAchievementsProvider";
import { RPCS3AchievementsProvider, type RPCS3AchievementsProviderCache, type RPCS3AchievementsProviderConfig } from "./providers/RPCS3AchievementsProvider";
import { XeniaAchievementsProvider, type XeniaAchievementsProviderCache, type XeniaAchievementsProviderConfig } from "./providers/XeniaAchievementsProvider";
import { GOGAchievementsProvider, type GOGAchievementsProviderCache, type GOGAchievementsProviderConfig } from "./providers/GOGAchievementsProvider";
import { ELibraryAssetType } from "@decky/ui/dist/globals/steam-client/App";
import dlcRibbon from '../../../../assets/dlc-ribbon.png';
import { ShadPS4AchievementsProvider, type ShadPS4AchievementsProviderCache, type ShadPS4AchievementsProviderConfig } from "./providers/ShadPS4AchievementsProvider";
import { cloneDeep } from "lodash-es";
import { Vita3KAchievementsProvider, type Vita3KAchievementsProviderCache, type Vita3KAchievementsProviderConfig } from "./providers/Vita3KAchievementsProvider";

const headerWidth = 460;
const headerHeight = 215;

// https://stackoverflow.com/a/21961894
/**
 * By Ken Fyrstenberg Nilsen
 *
 * drawImageProp(context, image [, x, y, width, height [,offsetX, offsetY]])
 *
 * If image and context are only arguments rectangle will equal canvas
*/
function drawImageProp(ctx: CanvasRenderingContext2D, img: HTMLImageElement, x?: number, y?: number, w?: number, h?: number, offsetX?: number, offsetY?: number) {
    if (arguments.length === 2) {
        x = y = 0;
        w = ctx.canvas.width;
        h = ctx.canvas.height;
    }

    // default offset is center
    offsetX = typeof offsetX === "number" ? offsetX : 0.5;
    offsetY = typeof offsetY === "number" ? offsetY : 0.5;

    // keep bounds [0.0, 1.0]
    if (offsetX < 0) offsetX = 0;
    if (offsetY < 0) offsetY = 0;
    if (offsetX > 1) offsetX = 1;
    if (offsetY > 1) offsetY = 1;

    var iw = img.width,
        ih = img.height,
        r = Math.min(w! / iw, h! / ih),
        nw = iw * r,   // new prop. width
        nh = ih * r,   // new prop. height
        cx, cy, cw, ch, ar = 1;

    // decide which gap to fill    
    if (nw < w!) ar = w! / nw;                             
    if (Math.abs(ar - 1) < 1e-14 && nh < h!) ar = h! / nh;  // updated
    nw *= ar;
    nh *= ar;

    // calc source rectangle
    cw = iw / (nw / w!);
    ch = ih / (nh / h!);

    cx = (iw - cw) * offsetX;
    cy = (ih - ch) * offsetY;

    // make sure source rectangle is valid
    if (cx < 0) cx = 0;
    if (cy < 0) cy = 0;
    if (cw > iw) cw = iw;
    if (ch > ih) ch = ih;

    // fill image in dest. rectangle
    ctx.drawImage(img, cx, cy, cw, ch, x!, y!, w!, h!);
}

function cropAndOverlayDlcRibbon(imageOrUrl: string): Promise<string>{
	return new Promise<string>((resolve, reject) => {
		let img = new Image();
		img.crossOrigin = 'Anonymous';
		img.onload = () => {
			// 1. Create off-screen canvas and context
			const canvas = document.createElement('canvas');
			const ctx = canvas.getContext('2d')!;
			
			// Header size
			canvas.width = headerWidth;
			canvas.height = headerHeight;

			// 2. Draw image onto canvas
			drawImageProp(ctx, img);

			let ribbon = new Image();
			ribbon.crossOrigin = 'Anonymous';
			ribbon.onload = () => {	
				ctx.drawImage(ribbon, 0, 0);

				resolve(canvas.toDataURL('image/png'));
			};

			ribbon.src = dlcRibbon;
		};
		
		img.onerror = (_, __, ___, ____, e) => reject(e);

		img.src = imageOrUrl;
	});
}

type GetGameAchievementsType = {
	achievements: {
		internal_name: string; // Unique per game (not per set)
		localized_name: string;
		localized_desc: string;
		icon: string;
		icon_gray: string;
		hidden: boolean;
		player_percent_unlocked: string; // ???
		internal_key: number; // Unique per game (not per set)
		min_progress_int?: number;
		max_progress_int?: number;
		groupid?: number; // 0/undefined for base
		archived: boolean; // Should be false for events/timed achievements(?)
		progress_type: number; // Enum ???
		min_progress_float?: number;
		max_progress_float?: number;
	}[];
	schema_version: number; // Can be 0(?)
	groups: {
		groupid: number; // 0 is reserved for base game
		localized_name: string; // Localized name of group, should be "" for group id 0
		dlcappid: number; // 0 for none
		archived: boolean; // Should be false
		developeronly: boolean; // Should be false
		order: number; // 0-based, base game should be 0, and others can be sorted
		ispublic: boolean; // Should be true
		total_achievements: number;
		completion_achievements: number;
	}[];
	schema_hash: number; // Can be 0(?)
};

type GetGlobalAchievementPercentagesType = {
	achievements: {
		internal_key: number;
		player_percent_unlocked: number; // flAchieved Percentage of players who achieved (0-100), min should be 0.1 by default
	}[];
	groups: {
		groupid: number;
		player_percent_completed: number; // Min of flAchieved of achievements in group
	}[];
};

type GetUserAchievementsType = {
	achievements: {
		internal_key: number;
		unlocked: boolean;
		unlock_time: number;
		progress_int?: number;
		progress_float?: number;
	}[];
	schema_version: number;
	schema_hash: number;
	groups: {
		groupid: number,
		is_achievable: boolean,
		completed_achievements: number,
		is_completed: boolean, // Should be true if all completed
		time_completed: number; // Should be max unlock_time of all achievements in group
	}[];
};

type CacheEvent = {
	type: "added" | "removed" | "updated" | "observerResultsUpdated";
	query: {
		queryKey: any[];
		state: {
			data?: any;
			dataUpdateCount: number;
			dataUpdatedAt: number; // Date.getTime()

			error: Error | null;
			errorUpdateCount: number;
			errorUpdatedAt: number; // Date.getTime()

			fetchFailureCount: 0;
			fetchFailureReason: Error | null;
			fetchMeta: null;
			fetchStatus: "idle";

			isInvalidated: boolean;
			status: "success" | "error";
		};
	};
	action: {
		data?: any;
		dataUpdatedAt: number; // Date.getTime()
		type: "success" | "error";
	}
};

type AchievementsSchemaType = {
	appid: number;
	groups: {
		achievements: {
			icon_achieved?: string;
			icon_unachieved?: string;
		}[];
	}[];
};
type AppDefaultInfo = {
	appid: number;
	success: number; // 1
	visible: boolean; // true
	name: string;
	type: number; // 0 game, 4 dlc
}

const imageUrlRegex = /((?:https?:\/\/|data:image\/).+?)(?=https?:\/\/|data:image\/|$)/g;

const maxDlcs = 4096;

// DEV: figure out what is bypassCounter in MetadataModule and if we can use that too (maybe it's to avoid multiple requests or ripples?)

export interface AchievementsConfig extends ModuleConfig<AchievementsProviderConfigs>{
	category: boolean;
	app_details: boolean;
	overlay_menu: boolean;
	dlc_ribbon: boolean;
}

export interface AchievementsCache extends ModuleCache<AchievementsProviderCaches, AchievementsData>{

}

export interface AchievementsProviderConfigs{
	ra: RetroAchievementsAchievementsProviderConfig;
	rpcs3: RPCS3AchievementsProviderConfig;
	shadps4: ShadPS4AchievementsProviderConfig;
	vita3k: Vita3KAchievementsProviderConfig;
	xenia: XeniaAchievementsProviderConfig;
	gog: GOGAchievementsProviderConfig;
}

export interface AchievementsProviderCaches{
	ra: RetroAchievementsAchievementsProviderCache;
	rpcs3: RPCS3AchievementsProviderCache;
	shadps4: ShadPS4AchievementsProviderCache;
	vita3k: Vita3KAchievementsProviderCache;
	xenia: XeniaAchievementsProviderCache;
	gog: GOGAchievementsProviderCache;
}

export class AchievementsModule extends Module<"achievements", AchievementsProvider<any>>{
	identifier = "achievements" as const;
	title = t("moduleAchievements");

	logger: Logger = new Logger(this.identifier);

	public hasAchievementSetsSupport!: boolean; // Assigned in addMounts, not assigning because overrides addMounts otherwise
	private queryCache?: {
		getQueryCache(): {
			findAll(options: { predicate: (query: CacheEvent['query']) => boolean; }): CacheEvent['query'][];
			subscribe(callback: (event: CacheEvent) => void): () => void; // Returns function to call to unsubscribe
			notify(event: CacheEvent): void;
		};
		invalidateQueries(params: {
			queryKey: any[];
			exact?: boolean;
		}): any;
	}

	providers: AchievementsProvider<any>[] = [
		new RetroAchievementsAchievementsProvider(this),
		new RPCS3AchievementsProvider(this),
		new ShadPS4AchievementsProvider(this),
		new Vita3KAchievementsProvider(this),
		new XeniaAchievementsProvider(this),
		new GOGAchievementsProvider(this)
	];

	override async removeCache(appId: number): Promise<void> {
		let dlcs = this.data[appId]?.dlcs?.length ?? 0;

		await super.removeCache(appId);

		if(this.hasAchievementSetsSupport && this.queryCache){
			// Remove achievements cache
			this.queryCache.invalidateQueries({
				queryKey: ["achievements", appId]
			});

			// Remove info cache for base game + dlcs
			this.queryCache.invalidateQueries({
				queryKey: ["StoreItem", "app_" + appId]
			});
			for(let i = 0; i < dlcs; i++){
				let id = this.packAppAndDlcIds(appId, i);

				this.queryCache.invalidateQueries({
					queryKey: ["StoreItem", "app_" + id]
				});

				await SteamClient.Apps.ClearCustomArtworkForApp(id, ELibraryAssetType.Header);
			}
		}

		let appData = appDetailsStore.GetAppData(appId);
		if (!appData?.details)
			return;

		stateTransaction(() => {
			appData.details!.achievements = {
				nAchieved: 0,
				nTotal: 0,
				vecAchievedHidden: [],
				vecHighlight: [],
				vecUnachieved: []
			};

			appDetailsCache.SetCachedDataForApp(appId, "achievements", 2, appData.details!.achievements);
		});
	}

	protected override async removeCacheRefetch(appId: number): Promise<void> {
		await super.removeCache(appId);

		let appData = appDetailsStore.GetAppData(appId);
		if (appData?.details){
			stateTransaction(() => {
				appData.details!.achievements = {
					nAchieved: 0,
					nTotal: 0,
					vecAchievedHidden: [],
					vecHighlight: [],
					vecUnachieved: []
				};

				appDetailsCache.SetCachedDataForApp(appId, "achievements", 2, appData.details!.achievements);
			});
		}

		// Clear only progress
		if(this.hasAchievementSetsSupport && this.queryCache){
			this.queryCache.invalidateQueries({
				queryKey: ["achievements", appId, "user_achievements"],
				exact: true
			});
		}
	}

	addMounts(mounts: Mounts): void {
		const module = this;

		async function replaceImages(achievements: AchievementsData['groups'][0]['achievements']){
			for(let achievement of achievements){
				achievement.strImage = achievement.strImageLocked
					?? (achievement.strImage ? await grayScaleIcon(achievement.strImage) : achievement.strImage);
			}
		}

		// DEV: What is this?
		// Maybe use SteamClient.Apps.GetMyAchievementsForApp?
		mounts.addPatchMount({
			patch(): Patch{
				const Achievements = findModuleExport(mProp => mProp?.m_mapMyAchievements);
				module.logger.debug("Achievements", Achievements);

				return replacePatch(
					Achievements.__proto__,
					"LoadMyAchievements",
					args => {
						if(!module.isValid || module.excludedApps.includes(args[0]))
							return callOriginal;

						if (appStore.GetAppOverviewByAppID(args[0])?.app_type === SteamAppTypeShortcut &&
							!Achievements.m_mapGlobalAchievements.has(args[0])){

							module.logger.debug("LoadMyAchievements");
								
							const data = module.fetchData(args[0]);
							if(data){
								let user: AllAchievements['data'] = {
									achieved: {},
									hidden: {},
									unachieved: {}
								};
								let global: GlobalAchievements['data'] = {};
								for(let group of data.groups){
									for(let achievement of group.achievements){
										if(achievement.bAchieved)
											user.achieved[achievement.strID] = achievement;
										else{
											// Replace the image with the locked one (we copy properties to avoid changing them),
											// we'll run them in another promise below
											achievement = { ...achievement };

											if(achievement.bHidden)
												user.hidden[achievement.strID] = achievement;
											else
												user.unachieved[achievement.strID] = achievement;
										}

										global[achievement.strID] = achievement.flAchieved;
									}
								}
								// Replace images with locked ones
								let hiddenOrUnachieved = Object.values(user.hidden)
									.concat(Object.values(user.unachieved));
								if(hiddenOrUnachieved.length)
									void replaceImages(hiddenOrUnachieved);

								Achievements.m_mapMyAchievements.set(args[0], {
									loading: false,
									data: user
								} as AllAchievements);
								Achievements.m_mapGlobalAchievements.set(args[0], {
									loading: false,
									data: global
								} as GlobalAchievements);
							}
							
							return;
						}

						return callOriginal;
					}
				);
			}
		});

		// Adds games to Library filter where achievements are supported
		mounts.addPatchMount({
			patch(): Patch
			{
				return replacePatch(
					// @ts-ignore
					appStore.allApps[0].__proto__,
					"BHasStoreCategory",
					function (args)
					{
						// @ts-ignore
						if (!module.isValid || !module.category || module.excludedApps.includes((this as SteamAppOverview).appid))
							return callOriginal;

						// @ts-ignore
						if ((this as SteamAppOverview).app_type == SteamAppTypeShortcut &&
							args[0] === StoreCategory.Achievements){

							// @ts-ignore
							const data = module.fetchData((this as SteamAppOverview).appid);
							if (data?.groups.some(g => g.achievements.length))
								return true;
						}

						return callOriginal;
					}
				);
			}
		});

		// Patching appDetailsStore.GetAchievements retrieves them only on app details,
		// while patching appDetailsStore.GetAppData retrieves them also on overlay
		function achievementsAppData(appId: number, appData: AppData){
			if(!appData.details || appData.details.achievements?.nTotal ||
				(appData.bLoadingAchievments && !module.hasCachedData(appId))){

				return;
			}

			// Start loading achievements and wait for them to finish
			appData.bLoadingAchievments = true;
			const data = module.fetchData(appId);
			if(!module.hasCachedData(appId))
				return;

			let achievements = data?.groups.flatMap(g => g.achievements);
			let achieved = achievements?.filter(a => a.bAchieved);
			const nAchieved = achieved?.length ?? 0;
			const nTotal = achievements?.length ?? 0;
			const vecHighlight = (achieved?.filter(a => !a.bHidden) ?? [])
				.slice(0, 12); // We limit highlighted achievements to 12
			const vecAchievedHidden = achievements
				?.filter(a => a.bAchieved && a.bHidden === true)
				?? [];
			// Replace the image with the locked one (we copy properties to avoid changing them),
			// we'll run them in another promise below
			const vecUnachieved = achievements
				?.filter(a => !a.bAchieved)
				.map(a => ({ ...a }))
				?? [];
			// Replace images with locked ones
			if(vecUnachieved.length)
				void replaceImages(vecUnachieved);

			stateTransaction(() => {
				appData.details!.achievements = {
					nAchieved,
					nTotal,
					vecAchievedHidden,
					vecHighlight,
					vecUnachieved
				};

				appDetailsCache.SetCachedDataForApp(appId, "achievements", 2, appData.details!.achievements);
			});
			appData.bLoadingAchievments = false;
		}
		// DEV: deprecated for future versions?
		mounts.addPatchMount({
			patch(): Patch{
				return beforePatch(
					appDetailsStore.__proto__,
					"GetAchievements",
					args => {
						if(!module.isValid || module.overlayMenu || module.excludedApps.includes(args[0]) ||
							appStore.GetAppOverviewByAppID(args[0]).app_type != SteamAppTypeShortcut){

							return;
						}

						module.logger.debug("GetAchievements");

						let appData = appDetailsStore.GetAppData(args[0]);
						achievementsAppData(args[0], appData);
					}
				);
			}
		});
		mounts.addPatchMount({
			patch(): Patch{
				return afterPatch(
					appDetailsStore.__proto__,
					"GetAppData",
					(args, appData: AppData) =>{
						if(!module.isValid || !module.overlayMenu || module.excludedApps.includes(args[0]) || !appData.details)
							return appData;

						const overview = appStore.GetAppOverviewByAppID(args[0]);
						if(overview.app_type != SteamAppTypeShortcut)
							return appData;

						achievementsAppData(args[0], appData);

						return appData;
					}
				);
			}
		});

		// Achievements section on app details page
		mounts.addPatchMount({
			patch(): Patch{
				const AppDetailsSections = findModuleExport((mProp) => (
					typeof mProp === 'function' && // class
					typeof mProp.prototype?.GetSections === 'function'
				));
				module.logger.debug("AppDetailsSections", AppDetailsSections);

				return afterPatch(AppDetailsSections.prototype, 'GetSections', function(this: any, _: Record<string, unknown>[], ret: Set<string>){
					const overview: SteamAppOverview = this?.props?.overview;
					if (module.isValid && overview?.app_type === SteamAppTypeShortcut && !module.excludedApps.includes(overview.appid)){
						if (module.appDetails)
							ret.add("achievements");
						else
							ret.delete("achievements");
					}

					return ret;
				});
			}
		});

		// Refresh achievements progress on overlay opened and app close,
		// clear cache and refetch
		let appCloseLifetimeHook: Hook;
		let overlayOpenLifetimeHook: Hook;
		async function refetchAndUpdateAppData(appId: number){
			let data = await module.refetchDataAsync(appId);
			if(!data)
				return;

			let appData = appDetailsStore.GetAppData(appId);
			achievementsAppData(appId, appData);
		}
		mounts.addMount({
			mount(){
				overlayOpenLifetimeHook = SteamClient.Overlay.RegisterForOverlayActivated((_, appId, active) => {
					if (!module.isValid || module.excludedApps.includes(appId))
						return;

					if(active && appStore.GetAppOverviewByAppID(appId).app_type == SteamAppTypeShortcut)
						void refetchAndUpdateAppData(appId)
				});
				appCloseLifetimeHook = SteamClient.GameSessions.RegisterForAppLifetimeNotifications(update =>{
					if (!module.isValid || module.excludedApps.includes(update.unAppID))
						return;

					if (!update.bRunning && appStore.GetAppOverviewByAppID(update.unAppID).app_type == SteamAppTypeShortcut)
						void refetchAndUpdateAppData(update.unAppID);
				});
			},
			dismount(){
				overlayOpenLifetimeHook?.unregister();
				appCloseLifetimeHook?.unregister();
			}
		});

		// Support for achievement sets (now in beta)
		// DEV: need to reset Steam query cache in resetCache
		module.queryCache = findModuleExport((mProp) => (
			typeof mProp === 'object' &&
			typeof mProp.getQueryCache === 'function'
		));
		(window as any).queryCache = module.queryCache;
		console.log("Cache", module.queryCache);
		const PlayerModule = findModuleExport((mProp) => (
			typeof mProp === 'object' &&
			typeof mProp.GetGameAchievements === 'function'
		));
		console.log("PlayerModule", PlayerModule);
		const AppInfo = findModuleExport((mProp) => (
			typeof mProp === 'object' &&
			typeof mProp.LoadAppInfoBatchFromLocalCache === 'function'
		));
		console.log("AppInfo", AppInfo, AppInfo.__proto__);
		if(PlayerModule && module.queryCache && PlayerModule.GetGameAchievements &&
			PlayerModule.GetGlobalAchievementPercentages &&
			PlayerModule.GetUserAchievements && AppInfo){

			module.hasAchievementSetsSupport = true;

			// DEV: maybe move all patches to getQueryCache?

			// Retrieve achievements
			async function fetchGameAchievements(appId: number, ret: Promise<any>): Promise<any>{
				let data = await module.fetchDataAsync(appId);

				module.logger.debug("GetGameAchievements data", data);

				let i = 0;
				let j = 0;
				let result: GetGameAchievementsType = {
					achievements: [],
					schema_version: 0,
					groups: [],
					schema_hash: 0
				};

				if(data?.groups){
					for(let group of data.groups){
						let groupId = i++;

						if(groupId !== 0){
							result.groups.push({
								groupid: groupId,
								localized_name: group.name,
								dlcappid: (group.dlc != null && data.dlcs?.[group.dlc]) ?
									module.packAppAndDlcIds(appId, group.dlc) :
									0,
								archived: false,
								developeronly: false,
								order: groupId,
								ispublic: true,
								total_achievements: group.achievements.length,
								completion_achievements: group.achievements.length
							});
						}

						for(let achievement of group.achievements){
							result.achievements.push({
								internal_name: achievement.strID,
								localized_name: achievement.strName,
								localized_desc: achievement.strDescription,
								icon: achievement.strImage,
								icon_gray: achievement.strImageLocked
									?? (achievement.strImage ? await grayScaleIcon(achievement.strImage) : achievement.strImage),
								hidden: achievement.bHidden,
								player_percent_unlocked: achievement.flAchieved.toString(),
								internal_key: j++,
								max_progress_int: achievement.flMaxProgress,
								min_progress_int: achievement.flMinProgress,
								groupid: groupId === 0 ? undefined : groupId,
								archived: achievement.achievable === false,
								progress_type: 0, // ???
								max_progress_float: achievement.flMaxProgress,
								min_progress_float: achievement.flMinProgress
							});
						}
					}
				}

				module.logger.debug("GetGameAchievements result", result);

				// Await promise to retrieve message class and message type, and re-create it with a new body
				let response = await ret;
				let newResponse = response.__proto__.constructor.InitFromObject(response.Body().__proto__.constructor, result);
				newResponse.Hdr().set_eresult(1);

				// Something is editing the cache outside of events,
				// so we cannot track it and we attempt to fix it whenever we can
				module.fixAchievementIcons();

				return newResponse;
			}
			mounts.addPatchMount({
				patch(): Patch{
					return afterPatch(PlayerModule, "GetGameAchievements", function(args: any[], ret: Promise<any>){
						let appId = args[1]?.appid;
						
						if(!module.isValid || !appId || module.excludedApps.includes(appId))
							return ret;

						const overview = appStore.GetAppOverviewByAppID(appId);
						if(overview.app_type != SteamAppTypeShortcut)
							return ret;

						return fetchGameAchievements(appId, ret);
					});
				}
			});

			// Retrieve rarity
			async function fetchAchievementPercentages(appId: number, ret: Promise<any>): Promise<any>{
				let data = await module.fetchDataAsync(appId);

				module.logger.debug("GetGlobalAchievementPercentages data", data);

				let i = 0;
				let j = 0;
				let result: GetGlobalAchievementPercentagesType = {
					achievements: [],
					groups: []
				};
				if(data){
					for(let group of data.groups){
						result.groups.push({
							groupid: i++,
							player_percent_completed: group.achievements.length ? Math.min(...group.achievements.map(a => a.flAchieved || 0.1)) : 0
						});

						for(let achievement of group.achievements){
							result.achievements.push({
								internal_key: j++,
								player_percent_unlocked: achievement.flAchieved || 0.1
							});
						}
					}
				}

				module.logger.debug("GetGlobalAchievementPercentages result", result);

				// Await promise to retrieve message class and message type, and re-create it with a new body
				let response = await ret;
				let newResponse = response.__proto__.constructor.InitFromObject(response.Body().__proto__.constructor, result);
				newResponse.Hdr().set_eresult(1);

				return newResponse;
			}
			mounts.addPatchMount({
				patch(): Patch{
					return afterPatch(PlayerModule, "GetGlobalAchievementPercentages", function(args: any[], ret: Promise<any>){
						let appId = args[1]?.appid;

						if(!module.isValid || !appId || module.excludedApps.includes(appId))
							return ret;

						const overview = appStore.GetAppOverviewByAppID(appId);
						if(overview.app_type != SteamAppTypeShortcut)
							return ret;

						return fetchAchievementPercentages(appId, ret);
					});
				}
			});

			// Retrieve progress
			async function fetchUserAchievements(appId: number, ret: Promise<any>): Promise<any>{
				let data = await module.fetchDataAsync(appId);

				module.logger.debug("GetUserAchievements data", data);

				let i = 0;
				let j = 0;
				let result: GetUserAchievementsType = {
					achievements: [],
					schema_version: 0,
					schema_hash: 0,
					groups: []
				};
				if(data){
					for(let group of data.groups){
						let completedAchievements = group.achievements.filter(a => a.bAchieved === true).length;
						result.groups.push({
							groupid: i++,
							is_achievable: group.dlc == null || data.dlcs?.[group.dlc]?.owned !== false,
							completed_achievements: completedAchievements,
							is_completed: completedAchievements === group.achievements.length,
							time_completed: (group.achievements.length && completedAchievements === group.achievements.length) ?
								Math.max(...group.achievements.map(a => a.rtUnlocked)) :
								0
						});

						for(let achievement of group.achievements){
							result.achievements.push({
								internal_key: j++,
								unlocked: achievement.bAchieved,
								unlock_time: achievement.rtUnlocked,
								progress_int: achievement.flCurrentProgress,
								progress_float: achievement.flCurrentProgress
							});
						}
					}
				}

				module.logger.debug("GetUserAchievements result", result);

				// Await promise to retrieve message class and message type, and re-create it with a new body
				let response = await ret;
				let newResponse = response.__proto__.constructor.InitFromObject(response.Body().__proto__.constructor, result);
				newResponse.Hdr().set_eresult(1);

				return newResponse;
			}
			mounts.addPatchMount({
				patch(): Patch{
					return afterPatch(PlayerModule, "GetUserAchievements", function(args: any[], ret: Promise<any>){
						let appId = args[1]?.appid;

						if(!module.isValid || !appId || module.excludedApps.includes(appId))
							return ret;

						const overview = appStore.GetAppOverviewByAppID(appId);
						if(overview.app_type != SteamAppTypeShortcut)
							return ret;

						return fetchUserAchievements(appId, ret);
					});
				}
			});

			
			let cacheFixSubscription: () => void;
			// Every branch in this patch should have a stop condition, not to cause loops when editing and re-sending the events
			mounts.addMount({
				mount(){
					cacheFixSubscription = module.queryCache!.getQueryCache().subscribe(event => {
						//if(event.query.queryKey.length >= 3 && event.query.queryKey[0] === "achievements" && event.query.queryKey[2] === "schema")
						//	console.log("cache", event.type, event);

						if(event.type !== 'added' && event.type !== 'updated' && event.type !== 'observerResultsUpdated')
							return;

						// Fix icons
						if(module.isUnpatchedAchievementsQuery(event.query))
							module.fixQueryItemsAchievementIcons([event.query], event.type);

						// Add info about custom DLCs
						if(event.query.queryKey.length >= 3 && event.query.queryKey[0] === "StoreItem" &&
							(event.query.queryKey[1]?.toString?.() as string)?.startsWith("app_") &&
							event.query.queryKey[2] === "default_info" &&
							((event.query.state.data && !(event.query.state.data as AppDefaultInfo).name) ||
								event.query.state.error)){
							
							// Retrieve packed app and dlc ids
							let id = parseInt((event.query.queryKey[1].toString() as string).substring("app_".length) || "0", 10);
							if(id){
  								const [appId, dlcId] = module.unpackAppAndDlcIds(id);
								if(appStore.GetAppOverviewByAppID(appId)?.app_type == SteamAppTypeShortcut &&
									module.hasData(appId)){

									let data = module.fetchData(appId);
									if(data){
										let dlcInfo = data.dlcs?.[dlcId];
										if(dlcInfo){
											// Reset errors
											if(event.query.state.error){
												event.query.state.error = null;
												event.query.state.errorUpdateCount = 0;
												event.query.state.errorUpdatedAt = 0;

												event.query.state.fetchFailureCount = 0;
												event.query.state.fetchFailureReason = null;
											}

											event.query.state.data ??= {
												id: id,
												name: '',
												item_type: 0
											};
											(event.query.state.data as AppDefaultInfo).success = 1;
											(event.query.state.data as AppDefaultInfo).visible = true;
											if(dlcInfo.name)
												(event.query.state.data as AppDefaultInfo).name = dlcInfo.name;
											(event.query.state.data as AppDefaultInfo).type = 4;

											event.query.state.status = "success";
											event.query.state.dataUpdateCount = (event.query.state.dataUpdateCount ?? 0) + 1;
											event.query.state.dataUpdatedAt = Date.now();

											// Send an update event, in case someone else is subscribed
											setTimeout(() => module.queryCache!.getQueryCache().notify(event));
										}
									}
								}
							}
						}
					});
				},
				dismount() {
					cacheFixSubscription();
				}
			});

			// Prevent retrieving info about shortcuts, since their appid might break serialization
			// jspb.BinaryConstants.TWO_TO_32
			mounts.addPatchMount({
				patch(): Patch{
					return replacePatch(AppInfo.__proto__, "LoadAppInfoBatchFromLocalCache", function(args: any[]){
						if(args.length && Array.isArray(args[0]) && args[0].some(a => a >= 2147483648))
							return Promise.resolve([]);
						else
							return callOriginal;
					});
				}
			});

			// Display info and custom images for DLCs
			mounts.addPatchMount({
				patch(): Patch{
					const patch = replacePatch((appStore as any).__proto__, "GetAppOverviewByAppID", function(args: any[]){
						const id = args[0] ?? 0;

						const [appId, dlcId] = module.unpackAppAndDlcIds(id);
						const appOverview = patch.original.bind(appStore)(appId) as SteamAppOverview;
						if(appOverview?.app_type != SteamAppTypeShortcut ||
							!module.hasData(appId)){

							return callOriginal;
						}

						let data = module.fetchData(appId);
						if(!data)
							return callOriginal;

						let dlcInfo = data.dlcs?.[dlcId];
						if(!dlcInfo)
							return callOriginal;

						return {
							app_type: SteamAppTypeShortcut, // Maybe DLC?
							gameid: id,
							appid: id,
							display_name: appOverview.display_name + ": " + dlcInfo.name,
							BHasCustomImages: () => false
						} as SteamAppOverview;
					});
					return patch;
				}
			});
			mounts.addPatchMount({
				patch(): Patch{
					return replacePatch(appDetailsStore.__proto__, "GetHeaderImages", function(args: any[]){
						const id = args[0]?.appid;

						const [appId, dlcId] = module.unpackAppAndDlcIds(id);
						if(appStore.GetAppOverviewByAppID(appId)?.app_type != SteamAppTypeShortcut ||
							!module.hasData(appId)){

							return callOriginal;
						}

						let data = module.fetchData(appId);
						if(!data)
							return callOriginal;

						let dlcInfo = data.dlcs?.[dlcId];
						if(!dlcInfo?.image)
							return callOriginal;

						return [ dlcInfo.image ];
					});
				}
			});
		}
		else
			module.hasAchievementSetsSupport = false;
	}

	
	private isUnpatchedAchievementIcon(url?: string): boolean{
		let match = url?.match(imageUrlRegex);
			return !!match?.length && match.length > 1;
	}

	private patchAchievementIcon(url: string): string{
		return url.match(imageUrlRegex)![1];
	}

	private isUnpatchedAchievementsQuery(query: CacheEvent['query']){
		return query.queryKey.length >= 3 &&
			query.queryKey[0] === "achievements" && query.queryKey[2] === "schema" &&
			query.state.data && appStore.GetAppOverviewByAppID((query.state.data as AchievementsSchemaType).appid).app_type == SteamAppTypeShortcut &&
			(query.state.data as AchievementsSchemaType).groups
				.some(g => g.achievements.some(a => this.isUnpatchedAchievementIcon(a.icon_achieved) || this.isUnpatchedAchievementIcon(a.icon_unachieved)));
	}

	private fixAchievementIcons(){
		let queryItems = this.queryCache?.getQueryCache()?.findAll({
			predicate: query => this.isUnpatchedAchievementsQuery(query)
		});
		if(!queryItems?.length)
			return;

		this.fixQueryItemsAchievementIcons(queryItems);
	}

	private fixQueryItemsAchievementIcons(queryItems: CacheEvent['query'][], type: CacheEvent['type'] = "updated"){
		if(!queryItems?.length)
			return;

		for(let item of queryItems){
			// Patch the urls
			for(let group of (item.state.data as AchievementsSchemaType).groups){
				for(let achievement of group.achievements){
					if(this.isUnpatchedAchievementIcon(achievement.icon_achieved))
						achievement.icon_achieved = this.patchAchievementIcon(achievement.icon_achieved!);
					if(this.isUnpatchedAchievementIcon(achievement.icon_unachieved))
						achievement.icon_unachieved = this.patchAchievementIcon(achievement.icon_unachieved!);
				}
			}

			item.state.dataUpdatedAt = Date.now();
		}

		// Send an update event, in case someone is subscribed
		// DEV: this is not ideal, since it takes some time and we get a bunch of violations in the console,
		// maybe find a better way to do this
		setTimeout(() => queryItems.forEach(item => this.queryCache?.getQueryCache().notify({
			type: type,
			query: item,
			action: {
				type: 'success',
				data: item.state.data,
				dataUpdatedAt: item.state.dataUpdatedAt
			}
		})));
	}

	progressDescription(data?: AchievementsData): string{
		if(data?.groups.length && data.groups.length > 1 && this.hasAchievementSetsSupport){
			return t("foundAchievementsSets")
				.replace("{num1}", data.groups.flatMap(g => g.achievements).length.toString())
				.replace("{num2}", data.groups.filter(g => g.achievements.length).length.toString());
		}
		else
			return t("foundAchievements").replace("{num}", (data?.groups.flatMap(g => g.achievements).length ?? 0).toString());
	}

	isEmpty(data: AchievementsData): boolean {
		return !data.groups.some(g => g.achievements.length);
	}
	
	protected override cacheData(appId: number, data: AchievementsData | null): void {
		// Achievements are never cached since they are already cached inside providers to be merged with progress
		this.notCachedData[appId] = data;
	}

	get category(): boolean
	{
		return this.config.category;
	}

	set category(category: boolean)
	{
		this.config.category = category;
		void this.saveConfig();
	}

	get appDetails(): boolean
	{
		return this.config.app_details;
	}

	set appDetails(app_details: boolean)
	{
		this.config.app_details = app_details;
		void this.saveConfig();
	}

	get overlayMenu(): boolean
	{
		return this.config.overlay_menu;
	}

	set overlayMenu(overlay_menu: boolean)
	{
		this.config.overlay_menu = overlay_menu;
		void this.saveConfig();
	}

	get dlcRibbon(): boolean
	{
		return this.config.dlc_ribbon;
	}

	set dlcRibbon(dlc_ribbon: boolean)
	{
		let current = this.dlcRibbon;
		this.config.dlc_ribbon = dlc_ribbon;
		void this.saveConfig();

		if(current != dlc_ribbon)
			void this.clearCache();
	}

	override icon = <FaClipboardCheck/>; // In honor of Emuchievements

	override settingsComponent = () => {
		const { loadingData } = useMetaDeckState();
		const [category, setCategory] = useState(this.category);
		const [appDetails, setAppdetails] = useState(this.appDetails);
		const [overlayMenu, setOverlayMenu] = useState(this.appDetails);
		const [dlcRibbon, setDlcRibbon] = useState(this.dlcRibbon);

		return (
			<>
				<DialogControlsSection>
					<Field
						label={t("achievementsSettingsCategory")}
						description={t("achievementsSettingsCategoryDesc")}>
						<Toggle
							value={category}
							disabled={loadingData.loading}
							onChange={(checked) => {
								setCategory(checked);
								this.category = checked;
							}}/>
					</Field>
					<Field
						label={t("achievementsSettingsAppDetails")}
						description={t("achievementsSettingsAppDetailsDesc")}>
						<Toggle
							value={appDetails}
							disabled={loadingData.loading}
							onChange={(checked) => {
								setAppdetails(checked);
								this.appDetails = checked;
							}}/>
					</Field>
					<Field
						label={t("achievementsSettingsOverlay")}
						description={t("achievementsSettingsOverlayDesc")}>
						<Toggle
							value={overlayMenu}
							disabled={loadingData.loading}
							onChange={(checked) => {
								setOverlayMenu(checked);
								this.overlayMenu = checked;
							}}/>
					</Field>
				</DialogControlsSection>

				{
					this.hasAchievementSetsSupport && <DialogControlsSection>
						<Field
							label={t("achievementsSettingsDlcRibbon")}
							description={t("achievementsSettingsDlcRibbonDesc")}>
							<Toggle
								value={dlcRibbon}
								disabled={loadingData.loading}
								onChange={(checked) => {
									setDlcRibbon(checked);
									this.dlcRibbon = checked;
								}}/>
						</Field>
					</DialogControlsSection>
				}
			</>
		);
	};

	public removeAchievementsSchema(appId: number){
		this.queryCache?.invalidateQueries({
			queryKey: ["achievements", appId, "schema"],
			exact: true
		});
	}
	public clearAchievementsSchema(){
		if(!this.queryCache)
			return;

		for (let appId of this.state.apps){
			this.removeAchievementsSchema(+appId);
		}
	}

	public packAppAndDlcIds(appId: number, dlcId: number): number{
		return (appId * maxDlcs + dlcId);
	}

	public unpackAppAndDlcIds(id: number): [number, number]{
		return [
			Math.floor(id / maxDlcs),
			id % maxDlcs
		];
	}

	override fetchData(appId: number): AchievementsData | undefined {
		let data = super.fetchData(appId);

		// DLC ribbon is applied in fetchDataNotCached already

		// Something is editing the cache outside of events,
		// so we cannot track it and we attempt to fix it whenever we can
		this.fixAchievementIcons();

		return data;
	}

	protected override async fetchDataNotCached(appId: number) {
		let result = await super.fetchDataNotCached(appId);
		if(!result)
			return result;

		let [_, data] = result;

		// Apply DLC ribbon, we clone data to avoid messing up cached data
		if(this.dlcRibbon && data?.dlcs?.some(d => d.image)){
			data = cloneDeep(data);
			for(let dlc of data.dlcs!){
				if(dlc.image)
					dlc.image = await cropAndOverlayDlcRibbon(dlc.image);
			}
		}

		// Something is editing the cache outside of events,
		// so we cannot track it and we attempt to fix it whenever we can
		this.fixAchievementIcons();

		return result;
	}

	override applyDetails(details: SteamAppDetails): Promise<void> {
		if(this.excludedApps.includes(details.unAppID))
			return Promise.resolve();

		const data = this.getCachedData(details.unAppID);
		if(data?.dlcs?.length){
			details.vecDLC = data.dlcs.map((d, i) => ({
				bAvailableOnStore: false,
				bEnabled: d.owned !== false,
				lDiskUsageBytes: 0,
				rtPurchaseDate: 0,
				rtStoreAssetModifyType: 0,
				strHeaderFilename: '',
				strName: d.name,
				strState: d.owned !== false ? 'installed' : 'notinstalled',
				unAppID: this.packAppAndDlcIds(details.unAppID, i)
			}));
		}

		return Promise.resolve();
	}

	// applyOverview not used apparently...
}
