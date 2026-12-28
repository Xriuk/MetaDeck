import {createContext, FC, PropsWithChildren, useContext, useEffect, useState} from "react";
import {Settings} from "./settings";
import {t} from "./useTranslations";
import {MetadataModule} from "./modules/metadata/MetadataModule";
import {AsyncMountable, Mounts, systemClock} from "./System";
import {Module, type ModuleIdentifier} from "./modules/Module";
import {getAllNonSteamAppOverviews, toasterToast} from "./util";
import {CompatdataModule} from "./modules/compatdata/CompatdataModule";
import {EventBus} from "./events";
import {SteamAppOverview} from "./SteamTypes";
import { AchievementsModule } from "./modules/achievements/AchievementsModule";
import type { Resolver, ResolverIdentifier } from "./resolvers/Resolver";
import { GOGMetadataProviderHeroicResolver } from "./resolvers/GOG/GOGMetadataProviderHeroicResolver";
import { GOGMetadataProviderJunkStoreResolver } from "./resolvers/GOG/GOGMetadataProviderJunkStoreResolver";
import { GOGMetadataProviderNSLResolver } from "./resolvers/GOG/GOGMetadataProviderNSLResolver";
import { MultiIdCemuResolver } from "./resolvers/MultiId/MultiIdCemuResolver";
import { MultiIdDolphinResolver } from "./resolvers/MultiId/MultiIdDolphinResolver";
import { MultiIdPCSX2Resolver } from "./resolvers/MultiId/SerialStation/MultiIdPCSX2Resolver";
import { MultiIdRPCS3Resolver } from "./resolvers/MultiId/SerialStation/MultiIdRPCS3Resolver";
import { RetroAchievementsResolver } from "./resolvers/RetroAchievementsResolver";
import { MultiIdRPCS3NPWRResolver } from "./resolvers/MultiId/MultiIdRPCS3NPWRResolver";
import { RyujinxSerialResolver } from "./resolvers/RyujinxSerialResolver";
import { RyujinxTitleIdResolver } from "./resolvers/RyujinxTitleIdResolver";
import { XeniaResolver } from "./resolvers/XeniaResolver";
import { XeniaMarketplaceResolver } from "./resolvers/XeniaMarketplaceResolver";
import { MultiIdShadPS4Resolver } from "./resolvers/MultiId/SerialStation/MultiIdShadPS4Resolver";
import { MultiIdShadPS4NPWRResolver } from "./resolvers/MultiId/MultiIdShadPS4NPWRResolver";
import { MultiIdVita3KResolver } from "./resolvers/MultiId/SerialStation/MultiIdVita3KResolver";
import { MultiIdVita3KNPWRResolver } from "./resolvers/MultiId/MultiIdVita3KNPWRResolver";
import { FlatpakResolver } from "./resolvers/FlatpakResolver";
import { findModuleExport } from "@decky/ui";
import { EAOfferIdNSLResolver } from "./resolvers/EAOfferIdNSLResolver";
import { EAGameSlugNSLResolver } from "./resolvers/EAGameSlugNSLResolver";

interface GlobalLoadingData
{
	get currentModule(): ModuleLoadingData | undefined

	get module(): keyof Modules | ""

	set module(value: keyof Modules | "")

	get percentage(): number

	get total(): number

	set total(value: number)

	get processed(): number

	set processed(value: number)

	get loading(): boolean

	set loading(value: boolean)

	get modules(): Record<keyof Modules | "", ModuleLoadingData>
}

interface ModuleLoadingData
{
	get module(): Modules[keyof Modules]

	get game(): string

	set game(value: string)

	get description(): string

	set description(value: string)

	get percentage(): number

	get total(): number

	set total(value: number)

	get processed(): number

	set processed(value: number)

	get error(): Error | undefined

	set error(value: Error | undefined)
}

export interface Modules extends Record<ModuleIdentifier, Module<any, any>>{
	readonly metadata: MetadataModule;
	readonly compatdata: CompatdataModule;
	readonly achievements: AchievementsModule;
}

export interface Resolvers extends Record<ResolverIdentifier, Resolver<any>>{
	readonly ra: RetroAchievementsResolver;

