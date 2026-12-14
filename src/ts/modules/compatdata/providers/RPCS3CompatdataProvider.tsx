import {CompatdataData, SteamDeckCompatCategory, SteamTestResult} from "../../../Interfaces";
import {t} from "../../../useTranslations";
import Logger from "../../../logger";
import { CompatdataProvider } from "../CompatdataProvider";
import { separator } from "../../../resolvers/MultiId/MultiIdResolver";
import type { ProviderCache, ProviderConfig } from "../../Provider";
import { GameTDBMetadataProvider } from "../../metadata/providers/GameTDBMetadataProvider";
import { SiPlaystation3 } from "react-icons/si";
import { fetchNoCorsLegacyTimeout } from "../../../util";
import { SerialStationMetadataProvider, type SerialStationItem } from "../../metadata/providers/SerialStationMetadataProvider";

export interface RPCS3CompatdataProviderConfig extends ProviderConfig<'rpcs3'>{
	
}

export interface RPCS3CompatdataProviderCache extends ProviderCache{

}

export class RPCS3CompatdataProvider extends CompatdataProvider<"rpcs3">{
	identifier = "rpcs3" as const;
	title = t("providerCompatdataRPCS3");

	logger = new Logger(this.identifier);

	private _gameTDBProvider?: GameTDBMetadataProvider;
	get gameTDBProvider(): GameTDBMetadataProvider{
		if(!this._gameTDBProvider){
			this._gameTDBProvider = this.state.modules.metadata.providers.find(p => p instanceof GameTDBMetadataProvider);
			if(!this._gameTDBProvider)
				this._gameTDBProvider = new GameTDBMetadataProvider(this.state.modules.metadata);
		}

		return this._gameTDBProvider;
	}

	private _serialStationProvider?: SerialStationMetadataProvider;
	get serialStationProvider(): SerialStationMetadataProvider{
		if(!this._serialStationProvider){
			this._serialStationProvider = this.state.modules.metadata.providers.find(p => p instanceof SerialStationMetadataProvider);
			if(!this._serialStationProvider)
				this._serialStationProvider = new SerialStationMetadataProvider(this.state.modules.metadata);
		}

		return this._serialStationProvider;
	}

