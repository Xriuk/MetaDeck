import {Module} from "../modules/Module";
import {AsyncMountable} from "../System";
import {MetaDeckState} from "../MetaDeckState";
import {ID} from "../Interfaces";
import type { ReactNode } from "react";
import type { MultiIdRPCS3ResolverConfig, MultiIdRPCS3ResolverCache } from "../resolvers/MultiId/SerialStation/MultiIdRPCS3Resolver";
import type { RetroAchievementsResolverConfig, RetroAchievementsResolverCache } from "../resolvers/RetroAchievementsResolver";
import type { MultiIdRPCS3NPWRResolverConfig, MultiIdRPCS3NPWRResolverCache } from "../resolvers/MultiId/MultiIdRPCS3NPWRResolver";
import type { RyujinxSerialResolverConfig, RyujinxSerialResolverCache } from "../resolvers/RyujinxSerialResolver";
import type { RyujinxTitleIdResolverConfig, RyujinxTitleIdResolverCache } from "../resolvers/RyujinxTitleIdResolver";
import type { XeniaResolverConfig, XeniaResolverCache } from "../resolvers/XeniaResolver";
import type { MultiIdCemuResolverConfig, MultiIdCemuResolverCache } from "../resolvers/MultiId/MultiIdCemuResolver";
import type { MultiIdDolphinResolverConfig, MultiIdDolphinResolverCache } from "../resolvers/MultiId/MultiIdDolphinResolver";
import type { MultiIdPCSX2ResolverConfig, MultiIdPCSX2ResolverCache } from "../resolvers/MultiId/SerialStation/MultiIdPCSX2Resolver";
import type { GOGMetadataProviderNSLResolverCache, GOGMetadataProviderNSLResolverConfig } from "../resolvers/GOG/GOGMetadataProviderNSLResolver";
import type { GOGMetadataProviderJunkStoreResolverCache, GOGMetadataProviderJunkStoreResolverConfig } from "../resolvers/GOG/GOGMetadataProviderJunkStoreResolver";
import type { GOGMetadataProviderHeroicResolverConfig, GOGMetadataProviderHeroicResolverCache } from "../resolvers/GOG/GOGMetadataProviderHeroicResolver";
import type { Provider } from "../modules/Provider";
import { merge } from "lodash-es";
import { Settings } from "../settings";
import type { XeniaMarketplaceResolverCache, XeniaMarketplaceResolverConfig } from "../resolvers/XeniaMarketplaceResolver";
import type { MultiIdShadPS4ResolverCache, MultiIdShadPS4ResolverConfig } from "../resolvers/MultiId/SerialStation/MultiIdShadPS4Resolver";
import type { MultiIdShadPS4NPWRResolverCache, MultiIdShadPS4NPWRResolverConfig } from "../resolvers/MultiId/MultiIdShadPS4NPWRResolver";
import type { MultiIdVita3KResolverCache, MultiIdVita3KResolverConfig } from "../resolvers/MultiId/SerialStation/MultiIdVita3KResolver";
import type { MultiIdVita3KNPWRResolverCache, MultiIdVita3KNPWRResolverConfig } from "../resolvers/MultiId/MultiIdVita3KNPWRResolver";
import type { FlatpakResolverCache, FlatpakResolverConfig } from "../resolvers/FlatpakResolver";
import type { EAOfferIdNSLResolverCache, EAOfferIdNSLResolverConfig } from "./EAOfferIdNSLResolver";
import type { EAGameSlugNSLResolverCache, EAGameSlugNSLResolverConfig } from "./EAGameSlugNSLResolver";

export interface ResolverConfig{
	
}

export interface ResolverCache{

}

export interface ResolverConfigs{
	ra: RetroAchievementsResolverConfig;

	pcsx2: MultiIdPCSX2ResolverConfig;
	rpcs3: MultiIdRPCS3ResolverConfig;
	rpcs3_npwr: MultiIdRPCS3NPWRResolverConfig;
	shadps4: MultiIdShadPS4ResolverConfig;
	shadps4_npwr: MultiIdShadPS4NPWRResolverConfig;
	vita3k: MultiIdVita3KResolverConfig;
	vita3k_npwr: MultiIdVita3KNPWRResolverConfig;

