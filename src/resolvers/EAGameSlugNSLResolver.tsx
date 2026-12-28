import { SiEa } from "react-icons/si";
import type { ID, IDDictionary } from "../Interfaces";
import { Resolver, type ResolverCache, type ResolverConfig } from "./Resolver";

export interface EAGameSlugNSLResolverConfig extends ResolverConfig{
	overrides: IDDictionary;
}

export interface EAGameSlugNSLResolverCache extends ResolverCache{
	
}

// Retrieves game slug
export class EAGameSlugNSLResolver extends Resolver<"ea_gameslug_nsl">{
	identifier = "ea_gameslug_nsl" as const;

	get eaResolver(){
		return this.state.resolvers.ea_offerid_nsl;
	}

	get overrides(): IDDictionary{
		return this.config.overrides;
	}

	set overrides(data: IDDictionary){
		this.config.overrides = data;
		void this.saveConfig();
	}

	override test(appId: number): Promise<boolean> {
		if (this.overrides[appId] === 0)
			return Promise.resolve(false);

		return this.eaResolver.test(appId);
	}

	async resolve(appId: number): Promise<ID | undefined> {
		if(this.overrides[appId] === 0)
			return undefined;
		else if(this.overrides[appId])
			return this.overrides[appId];

		let offerId = await this.eaResolver.resolve(appId);
		if(!offerId)
			return undefined;

		return this.eaResolver.ownedGameProducts.find(p => p.offerId === offerId)?.slug ?? undefined;
	}

	override icon = <SiEa/>;
}