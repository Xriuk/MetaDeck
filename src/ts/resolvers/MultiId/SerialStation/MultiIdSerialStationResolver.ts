import {ID} from "../../../Interfaces";
import { fetchNoCorsLegacyTimeout } from "../../../util";
import type { ResolverCache, ResolverConfig } from "../../../modules/Resolver";
import { MultiIdResolver, separator } from "../MultiIdResolver";

export interface MultiIdSerialStationResolverConfig extends ResolverConfig{
	
}

export interface MultiIdSerialStationResolverCache extends ResolverCache{
	title_ids: Record<number, string | null>;
}

// Retrieves multiple title id for a single PlayStation game
// shadps4_npwr is needed but not used
export abstract class MultiIdSerialStationResolver<Identifier extends 
	"pcsx2" |
	"rpcs3" |
	"shadps4" | "shadps4_npwr" |
	"vita3k" | "vita3k_npwr">
		extends MultiIdResolver<Identifier>{

	get titleIds(): Record<number, string | null>{
		return this.cache.title_ids;
	}

	protected abstract retrieveTitleId(appId: number): Promise<string | undefined>;

	async resolve(appId: number): Promise<ID | undefined>{
		let titleId: string | null | undefined = this.titleIds[appId];
		if(titleId !== undefined)
			return titleId ?? undefined;

		titleId = await this.retrieveTitleId(appId);
		if(!titleId){
			this.titleIds[appId] = null;
			return undefined;
		}

		// Retrieve the game id on SerialStation, if we fail we return the single id
		let response = await fetchNoCorsLegacyTimeout("https://api.serialstation.com/v1/title-ids/" + titleId);
		if(!response.ok){
			this.titleIds[appId] = titleId;
			return titleId;
		}
		let titleIdInfo: {
			games?: {
				id?: string;
			}[];
		} = await response.json();
		if(!titleIdInfo?.games?.length){
			this.titleIds[appId] = titleId;
			return titleId;
		}

		// Retrieve all the title ids for all the games
		let titleIds = new Set<string>();
		titleIds.add(titleId);
		for(let game of titleIdInfo.games){
			if(!game.id)
				continue;

			response = await fetchNoCorsLegacyTimeout("https://api.serialstation.com/v1/games/" + game.id);
			if(!response.ok)
				continue;
			let gameIdInfo: {
				title_ids?: string[];
			} = await response.json();
			if(!gameIdInfo.title_ids?.length)
				continue;

			for(let gameTitleId of gameIdInfo.title_ids){
				titleIds.add(gameTitleId);
			}
		}

		this.titleIds[appId] = Array.from(titleIds).join(separator);

		return this.titleIds[appId];
	}
}