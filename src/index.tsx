import {configure} from "mobx";
import { definePlugin, Plugin, type DeckyRequestInit } from "@decky/api";
import { name } from "@decky/manifest"
import {FaDatabase} from "react-icons/fa";
import Logger from "./logger";
import {MetaDeckComponent} from "./MetaDeckComponent";
import {AppDetailsStore, AppStore, type CollectionStore, type UrlStore} from "./SteamTypes";
import {Mounts} from "./System";
import {MetaDeckState, MetaDeckStateContext, MetaDeckStateContextProvider} from "./MetaDeckState";
import {EventBus} from "./events";
import {staticClasses} from "@decky/ui";
import {SettingsComponent} from "./modules/SettingsComponent";
import {ProviderSettingsComponent} from "./modules/ProviderSettingsComponent";
import type {  CachedAppDetails } from "@decky/ui/dist/globals/steam-client/App";

configure({isolateGlobalState: true});

declare global
{
	// @ts-ignore
	let SteamClient: SteamClient;

	let appStore: AppStore;

	// @ts-ignore
	let appDetailsStore: AppDetailsStore;

	let collectionStore: CollectionStore;

	let urlStore: UrlStore;

	/*
	Versions scraped
	const S = "associations"
	, b = 2
	, O = "descriptions"
	, m = 1
	, T = "achievements"
	, L = 2
	, Q = "customimage"
	, E = 1;
	*/
	let appDetailsCache: {
		GetCachedDataForApp<TCacheKey extends keyof CachedAppDetails>(app_id: number, field: TCacheKey, version: number): Promise<CachedAppDetails[TCacheKey]['data'] | undefined>;
		SetCachedDataForApp<TCacheKey extends keyof CachedAppDetails>(app_id: number, field: TCacheKey, version: number, data: CachedAppDetails[TCacheKey]['data'] | undefined): void;
	}

	interface PluginLoader{
		plugins: Plugin[];
	}

	interface Window
	{
		DeckyPluginLoader: PluginLoader;

		MetaDeck__SECRET: {
			set bypassCounter(count: number)
		};
		MetaDeck: MetaDeckStateContext | undefined;
	}

	let DeckyPluginLoader: {
		legacyFetchNoCors(url: string, request?: DeckyRequestInit | any): Promise<{
			success: boolean;
			result: { status: number; headers: { [key: string]: string }; body: string } | string | undefined
		}>;
	};
	let DeckyBackend: {
		call<Args extends any[] = [], Return = void>(route: string, ...args: Args): Promise<Return>;
	};
}

// const AppDetailsSections = findModuleChild((m) =>
// {
// 	if (typeof m!=='object') return;
// 	for (const prop in m)
// 	{
// 		if (
// 				m[prop]?.toString &&
// 				m[prop].toString().includes("bShowGameInfo")
// 		) return m[prop];
// 	}
// 	return;
// });

// const AppInfoContainer = findModuleChild((m) =>
// {
// 	if (typeof m!=='object') return;
// 	for (const prop in m)
// 	{
// 		if (
// 				m[prop]?.toString &&
// 				m[prop].toString().includes("m_contentRef")
// 		) return m[prop];
// 	}
// 	return;
// });


// noinspection JSUnusedGlobalSymbols
export default definePlugin(() => {
	const logger = new Logger("Index");
	const eventBus = new EventBus();
	const mounts = new Mounts(eventBus, logger);
	const state = new MetaDeckState(eventBus, mounts);
	window.MetaDeck__SECRET = {
		set bypassCounter(count: number){
			state.modules.metadata.bypassBypass = count
		}
	};

	mounts.addPageMount("/metadeck/settings", () =>
		<MetaDeckStateContextProvider metaDeckState={state}>
			<SettingsComponent/>
		</MetaDeckStateContextProvider>
	);

	mounts.addPageMount("/metadeck/:module", () =>
		<MetaDeckStateContextProvider metaDeckState={state}>
			<ProviderSettingsComponent/>
		</MetaDeckStateContextProvider>
	);
	
	state.loadingData.total = 0;
	const unregister = mounts.register(state.settings);

	return {
		name,
		titleView: <div className={staticClasses.Title}>{name}</div>,
		content:
			<MetaDeckStateContextProvider metaDeckState={state}>
				<MetaDeckComponent/>
			</MetaDeckStateContextProvider>,
		icon: <FaDatabase/>,
		onDismount(){
			unregister();
		}
	};
});
