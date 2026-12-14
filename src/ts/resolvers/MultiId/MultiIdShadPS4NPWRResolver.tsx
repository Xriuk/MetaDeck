import type { ID } from "../../Interfaces";
import { MultiIdShadPS4Resolver, type MultiIdShadPS4ResolverCache } from "./SerialStation/MultiIdShadPS4Resolver";
import { separator } from "./MultiIdResolver";
import type { MultiIdSerialStationResolverConfig } from "./SerialStation/MultiIdSerialStationResolver";
import type { ResolverConfigs } from "../../modules/Resolver";
import { call } from "@decky/api";

export interface MultiIdShadPS4NPWRResolverConfig extends MultiIdSerialStationResolverConfig{
	// Like /home/deck/Emulation/roms/ps4
	roms_path: string;
}

export interface MultiIdShadPS4NPWRResolverCache extends MultiIdShadPS4ResolverCache{
	npwr_ids: Record<number, string | null>; // Shares cache
}

// A game can have multiple trophy sets
export class MultiIdShadPS4NPWRResolver extends MultiIdShadPS4Resolver{
	identifier = "shadps4_npwr" as const;

	override get config(){
		return this.state.settings.config.resolvers["shadps4_npwr"];
	}
	override set config(config: ResolverConfigs["shadps4_npwr"]){
		this.state.settings.config.resolvers["shadps4_npwr"] = config;
	}

	get romsPath(): string{
		return this.config.roms_path;
	}

	set romsPath(data: string){
		this.config.roms_path = data;
		void this.saveConfig();
	}

	get NPWRIds(): Record<number, string | null>{
		return this.cache.npwr_ids;
	}

	async resolve(appId: number): Promise<ID | undefined> {
		if(!this.romsPath)
			return undefined;

		let npwrIds = this.NPWRIds[appId];
		if(npwrIds !== undefined)
			return npwrIds ?? undefined;

		// Resolve game id first, the first one is the actual title id of the installed game
		let titleId: string | null | undefined = this.titleIds[appId]?.split(separator)[0];
		if(titleId === undefined)
			titleId = await this.retrieveTitleId(appId);
		if(!titleId){
			this.NPWRIds[appId] = null;
			return undefined;
		}

		let ids = await call<[string], string[]>('shadps4_get_trophy_ids', this.romsPath + "/" + titleId) ?? [];

		npwrIds = ids.length ? ids.join(separator) : null;
		this.NPWRIds[appId] = npwrIds;

		return npwrIds ?? undefined;
	}
}