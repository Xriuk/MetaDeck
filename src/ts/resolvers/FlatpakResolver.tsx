import { SiFlatpak } from "react-icons/si";
import { type ResolverConfig, type ResolverCache, Resolver } from "../modules/Resolver";
import { flatpakAppIdRegex, getLaunchCommand, isFlatpakApp } from "../shortcuts";
import { getAppDetails } from "../util";
import type { ID } from "../Interfaces";

export interface FlatpakResolverConfig extends ResolverConfig{
	
}

export interface FlatpakResolverCache extends ResolverCache{
	
}

export class FlatpakResolver extends Resolver<"flatpak">{
	identifier = "flatpak" as const;

	async test(appId: number): Promise<boolean>{
		const details = await getAppDetails(appId);
		if (!details)
			return false;
		
		// DEV: need to distinguish somehow an app (eg: Firefox) from its commands (eg: a bookmarked website), they both have the app id inside...
		return isFlatpakApp(getLaunchCommand(details));
	}

	async resolve(appId: number): Promise<ID | undefined> {
		const details = await getAppDetails(appId);
		if (!details)
			return undefined;
		const launchCommand = getLaunchCommand(details);

		const flatpakAppId = launchCommand.match(flatpakAppIdRegex)?.[1];
		if(!flatpakAppId)
			return undefined;
		else
			return flatpakAppId;
	}

	override icon = <SiFlatpak/>;
}