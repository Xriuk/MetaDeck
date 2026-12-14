import type { ID } from "../../Interfaces";
import { MultiIdVita3KResolver, type MultiIdVita3KResolverCache } from "./SerialStation/MultiIdVita3KResolver";
import { separator } from "./MultiIdResolver";
import type { MultiIdSerialStationResolverConfig } from "./SerialStation/MultiIdSerialStationResolver";
import type { ResolverConfigs } from "../../modules/Resolver";
import { call } from "@decky/api";

export interface MultiIdVita3KNPWRResolverConfig extends MultiIdSerialStationResolverConfig{
	// Like /home/deck/Emulation/storage/Vita3K/ux0
	ux0_path: string;
}

export interface MultiIdVita3KNPWRResolverCache extends MultiIdVita3KResolverCache{
	npwr_ids: Record<number, string | null>; // Shares cache
}

// A game can have multiple trophy sets
export class MultiIdVita3KNPWRResolver extends MultiIdVita3KResolver{
	identifier = "vita3k_npwr" as const;

	override get config(){
		return this.state.settings.config.resolvers["vita3k_npwr"];
	}
	override set config(config: ResolverConfigs["vita3k_npwr"]){
		this.state.settings.config.resolvers["vita3k_npwr"] = config;
	}

	get ux0Path(): string{
		return this.config.ux0_path;
	}

	set ux0Path(data: string){
		this.config.ux0_path = data;
		void this.saveConfig();
	}

	get NPWRIds(): Record<number, string | null>{
		return this.cache.npwr_ids;
	}

	async resolve(appId: number): Promise<ID | undefined> {
		if(!this.ux0Path)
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

		let ids = await call<[string], string[]>('vita3k_get_trophy_dir_paths', this.ux0Path + "/app/" + titleId) ?? [];

		npwrIds = ids.length ? ids.join(separator) : null;
		this.NPWRIds[appId] = npwrIds;

		return npwrIds ?? undefined;
	}
}