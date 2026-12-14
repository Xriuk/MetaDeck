import {getLaunchCommand, isVita3KGame, vita3KTitleIdRegex } from "../../../shortcuts";
import {getAppDetails} from "../../../util";
import type { ResolverCaches } from "../../../modules/Resolver";
import { MultiIdSerialStationResolver, type MultiIdSerialStationResolverCache, type MultiIdSerialStationResolverConfig } from "./MultiIdSerialStationResolver";
import { SiPlaystationvita } from "react-icons/si";

export interface MultiIdVita3KResolverConfig extends MultiIdSerialStationResolverConfig{
	
}

export interface MultiIdVita3KResolverCache extends MultiIdSerialStationResolverCache{
	
}

export class MultiIdVita3KResolver extends MultiIdSerialStationResolver<"vita3k" | "vita3k_npwr">{
	identifier: "vita3k" | "vita3k_npwr" = "vita3k" as const;

	// Shares cache
	override get cache(){
		return this.state.settings.cache.resolvers["vita3k_npwr"];
	}
	override set cache(cache: ResolverCaches["vita3k_npwr"]){
		this.state.settings.cache.resolvers["vita3k_npwr"] = cache;
	}

	async test(appId: number): Promise<boolean>{
		const details = await getAppDetails(appId);
		if (!details)
			return false;
		
		return isVita3KGame(getLaunchCommand(details));
	}

	protected async retrieveTitleId(appId: number): Promise<string | undefined> {
		const details = await getAppDetails(appId);
		if (!details)
			return undefined;

		const launchCommand = getLaunchCommand(details);
		const titleId = vita3KTitleIdRegex.exec(launchCommand)?.[1];
		if(!titleId)
			return undefined;
		else
			return titleId;
	}

	override icon = <SiPlaystationvita/>;
}