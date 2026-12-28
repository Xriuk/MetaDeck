import { type ResolverConfig, type ResolverCache, Resolver } from "./Resolver";
import { getLaunchCommand, isEAGame, isNSLGame, originOfferIdRegex } from "../shortcuts";
import { getAppDetails } from "../util";
import type { ID, IDDictionary } from "../Interfaces";
import { SiEa } from "react-icons/si";
import { EAAppAchievementsProvider } from "../modules/achievements/providers/EAAppAchievementsProvider";

// https://greasyfork.org/en/scripts/607828-ea-%E5%B9%B3%E5%8F%B0%E5%A2%9E%E5%BC%BA/code
const OFFER_BATCH = 25;

export interface EAOfferIdNSLResolverConfig extends ResolverConfig{
	overrides: IDDictionary;
}

export interface EAOfferIdNSLResolverCache extends ResolverCache{
	
}

// Loads and caches user owned games, and retrieves origin offer id
export class EAOfferIdNSLResolver extends Resolver<"ea_offerid_nsl">{
	identifier = "ea_offerid_nsl" as const;

	// Cached for 5 hours
	public ownedGameProducts: {
		contentId?: string
		offerId: string;
		slug?: string;
		name?: string;
	}[] = [];
	private _ownedGameProductsExpiration?: Date;

	get overrides(): IDDictionary{
		return this.config.overrides;
	}

	set overrides(data: IDDictionary){
		this.config.overrides = data;
		void this.saveConfig();
	}
	
	get eaProvider(): EAAppAchievementsProvider{
		return this.state.modules.achievements.providers.find(p => p instanceof EAAppAchievementsProvider)!;
	}

	override mount(): Promise<void> {
		return this.retrieveGameProducts();
	}

	private async retrieveGameProducts(){
		if(this._ownedGameProductsExpiration && new Date() < this._ownedGameProductsExpiration)
			return;

		this.ownedGameProducts = [];
		this._ownedGameProductsExpiration = undefined;

		try{
			// product.gameSlug needed for EAGameSlugNSLResolver
			let response = await this.eaProvider.sendGraphQLRequest(
`query {
	me {
		ownedGameProducts(
			locale: "DEFAULT"
			entitlementEnabled: true
			storefronts: [EA]
			platforms: [PC]
			type: [DIGITAL_FULL_GAME, PACKAGED_FULL_GAME]
			paging: { limit: 9999 }
		) {
			items {
				originOfferId
				product {
					gameSlug
					name
				}
			}
		}
	}
}`);
			if(!response.ok)
				return;

			// Offer id: slug
			for(let item of ((await response.json()) as {
				data: {
					me: {
						ownedGameProducts: {
							items: {
								originOfferId: string;
								product: {
									gameSlug: string;
									name?: string;
								} | null;
							}[];
						};
					};
				};
			}).data.me.ownedGameProducts.items){
				if(item.originOfferId){
					this.ownedGameProducts.push({
						offerId: item.originOfferId,
						slug: item.product?.gameSlug ?? undefined,
						name: item.product?.name ?? undefined
					});
				}
			}
			let offerIds = this.ownedGameProducts.map(p => p.offerId);
			for (let i = 0; i < offerIds.length; i += OFFER_BATCH) {
				const chunk = offerIds.slice(i, i + OFFER_BATCH);
				response = await this.eaProvider.sendGraphQLRequest(
`query ($offerIds: [String!]!){
  legacyOffers(offerIds: $offerIds, locale: "DEFAULT") {
    id
    contentId
  }
}`, {
	"offerIds": chunk
});
				if(!response.ok)
					continue;

				((await response.json()) as {
					data: {
						legacyOffers: {
							id: string;
							contentId: string;
						}[];
					};
				}).data.legacyOffers.forEach(o => {
					if(o.contentId){
						let prod = this.ownedGameProducts.find(p => p.offerId == o.id);
						if(prod)
							prod.contentId = o.contentId;
					}
				});
			}

			this._ownedGameProductsExpiration = new Date();
			this._ownedGameProductsExpiration.setHours(this._ownedGameProductsExpiration.getHours() + 5);
		}
		catch{}
	}

	async test(appId: number): Promise<boolean>{
		if (this.overrides[appId] === 0)
			return false;

		const details = await getAppDetails(appId);
		if (!details)
			return false;

		const launchCommand = getLaunchCommand(details);
		
		return isNSLGame(launchCommand) && isEAGame(launchCommand);
	}

	async resolve(appId: number): Promise<ID | undefined> {
		if(this.overrides[appId] === 0)
			return undefined;
		else if(this.overrides[appId])
			return this.overrides[appId];

		const details = await getAppDetails(appId);
		if (!details)
			return undefined;

		const launchCommand = getLaunchCommand(details);

		// The id retrieved is actually the "old" contentId
		const contentId = launchCommand.match(originOfferIdRegex)?.[1];
		if(!contentId)
			return undefined;
		
		await this.retrieveGameProducts();

		return this.ownedGameProducts.find(p => p.contentId === contentId)?.offerId;
	}

	override icon = <SiEa/>;
}