	xenia: XeniaResolverConfig;
	xenia_marketplace: XeniaMarketplaceResolverConfig;

	dolphin: MultiIdDolphinResolverConfig;
	cemu: MultiIdCemuResolverConfig;
	ryujinx_titleid: RyujinxTitleIdResolverConfig;
	ryujinx_serial: RyujinxSerialResolverConfig;

	gog_nsl: GOGMetadataProviderNSLResolverConfig;
	gog_junk: GOGMetadataProviderJunkStoreResolverConfig;
	gog_heroic: GOGMetadataProviderHeroicResolverConfig;
	
	ea_offerid_nsl: EAOfferIdNSLResolverConfig;
	ea_gameslug_nsl: EAGameSlugNSLResolverConfig;

	flatpak: FlatpakResolverConfig;
}

export interface ResolverCaches{
	ra: RetroAchievementsResolverCache;

	pcsx2: MultiIdPCSX2ResolverCache;
	rpcs3: MultiIdRPCS3ResolverCache;
	rpcs3_npwr: MultiIdRPCS3NPWRResolverCache;
	shadps4: MultiIdShadPS4ResolverCache;
	shadps4_npwr: MultiIdShadPS4NPWRResolverCache; // Shares cache
	vita3k: MultiIdVita3KResolverCache;
	vita3k_npwr: MultiIdVita3KNPWRResolverCache;  // Shares cache

	xenia: XeniaResolverCache; // Shares cache
	xenia_marketplace: XeniaMarketplaceResolverCache;

	dolphin: MultiIdDolphinResolverCache;
	cemu: MultiIdCemuResolverCache;
	ryujinx_titleid: RyujinxTitleIdResolverCache;
	ryujinx_serial: RyujinxSerialResolverCache; // Shares cache

	gog_nsl: GOGMetadataProviderNSLResolverCache;
	gog_junk: GOGMetadataProviderJunkStoreResolverCache;
	gog_heroic: GOGMetadataProviderHeroicResolverCache;

	ea_offerid_nsl: EAOfferIdNSLResolverCache;
	ea_gameslug_nsl: EAGameSlugNSLResolverCache;

	flatpak: FlatpakResolverCache;
}

export type ResolverIdentifier = keyof ResolverConfigs & keyof ResolverCaches;

export abstract class Resolver<Identifier extends ResolverIdentifier> implements AsyncMountable{
	private readonly _state: MetaDeckState;
	get state(): MetaDeckState{
		return this._state;
	}

	abstract identifier: Identifier;

	get config(){
		return this.state.settings.config.resolvers[this.identifier];
	}

	get cache(){
		return this.state.settings.cache.resolvers[this.identifier];
	}
	set cache(cache: ResolverCaches[Identifier]){
		this.state.settings.cache.resolvers[this.identifier] = cache;
	}

	constructor(state: MetaDeckState){
		state.mounts.addMount(this);
		this._state = state;
	}

	mount(): Promise<void>{
		return Promise.resolve();
	}

	dismount(): Promise<void>
	{
		return Promise.resolve();
	}

	isEnabled(provider: Provider<any, any>): boolean{
		return provider.config.resolvers[this.identifier].enabled;
	}
	setEnabled(provider: Provider<any, any>, enabled: boolean){
		provider.config.resolvers[this.identifier].enabled = enabled;
	}

	async clearCache(): Promise<void>{
		this.cache = merge({}, Settings.defaultCache.resolvers[this.identifier as keyof ResolverCaches]) as any;

		await this.saveCache();
	}

	saveConfig(): Promise<void>{
		return this.state.settings.writeConfig();
	}

	saveCache(): Promise<void>{
		return this.state.settings.writeCache();
	}

	abstract test(appId: number): Promise<boolean>;

	abstract resolve(appId: number): Promise<ID | undefined>;

	icon?: ReactNode;
}

export abstract class ModuleResolver<
	Identifier extends ResolverIdentifier,
	Mod extends Module<any, any, any>>
		extends Resolver<Identifier>{

	constructor(public readonly moduleIdentifier: Mod['identifier'], state: MetaDeckState){
		super(state);
	}

	apply(_appId: number, _data: Mod['data'][number]): Promise<void> {
		return Promise.resolve();
	}
}