	readonly pcsx2: MultiIdPCSX2Resolver;
	readonly rpcs3: MultiIdRPCS3Resolver;
	readonly rpcs3_npwr: MultiIdRPCS3NPWRResolver;
	readonly shadps4: MultiIdShadPS4Resolver;
	readonly shadps4_npwr: MultiIdShadPS4NPWRResolver;
	readonly vita3k: MultiIdVita3KResolver;
	readonly vita3k_npwr: MultiIdVita3KNPWRResolver;

	readonly xenia: XeniaResolver;

	readonly dolphin: MultiIdDolphinResolver;
	readonly cemu: MultiIdCemuResolver;
	readonly ryujinx_titleid: RyujinxTitleIdResolver;  // Settings/cache use ryujinx_serial
	readonly ryujinx_serial: RyujinxSerialResolver;

	readonly gog_nsl: GOGMetadataProviderNSLResolver;
	readonly gog_junk: GOGMetadataProviderJunkStoreResolver;
	readonly gog_heroic: GOGMetadataProviderHeroicResolver;

	readonly ea_offerid_nsl: EAOfferIdNSLResolver;
	readonly ea_gameslug_nsl: EAGameSlugNSLResolver;

	readonly flatpak: FlatpakResolver;
}

export interface MetaDeckStateContext
{
	readonly loadingData: GlobalLoadingData,
	readonly modules: Modules,
	readonly resolvers: Resolvers,
	readonly overviews: SteamAppOverview[],
	readonly rootOverviews: SteamAppOverview[],
	readonly settings: Settings,
	readonly mounts: Mounts,
	readonly eventBus: EventBus,

	excludedApps: number[],
	setExcludedApps(apps: number[]): void,
	onExcludedChange(oldExcluded: number[], newExcluded: number[]): Promise<void>,

	clear(): Promise<void>,
	refresh(): Promise<void>,
}

class GlobalLoadingDataImpl implements GlobalLoadingData
{
	private readonly state: MetaDeckState;

	constructor(outer: MetaDeckState)
	{
		this.state = outer;

	}

	get currentModule(): ModuleLoadingData
	{
		return this.modules[this.module]
	}

	private _module: keyof Modules | "" = ""
	
	get module(): keyof Modules | ""
	{
		return this._module;
	}

	set module(value: keyof Modules | "")
	{
		this._module = value;
		this.state.notifyUpdate();
	}

	get percentage(): number
	{
		return this.total ? (this.processed / this.total) * 100 : 0;
	}

	private _total: number = 0;

	get total(): number
	{
		return this._total;
	}

	set total(value: number)
	{
		this._total = value;
		this.state.notifyUpdate();
	}

	private _processed: number = 0;

	get processed(): number
	{
		return this._processed;
	}

	set processed(value: number)
	{
		this._processed = value;
		this.state.notifyUpdate();
	}

	private _loading = false;

	get loading(): boolean
	{
		return this._loading;
	}

	set loading(value: boolean)
	{
		this._loading = value;
		this.state.notifyUpdate();
	}

	private readonly _modules: Record<keyof Modules | "", ModuleLoadingData> = {} as any;

	get modules(): Record<keyof Modules | "", ModuleLoadingData>
	{
		return this._modules;
	}

}

class ModuleLoadingDataImpl implements ModuleLoadingData
{
	private readonly state: MetaDeckState;

	constructor(outer: MetaDeckState, identifier: keyof Modules)
	{
		this.state = outer;
		this._module = this.state.modules[identifier];
	}

	private readonly _module: Modules[keyof Modules]

	get module(): Modules[keyof Modules]
	{
		return this._module;
	}

	private _game = t("loading");
	
	get game(): string
	{
		return this._game;
	}

	set game(value: string)
	{
		this._game = value;
		this.state.notifyUpdate();
	}

	private _description = "";
	
	get description(): string
	{
		return this._description;
	}

	set description(value: string)
	{
		this._description = value;
		this.state.notifyUpdate();
	}

	get percentage(): number
	{
		return this.total ? (this.processed / this.total) * 100 : 0;
	}

	private _total = 0;
	
	get total(): number
	{
		return this._total;
	}

	set total(value: number)
	{
		this._total = value;
		this.state.notifyUpdate();
	}

