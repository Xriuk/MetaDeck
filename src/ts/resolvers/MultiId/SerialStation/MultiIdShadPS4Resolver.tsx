import {getLaunchCommand, isShadPS4Game, romRegex } from "../../../shortcuts";
import {getAppDetails} from "../../../util";
import { call } from "@decky/api";
import { MultiIdSerialStationResolver, type MultiIdSerialStationResolverCache, type MultiIdSerialStationResolverConfig } from "./MultiIdSerialStationResolver";
import { SiPlaystation4 } from "react-icons/si";
import type { ResolverCaches } from "../../../modules/Resolver";

export const shadPs4RomPathRegex = '(\\/home\\/deck\\/.+)\\/eboot\\.bin';

export interface MultiIdShadPS4ResolverConfig extends MultiIdSerialStationResolverConfig{
	
}

export interface MultiIdShadPS4ResolverCache extends MultiIdSerialStationResolverCache{
	
}

export class MultiIdShadPS4Resolver extends MultiIdSerialStationResolver<"shadps4" | "shadps4_npwr">{
	identifier: "shadps4" | "shadps4_npwr" = "shadps4" as const;

	// Shares cache
	override get cache(){
		return this.state.settings.cache.resolvers["shadps4_npwr"];
	}
	override set cache(cache: ResolverCaches["shadps4_npwr"]){
		this.state.settings.cache.resolvers["shadps4_npwr"] = cache;
	}

	async test(appId: number): Promise<boolean>{
		const details = await getAppDetails(appId);
		if (!details)
			return false;
		
		return isShadPS4Game(getLaunchCommand(details));
	}

	protected async retrieveTitleId(appId: number): Promise<string | undefined> {
		const details = await getAppDetails(appId);
		if (!details)
			return undefined;

		const launchCommand = getLaunchCommand(details);
		const shortcut = launchCommand.match(romRegex)?.[0];
		if(!shortcut)
			return undefined;

		return await call<[string], string | null>("shadps4_get_titleid", shortcut) ?? undefined;
	}

	override icon = <SiPlaystation4/>;
}