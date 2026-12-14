import {CompatdataData, SteamDeckCompatCategory, SteamTestResult} from "../../../Interfaces";
import {t} from "../../../useTranslations";
import Logger from "../../../logger";
import { CompatdataProvider } from "../CompatdataProvider";
import { separator } from "../../../resolvers/MultiId/MultiIdResolver";
import type { ProviderCache, ProviderConfig } from "../../Provider";
import { SiPlaystation4 } from "react-icons/si";
import { toasterToast } from "../../../util";
import { SerialStationMetadataProvider, type SerialStationItem } from "../../metadata/providers/SerialStationMetadataProvider";
import { fetchNoCors } from "@decky/api";

type ShadPS4OS = "os-unknown" | "os-windows" | "os-linux" | "os-macOS";

type ShadPS4CompatData = {
	issue_number: string;
	name: string;
	serial: string;
	last_tested: string; // ISO Date
	status: "status-unknown" | "status-nothing" | "status-boots" | "status-menus" | "status-ingame" | "status-playable";
	version: string; // Target emulator milestone (for fixes?)
	labels: string[]; // https://github.com/shadps4-compatibility/shadps4-game-compatibility/labels
};

export interface ShadPS4CompatdataProviderConfig extends ProviderConfig<'shadps4'>{
	
}

export interface ShadPS4CompatdataProviderCache extends ProviderCache{

}

export class ShadPS4CompatdataProvider extends CompatdataProvider<"shadps4">{
	identifier = "shadps4" as const;
	title = t("providerAchievementsShadPS4");

	logger = new Logger(this.identifier);

	private compatData: Record<string, Record<ShadPS4OS, ShadPS4CompatData>> = {}; // Title id: OS: compat

	private _serialStationProvider?: SerialStationMetadataProvider;
	get serialStationProvider(): SerialStationMetadataProvider{
		if(!this._serialStationProvider){
			this._serialStationProvider = this.state.modules.metadata.providers.find(p => p instanceof SerialStationMetadataProvider);
			if(!this._serialStationProvider)
				this._serialStationProvider = new SerialStationMetadataProvider(this.state.modules.metadata);
		}

		return this._serialStationProvider;
	}

	override async mount(): Promise<void>{
		let response = await fetchNoCors("https://github.com/shadps4-compatibility/shadps4-game-compatibility/releases/latest/download/compatibility_data.json");
		if(!response.ok){
			toasterToast(t("initError"), this);

			return;
		}

		this.compatData = await response.json();
	}

	async provide(appId: number): Promise<CompatdataData | undefined>{
		// We retrieve compatibility for any matching id
		const titleIds = (await this.resolve(appId))?.toString()
			.split(separator);

		this.logger.debug("Title ids", appId, titleIds);

		// DEV: maybe prefer Linux and fallback to others with a note?
		const compatData = titleIds
			?.flatMap(i => Object.values(this.compatData[i] ?? {}))
			.filter(c => c);
		if(!compatData?.length || compatData.every(c =>c.status === "status-unknown"))
			return undefined;

		this.logger.debug("Compat data", appId, compatData);

		let dates = compatData
			.map(c => c.last_tested)
			.filter(t => !!t)
			.map(t => Date.parse(t));

		let result: CompatdataData = {
			title: compatData.find(c => c.name)?.name || '',
			id: titleIds![0],

			date: dates.length ? new Date(Math.max(...dates)).toISOString() : undefined,

			deck_compat_category:
				compatData.some(c => c.status === "status-playable") ? SteamDeckCompatCategory.VERIFIED :
				compatData.some(c => c.status === "status-ingame") ? SteamDeckCompatCategory.PLAYABLE :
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
		const deckMachineAndFrame = deckAndMachine.concat([[result.frame_test_results!, "SteamFrame"] as const]);;
		const machineAndFrame = [
			[result.machine_test_results!, "SteamMachine" as string],
			[result.frame_test_results!, "SteamFrame" as string]
		] as const;
		const deckMachineAndOS = deckAndMachine.concat([[result.os_test_results!, "SteamOS"] as const]);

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

		// Controller works if we have no issues
		if(!compatData.some(c => c.labels?.includes("issues: pad"))){
			deckMachineAndFrame.forEach(([results, cat]) => {
				results.push({
					test_loc_token: `#${cat}_TestResult_DefaultControllerConfigFullyFunctional`,
					test_result: SteamTestResult.Verified
				});
			});
		}
		else{
			deckMachineAndOS.concat([[result.frame_test_results!, "SteamFrame"] as const])
				.forEach(([results, cat]) => {
					results.push({
						test_loc_token: `#${cat}_TestResult_DefaultControllerConfigNotFullyFunctional`,
						test_result: SteamTestResult.Playable
					});
				});
		}

		// Default configuration works fine for playable games (we cannot assume for the Frame here)
		if(result.deck_compat_category === SteamDeckCompatCategory.VERIFIED){
			deckAndMachine.forEach(([results, cat]) => {
				results.push({
					test_loc_token: `#${cat}_TestResult_DefaultConfigurationIsPerformant`,
					test_result: SteamTestResult.Verified
				});
			});
		}

		// Check minor issues
		if(compatData.some(c => c.labels?.some(l => l === "issues: graphics" || l === "issues: text" || l === "issues: textures" || l === "issues: vertex"))){
			deckMachineAndOS.forEach(([results, cat]) => {
				results.push({
					test_loc_token: `#${cat}_TestResult_DisplayOutputHasNonblockingIssues`,
					test_result: SteamTestResult.Playable
				});
			});
		}
		if(compatData.some(c => c.labels?.includes("issues: cutscenes"))){
			deckMachineAndOS.forEach(([results, cat]) => {
				results.push({
					test_loc_token: `#${cat}_TestResult_VideoPlaybackHasNonblockingIssues`,
					test_result: SteamTestResult.Playable
				});
			});
		}
		if(compatData.some(c => c.labels?.includes("issues: audio"))){
			deckMachineAndOS.forEach(([results, cat]) => {
				results.push({
					test_loc_token: `#${cat}_TestResult_AudioOutputHasNonblockingIssues`,
					test_result: SteamTestResult.Playable
				});
			});
		}

		// Enrich test result by retrieving required devices like USB Guitar/Camera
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
		
		if(await getCachedOrConsumeIterator(i => i.compatibility_notices?.some(c => c.type === 'PLAYSTATION_CAMERA' && c.value?.toUpperCase() === 'REQUIRED'))){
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

		return result;
	}

	override icon = <SiPlaystation4/>;
}