	private _processed = 0;
	
	get processed(): number
	{
		return this._processed;
	}

	set processed(value: number)
	{
		this._processed = value;
		this.state.notifyUpdate();
	}

	private _error: Error | undefined;
	
	get error(): Error | undefined
	{
		return this._error;
	}

	set error(value: Error | undefined)
	{
		this._error = value;
		this.state.notifyUpdate();
	}
}

export type CacheEvent = {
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

export class MetaDeckState implements AsyncMountable{
	private readonly _loadingData: GlobalLoadingData = new GlobalLoadingDataImpl(this)

	private readonly _settings: Settings;
	private readonly _mounts: Mounts;
	private readonly _modules: Modules;
	private readonly _resolvers: Resolvers;
	private readonly _eventBus: EventBus

	constructor(eventBus: EventBus, mounts: Mounts){
		const self = this;
		this._settings = new Settings(this);
		this._eventBus = eventBus;
		this._mounts = mounts;
		const module = this;
		
		module.queryCache = findModuleExport(mProp => (
			typeof mProp === 'object' &&
			typeof mProp.getQueryCache === 'function'
		));
		console.log("Cache", module.queryCache);

		this.mounts.addMount({
			mount(){
				window.MetaDeck = self.state;
				return module.settings.readSettings();
			},
			dismount(){
				delete window.MetaDeck;
				return Promise.resolve();
			}
		});
		this._modules = {
			metadata: new MetadataModule(this),
			compatdata: new CompatdataModule(this),
			achievements: new AchievementsModule(this)
		};
		this._resolvers = {
			ra: new RetroAchievementsResolver(this),

			pcsx2: new MultiIdPCSX2Resolver(this),
			rpcs3: new MultiIdRPCS3Resolver(this),
			rpcs3_npwr: new MultiIdRPCS3NPWRResolver(this),
			shadps4: new MultiIdShadPS4Resolver(this),
			shadps4_npwr: new MultiIdShadPS4NPWRResolver(this),
			vita3k: new MultiIdVita3KResolver(this),
			vita3k_npwr: new MultiIdVita3KNPWRResolver(this),

			xenia: new XeniaResolver(this),
			xenia_marketplace: new XeniaMarketplaceResolver(this),

			dolphin: new MultiIdDolphinResolver(this),
			cemu: new MultiIdCemuResolver(this),
			ryujinx_titleid: new RyujinxTitleIdResolver(this),
			ryujinx_serial: new RyujinxSerialResolver(this),

			gog_nsl: new GOGMetadataProviderNSLResolver("metadata", this),
			gog_junk: new GOGMetadataProviderJunkStoreResolver("metadata", this),
			gog_heroic: new GOGMetadataProviderHeroicResolver("metadata", this),

			ea_offerid_nsl: new EAOfferIdNSLResolver(this),
			ea_gameslug_nsl: new EAGameSlugNSLResolver(this),

			flatpak: new FlatpakResolver(this)
		};
		this.mounts.addMount(this);
		for (let key of Object.keys(this.modules)){
			this.loadingData.modules[key as keyof Modules] = new ModuleLoadingDataImpl(this, this.modules[key as keyof Modules].identifier);
		}
	}


	public queryCache!: {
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

	get state(): MetaDeckStateContext
	{
		return {
			loadingData: this.loadingData,
			modules: this.modules,
			resolvers: this.resolvers,
			overviews: this.overviews,
			rootOverviews: this.rootOverviews,
			settings: this.settings,
			mounts: this.mounts,
			eventBus: this.eventBus,

			excludedApps: this.excludedApps,
			setExcludedApps: (apps: number[]) => this.excludedApps = apps,
			onExcludedChange: (oldExcluded: number[], newExcluded: number[]) => this.onExcludedChange(oldExcluded, newExcluded),
			
			clear: () => this.clear(),
			refresh: () => this.refresh()
		};
	}

	get modules(): Modules
	{
		return this._modules;
	}

	get resolvers(): Resolvers
	{
		return this._resolvers;
	}

	get loadingData(): GlobalLoadingData
	{
		return this._loadingData;
	}

	get excludedApps(): number[]
	{
		return this.settings.config.excluded_apps;
	}

	set excludedApps(apps: number[])
	{
		this.settings.config.excluded_apps = apps;
		void this.settings.writeConfig();
	}

	get overviews(): SteamAppOverview[]
	{
		return this.rootOverviews
			.filter(a => !this.excludedApps.includes(a.appid));
	}

	get rootOverviews(): SteamAppOverview[]
	{
		return getAllNonSteamAppOverviews()
			.sort((a, b) => (a.sort_as.localeCompare(b.sort_as)));
	}

	get apps(): number[]
	{
		return this.overviews.map(overview => overview.appid);
	}

	get settings(): Settings
	{
		return this._settings;
	}

	get mounts(): Mounts
	{
		return this._mounts;
	}

	get eventBus(): EventBus
	{
		return this._eventBus;
	}

	mount(): Promise<void>{
		return this.refresh();
	}

	dismount(): Promise<void>{
		return this.settings.writeSettings();
	}

	async refresh(): Promise<void>
	{
		toasterToast(t("refreshingData"));
		
		this.loadingData.loading = true;
		this.loadingData.total = (Object.values(this.modules) as Module<any, any, any>[]).filter(mod => mod.isValid).length;
		this.loadingData.processed = 0;
		this.notifyUpdate();
		await this.settings.runInDisabledSaveState(async () => {
			for (let module of (Object.values(this.modules) as Module<any, any, any>[]).filter((mod) => mod.isValid)){
				this.loadingData.module = module.identifier;
				if(this.loadingData.currentModule){
					this.loadingData.currentModule.total = module.apps.length;
					this.loadingData.currentModule.processed = 0;
				}
				await module.refresh();
				if(this.loadingData.currentModule){
					this.loadingData.currentModule.game = t("initializing");
					this.loadingData.currentModule.description = "";
					this.loadingData.currentModule.total = 0;
					this.loadingData.currentModule.processed = 0;
				}
				this.loadingData.processed++;
				this.notifyUpdate();
			}
		});
		this.loadingData.loading = false;
		this.loadingData.total = 0;
		this.loadingData.processed = 0;
		this.notifyUpdate();
		await this.settings.writeSettings();
	}

	async clear(): Promise<void>
	{
		this.loadingData.loading = true;
		this.loadingData.total = 0;
		this.loadingData.processed = 0;
		this.notifyUpdate();
		await this.settings.runInDisabledSaveState(async () => {
			for (let module of (Object.values(this.modules) as Module<any, any>[])){
				await module.clearCache();
			}
			for (let resolver of (Object.values(this.resolvers) as Resolver<any>[])){
				await resolver.clearCache();
			}
		});
		await this.state.settings.writeSettings();

		toasterToast(t("cacheCleared"));
		
		this.loadingData.loading = false;
		this.notifyUpdate();
	}

	async onExcludedChange(oldExcluded: number[], newExcluded: number[]){
		await this.settings.runInDisabledSaveState(async () => {
			for(let module of Object.values(this.state.modules)){
				await module.onExcludedChange(oldExcluded, newExcluded);
			}
		});

		await this.settings.writeSettings();
	}

	notifyUpdate(): void
	{
		void this.eventBus.emit("Update", { createdAt: systemClock.getTimeMs() });
	}
}

export const MetaDeckStateContext = createContext<MetaDeckStateContext>(null as any);

export const useMetaDeckState = () => useContext(MetaDeckStateContext);

interface Props extends PropsWithChildren
{
	metaDeckState: MetaDeckState;
}

export const MetaDeckStateContextProvider: FC<Props> = ({children, metaDeckState}) => {
	const [publicMetaDeckState, setPublicMetaDeckState] = useState<MetaDeckStateContext>({...metaDeckState.state});

	useEffect(() => {
		function onUpdate()
		{
			setPublicMetaDeckState({...metaDeckState.state});
		}

		const unsubscribe = metaDeckState.eventBus.on("Update", onUpdate);

		return () => unsubscribe();
	}, []);


	return (
		   <MetaDeckStateContext.Provider
				value={{...publicMetaDeckState}}
		   >
			   {children}
		   </MetaDeckStateContext.Provider>
	);
};