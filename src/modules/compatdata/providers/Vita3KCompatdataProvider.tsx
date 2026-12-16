import {CompatdataData, SteamDeckCompatCategory, SteamTestResult} from "../../../Interfaces";
import {t} from "../../../useTranslations";
import Logger from "../../../logger";
import { CompatdataProvider } from "../CompatdataProvider";
import { separator } from "../../../resolvers/MultiId/MultiIdResolver";
import type { ProviderCache, ProviderConfig } from "../../Provider";
import { SiPlaystationvita } from "react-icons/si";
import { toasterToast } from "../../../util";
import { SerialStationMetadataProvider } from "../../metadata/providers/SerialStationMetadataProvider";
import { fetchNoCors } from "@decky/api";

type Vita3KCompatData = {
	title_id: string;
	labels: number[]; // https://github.com/Vita3K/compatibility/labels need to convert them manually FFS...
	updated_at: number | undefined; // UNIX timestamp
};

// https://github.com/Vita3K/compatibility/labels
const vita3KLabels = {
	Nothing: 1260231569,
	Bootable: 1344750319,
	Intro: 1260231381,
	Menu: 1344751053,
	IngameMinus: 1344752299,
	IngamePlus: 1260231985,
	Playable: 920344019,

	//Unity: 1267247113

	AudioSpeed: 3824743245,
	AudioQuality: 3824740901,
	InputBug: 920343736,
	FrameJumping: 3824734717,
	ColorBug: 2978717191,
	VideoPlayerBug: 1658033591
}

export interface Vita3KCompatdataProviderConfig extends ProviderConfig<'vita3k'>{
	
}

export interface Vita3KCompatdataProviderCache extends ProviderCache{

}

export class Vita3KCompatdataProvider extends CompatdataProvider<"vita3k">{
	identifier = "vita3k" as const;
	title = t("providerAchievementsVita3K");

	logger = new Logger(this.identifier);

	private compatData: Record<string, Vita3KCompatData> = {}; // Title id: compat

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
		let response = await fetchNoCors("https://github.com/Vita3K/compatibility/releases/latest/download/app_compat_db.xml");
		if(!response.ok){
			toasterToast(t("initError"), this);

			return;
		}

		// Parse and cache the db
		const parser = new DOMParser();
		const doc = parser.parseFromString(await response.text(), "application/xml");
		
		this.logger.debug("Retrieved db", doc);

		for(let rootNode of doc.children){
			if(rootNode.nodeName !== 'compatibility')
				continue;

			for(let node of rootNode.children){
				if(node.nodeName !== 'app')
					continue;

				let title_id = node.getAttribute('title_id');
				if(!title_id)
					continue;

				let labels: number[] | undefined | null;
				let updated_at: number | undefined | null;
				for(let childNode of node.children){
					if(childNode.nodeName === 'labels'){
						for(let labelNode of childNode.children){
							let val = labelNode.firstChild?.nodeValue;
							if(val){
								let intVal = parseInt(val, 10);
								if(intVal && !isNaN(intVal)){
									labels ??= [];
									labels.push(intVal);
								}
							}
						}
					}
					else if(childNode.nodeName === 'updated_at'){
						let val = childNode.firstChild?.nodeValue;
						if(val){
							let intVal = parseInt(val, 10);
							if(intVal && !isNaN(intVal))
								updated_at = intVal;
						}
					}
				}

				if(!labels?.length)
					continue;

				this.compatData[title_id] = {
					title_id,
					labels,
					updated_at: updated_at ?? undefined
				};
			}
		}

		this.logger.debug("Cached compat data", this.compatData);
	}

	async provide(appId: number): Promise<CompatdataData | undefined>{
		// We retrieve compatibility for any matching id
		const titleIds = (await this.resolve(appId))?.toString()
			.split(separator);

		this.logger.debug("Title ids", appId, titleIds);

		const compatData = titleIds
			?.flatMap(i => this.compatData[i])
			.filter(c => c);
		if(!compatData?.length)
			return undefined;

		this.logger.debug("Compat data", appId, compatData);

		let dates = compatData
			.map(c => c.updated_at!)
			.filter(t => !!t)
			.map(t => t * 1000);

		let result: CompatdataData = {
			title: '',
			id: titleIds![0],

			date: dates.length ? new Date(Math.max(...dates)).toISOString() : undefined,

			deck_compat_category:
				compatData.some(c => c.labels.includes(vita3KLabels.Playable)) ? SteamDeckCompatCategory.VERIFIED :
				compatData.some(c => c.labels.includes(vita3KLabels.IngamePlus)) ? SteamDeckCompatCategory.PLAYABLE :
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
		if(!compatData.some(c => c.labels.includes(vita3KLabels.InputBug))){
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
		if(compatData.some(c => c.labels.includes(vita3KLabels.FrameJumping) || c.labels.includes(vita3KLabels.ColorBug))){
			deckMachineAndOS.forEach(([results, cat]) => {
				results.push({
					test_loc_token: `#${cat}_TestResult_DisplayOutputHasNonblockingIssues`,
					test_result: SteamTestResult.Playable
				});
			});
		}
		if(compatData.some(c => c.labels.includes(vita3KLabels.VideoPlayerBug))){
			deckMachineAndOS.forEach(([results, cat]) => {
				results.push({
					test_loc_token: `#${cat}_TestResult_VideoPlaybackHasNonblockingIssues`,
					test_result: SteamTestResult.Playable
				});
			});
		}
		if(compatData.some(c => c.labels.includes(vita3KLabels.AudioQuality) || c.labels.includes(vita3KLabels.AudioSpeed))){
			deckMachineAndOS.forEach(([results, cat]) => {
				results.push({
					test_loc_token: `#${cat}_TestResult_AudioOutputHasNonblockingIssues`,
					test_result: SteamTestResult.Playable
				});
			});
		}

		return result;
	}

	override icon = <SiPlaystationvita/>;
}