	async provide(appId: number): Promise<CompatdataData | undefined>{
		// RPCS3 groups the title id for different regions
		const titleId = (await this.resolve(appId))?.toString()
			.split(separator)?.[0];
		this.logger.debug("Title id", appId, titleId);
		if(!titleId)
			return undefined;

		const response = await fetchNoCorsLegacyTimeout("https://rpcs3.net/compatibility?" + new URLSearchParams({
			api: 'v1',
			g: titleId
		}).toString());
		if(!response.ok)
			return undefined;

		let data: {
			results?: Record<string, {
				title: string;
				status: "Playable" | "Ingame" | "Intro" | "Loadable" | "Nothing";
				date?: string;
			}>;
		} = await response.json();
		if(!data.results?.[titleId])
			return undefined;

		this.logger.debug("Compat data", appId, data.results[titleId]);

		let result: CompatdataData = {
			title: data.results[titleId].title,
			id: titleId,

			date: data.results[titleId]?.date ? new Date(data.results[titleId].date).toISOString() : undefined,

			deck_compat_category:
				data.results[titleId].status === "Playable" ? SteamDeckCompatCategory.VERIFIED :
				data.results[titleId].status === "Ingame" ? SteamDeckCompatCategory.PLAYABLE :
				SteamDeckCompatCategory.UNSUPPORTED,

			deck_test_results: [],
			machine_test_results: [],
			os_test_results: [],
			frame_test_results: []
		};

		const deckAndMachine = [
			[result.deck_test_results!, "SteamDeckVerified" as string],
			[result.machine_test_results!, "SteamMachine" as string]
		] as const;
		const deckMachineAndFrame = [
			[result.deck_test_results!, "SteamDeckVerified" as string],
			[result.machine_test_results!, "SteamMachine" as string],
			[result.frame_test_results!, "SteamFrame" as string]
		] as const;
		const machineAndFrame = [
			[result.machine_test_results!, "SteamMachine" as string],
			[result.frame_test_results!, "SteamFrame" as string]
		] as const;

		// The glyphs obviously do not match
		// Controller works by default
		result.deck_test_results!.push({
			test_loc_token: '#SteamDeckVerified_TestResult_ControllerGlyphsDoNotMatchDeckDevice',
			test_result: SteamTestResult.Playable
		});
		machineAndFrame.forEach(([results, cat]) => {
			results.push({
				test_loc_token: `#${cat}_TestResult_ControllerGlyphsDoNotMatchDevice`,
				test_result: SteamTestResult.Playable
			});
		});
		deckMachineAndFrame.forEach(([results, cat]) => {
			results.push({
				test_loc_token: `#${cat}_TestResult_DefaultControllerConfigFullyFunctional`,
				test_result: SteamTestResult.Verified
			});
		});

		// Default configuration works fine for playable games (we cannot assume for the Frame here)
		if(result.deck_compat_category === SteamDeckCompatCategory.VERIFIED){
			deckAndMachine.forEach(([results, cat]) => {
				results.push({
					test_loc_token: `#${cat}_TestResult_DefaultConfigurationIsPerformant`,
					test_result: SteamTestResult.Verified
				});
			});
		}

		// Enrich test result by retrieving required devices like USB Guitar/Camera
		if(this.gameTDBProvider.enabled || this.serialStationProvider.enabled){
			// Retrieve the iterator and cache the results to reuse them (leaving this here in case we add multiple checks on the same iterator)
			let productsIterator = (this.serialStationProvider.enabled ? this.serialStationProvider.getProducts(appId, false) : undefined);
			let cache: SerialStationItem[][] = [];
			const getCachedOrConsumeIterator = async (predicate: (item: SerialStationItem) => any) => {
				if(!productsIterator)
					return false;

				// Search cache
				for(let entry of cache){
					for(let item of entry){
						if(predicate(item))
							return true;
					}
				}

				// Retrieve and cache
				let iteratorDone;
				do{
					let { value, done } = await productsIterator.next();
					iteratorDone = done;

					if(!iteratorDone){
						cache.push(...value);
						for(let item of value){
							if(predicate(item))
								return true;
						}
					}
				}
				while(!iteratorDone);

				return false;
			};

			let metadata = (this.gameTDBProvider.enabled ? await this.gameTDBProvider.getRPCS3GameEntries(appId) : []);
			if(metadata.some(m => m.controls?.some(c => c.type === "guitar" && c.required))){
				([
					[result.deck_test_results!, "SteamDeckVerified"],
					[result.os_test_results!, "SteamOS"]
				] as const).forEach(([results, cat]) => {
					results.push({
						test_loc_token: `#${cat}_TestResult_NotFullyFunctionalWithoutExternalUSBGuitar`,
						test_result: SteamTestResult.Playable
					});
				});
			}
			if(metadata.some(m => m.controls?.some(c => c.type === "eye" && c.required)) ||
				await getCachedOrConsumeIterator(i => i.compatibility_notices?.some(c => c.type === 'PLAYSTATION_CAMERA' && c.value?.toUpperCase() === 'REQUIRED'))){

				([
					[result.deck_test_results!, "SteamDeckVerified"],
					[result.os_test_results!, "SteamOS"]
				] as const).forEach(([results, cat]) => {
					results.push({
						test_loc_token: `#${cat}_TestResult_NotFullyFunctionalWithoutExternalWebcam`,
						test_result: SteamTestResult.Playable
					});
				});
			}

			// Cleanup
			if(productsIterator)
				await productsIterator.return(undefined);
		}

		return result;
	}

	override icon = <SiPlaystation3/>;
}