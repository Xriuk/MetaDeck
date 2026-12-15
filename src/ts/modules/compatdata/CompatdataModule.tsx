import {Module, ModuleCache, ModuleConfig} from "../Module";
import {CompatdataData, SteamAppTypeShortcut, SteamDeckCompatCategory, SteamTestResult} from "../../Interfaces";
import {CompatdataProvider} from "./CompatdataProvider";
import {ReactNode, useState} from "react";
import {Mounts} from "../../System";
import Logger from "../../logger";
import {routePatch} from "../../RoutePatches";
import {t} from "../../useTranslations";
import {useMetaDeckState} from "../../MetaDeckState";
import {
	EmuDeckCompatdataProvider,
	EmuDeckCompatdataProviderCache,
	EmuDeckCompatdataProviderConfig
} from "./providers/EmuDeckCompatdataProvider";
import {afterPatch, DialogControlsSection, Field, Patch, Toggle} from "@decky/ui";
import {SteamAppDetails, SteamAppOverview } from "../../SteamTypes";
import { PCSX2CompatdataProvider, type PCSX2CompatdataProviderCache, type PCSX2CompatdataProviderConfig } from "./providers/PCSX2CompatdataProvider";
import { RPCS3CompatdataProvider, type RPCS3CompatdataProviderCache, type RPCS3CompatdataProviderConfig } from "./providers/RPCS3CompatdataProvider";
import { XeniaCompatdataProvider, type XeniaCCompatdataProviderCache, type XeniaCompatdataProviderConfig } from "./providers/XeniaCompatdataProvider";
import { DolphinCompatdataProvider, type DolphinCompatdataProviderCache, type DolphinCompatdataProviderConfig } from "./providers/DolphinCompatdataProvider";
import { FaCheckCircle } from "react-icons/fa";
import { CemuCompatdataProvider, type CemuCompatdataProviderCache, type CemuCompatdataProviderConfig } from "./providers/CemuCompatdataProvider";
import { type ShadPS4CompatdataProviderConfig, type ShadPS4CompatdataProviderCache, ShadPS4CompatdataProvider } from "./providers/ShadPS4CompatdataProvider";
import { EmulationGeneralWikiCompatdataProvider, type EmulationGeneralWikiCompatdataProviderCache, type EmulationGeneralWikiCompatdataProviderConfig } from "./providers/EmulationGeneralWikiCompatdataProvider";
import { Vita3KCompatdataProvider, type Vita3KCompatdataProviderCache, type Vita3KCompatdataProviderConfig } from "./providers/Vita3KCompatdataProvider";

//const SteamDeckIcon = IconsModule && Object.entries(IconsModule)?.find(icon => icon[0] === "SteamPal")?.[1] as FC<SVGAttributes<SVGElement>>;
//const SteamMachineIcon = IconsModule && Object.entries(IconsModule)?.find(icon => icon[0] === "SteamMachineIcon")?.[1] as FC<SVGAttributes<SVGElement>>;
//const SteamFrameIcon = IconsModule && Object.entries(IconsModule)?.find(icon => icon[0] === "SteamFrameIcon")?.[1] as FC<SVGAttributes<SVGElement>>;

export enum GameFrameRateDevices{
	SteamDeckLCD = "3",
	SteamDeckOLED = "4"
}

type GetGameFrameRateStatsType = {
	frame_rates: {
		clusterid: GameFrameRateDevices;
		report_days?: number; // Range of days for the report
		report_count?: string; // // Samples, number as string, appears to be the same as histogram_report_count
		mean_frame_rate?: number; // (FPS)
		frame_rate_histogram?: number[]; // Percentage of users who reach the FPS, appears to be an array (of 25 elements?) where each element is 5 FPS increment, gets truncated automatically in view at 60 FPS (12 elements) and 90 FPS (18 elements)
		histogram_report_count?: string; // Samples, number as string
		last_updated?: number; // (UNIX timestamp)
	}[];
};

export interface CompatdataConfig extends ModuleConfig<CompatdataProviderConfigs>{
	verified: boolean;
	hide_unknown: boolean;
	notes: boolean;
	test_results: boolean;
	date: boolean; // True to display last updated date
}

export interface CompatdataCache extends ModuleCache<CompatdataProviderCaches, CompatdataData>{

}

export interface CompatdataProviderConfigs{
	emudeck: EmuDeckCompatdataProviderConfig;
	pcsx2: PCSX2CompatdataProviderConfig;
	rpcs3: RPCS3CompatdataProviderConfig;
	shadps4: ShadPS4CompatdataProviderConfig;
	vita3k: Vita3KCompatdataProviderConfig;
	xenia: XeniaCompatdataProviderConfig;
	dolphin: DolphinCompatdataProviderConfig;
	cemu: CemuCompatdataProviderConfig;
	emulationgeneralwiki: EmulationGeneralWikiCompatdataProviderConfig;
}

export interface CompatdataProviderCaches{
	emudeck: EmuDeckCompatdataProviderCache;
	pcsx2: PCSX2CompatdataProviderCache;
	rpcs3: RPCS3CompatdataProviderCache;
	shadps4: ShadPS4CompatdataProviderCache;
	vita3k: Vita3KCompatdataProviderCache;
	xenia: XeniaCCompatdataProviderCache;
	dolphin: DolphinCompatdataProviderCache;
	cemu: CemuCompatdataProviderCache;
	emulationgeneralwiki: EmulationGeneralWikiCompatdataProviderCache;
}

export class CompatdataModule extends Module<"compatdata", CompatdataProvider<any>>{
	identifier = "compatdata" as const;
	title = t("moduleCompatdata");

	logger = new Logger(this.identifier);

	providers: CompatdataProvider<any>[] = [
		// Id-based
		new PCSX2CompatdataProvider(this),
		new RPCS3CompatdataProvider(this),
		new ShadPS4CompatdataProvider(this),
		new Vita3KCompatdataProvider(this),
		new XeniaCompatdataProvider(this),
		// Id-based, fallback to fuzzy search
		new DolphinCompatdataProvider(this),
		// Fuzzy search
		new CemuCompatdataProvider(this),
		new EmulationGeneralWikiCompatdataProvider(this),
		new EmuDeckCompatdataProvider(this)
	];

	override async removeCache(appId: number): Promise<void> {
		await super.removeCache(appId);

		// Remove frame rate cache
		this.state.queryCache.invalidateQueries({
			queryKey: ["performancestats_" + appId]
		});
	}

	addMounts(mounts: Mounts): void{
		const module = this;

		mounts.addPatchMount({
			patch(): Patch{
				return afterPatch(
					appStore.allApps[0].__proto__,
					"BIsModOrShortcut",

					function (_, ret) {
						if (!module.isValid)
							return ret;

						// @ts-ignore
						const overview: SteamAppOverview = this;
						if (overview.app_type == SteamAppTypeShortcut && !module.excludedApps.includes(overview.appid))
							void module.applyOverview(overview);

						return ret;
					}
				);
			}
		});

		mounts.addMount(routePatch("/library/app/:appid", (props: { path?: string, children?: any }) => {
			afterPatch(props.children.props, "renderFunc", (_, ret) => {
				if (!module.isValid)
					return ret;

				const overview: SteamAppOverview = ret.props.children.props.overview;
				const details: SteamAppDetails = ret.props.children.props.details;

				if (overview.app_type == SteamAppTypeShortcut && !module.excludedApps.includes(overview.appid))
					void module.applyApp(overview, details)

				return ret;
			});

			return props;
		}));

		mounts.addMount(routePatch("/library", (props: { path?: string, children?: ReactNode }) => {
			afterPatch(props.children, "type", (_, ret) => {
				if (!module.isValid)
					return ret;

				for (const appId of module.apps){
					void module.apply(appId);
				}

				return ret;
			});

			return props;
		}));

		let cacheFixSubscription: () => void;
		// Every branch in this patch should have a stop condition, not to cause loops when editing and re-sending the events
		mounts.addMount({
			mount(){
				cacheFixSubscription = module.state.queryCache!.getQueryCache().subscribe(event => {
					//if(event.query.queryKey.length >= 3 && event.query.queryKey[0] === "achievements" && event.query.queryKey[2] === "schema")
					//	console.log("cache", event.type, event);

					if(event.type !== 'added' && event.type !== 'updated' && event.type !== 'observerResultsUpdated')
						return;

					// Add info about custom DLCs
					if(event.query.queryKey.length == 1 &&
						(event.query.queryKey[0]?.toString?.() as string)?.startsWith("performancestats_") &&
						((event.query.state.data && !(event.query.state.data as GetGameFrameRateStatsType).frame_rates?.length) ||
							event.query.state.error)){
						
						// Retrieve app id
						let appId = parseInt((event.query.queryKey[0].toString() as string).substring("performancestats_".length) || "0", 10);
						if(appStore.GetAppOverviewByAppID(appId)?.app_type == SteamAppTypeShortcut &&
							module.hasData(appId)){

							let data = module.fetchData(appId);
							if(data?.deck_frame_rates){
								(event.query.state.data as GetGameFrameRateStatsType) ??= {} as any;
								(event.query.state.data as GetGameFrameRateStatsType).frame_rates ??= [];

								for(let [device, frameRate] of Object.entries(data.deck_frame_rates)){
									// Map FPS to multiples of 5
									let normalizedFrameRates: Record<number, number> = {};
									if(frameRate.histogram){
										for(let [fps, percentage] of Object.entries(frameRate.histogram)){
											let normalizedFps = Math.round(parseInt(fps, 10) / 5) * 5;
											normalizedFrameRates[normalizedFps] = (normalizedFrameRates[normalizedFps] ?? 0) + percentage;
										}
									}

									// Fill at least 25 elements (125 FPS)
									let frameRates: number[] = [];
									for(let i = 0; i < 25; i++){
										frameRates.push(normalizedFrameRates[i * 5] ?? 0);
									}

									(event.query.state.data as GetGameFrameRateStatsType).frame_rates.push({
										clusterid: device as any,
										report_days: frameRate.days,
										report_count: frameRate.count?.toString(),
										mean_frame_rate: frameRate.average,
										frame_rate_histogram: frameRates.length ? frameRates : undefined,
										histogram_report_count: frameRate.count?.toString(),
										last_updated: frameRate.last_updated ? Date.parse(frameRate.last_updated) / 1000 : undefined
									});
								}
							}
						}
					}
				});
			},
			dismount() {
				cacheFixSubscription();
			}
		});
	}

	private computeCompatCategories(data?: CompatdataData): Required<Pick<CompatdataData, 'deck_compat_category' | 'machine_compat_category' | 'frame_compat_category' | 'os_compat_category'>>{
		let deck_category = data?.deck_compat_category ?? SteamDeckCompatCategory.UNKNOWN;
		let machine_category = data?.machine_compat_category ?? deck_category;
		let frame_category = data?.frame_compat_category ?? SteamDeckCompatCategory.UNKNOWN;

		// Steam OS gets max of deck/machine/frame, PLAYABLE appears to be the max for Steam OS, so we cap it
		let os_category: SteamDeckCompatCategory = data?.os_compat_category
			?? Math.min(Math.max(deck_category, machine_category, frame_category), SteamDeckCompatCategory.PLAYABLE);
		
		return {
			deck_compat_category: deck_category,
			machine_compat_category: machine_category,
			frame_compat_category: frame_category,
			os_compat_category: os_category
		};
	}

	progressDescription(data?: CompatdataData): string{
		const compat = (cat: SteamDeckCompatCategory) => ({
			[SteamDeckCompatCategory.UNKNOWN]: t("unknown"),
			[SteamDeckCompatCategory.UNSUPPORTED]: t("unsupported"),
			[SteamDeckCompatCategory.PLAYABLE]: t("playable"),
			[SteamDeckCompatCategory.VERIFIED]: t("verified")
		}[cat]);

		const categories = this.computeCompatCategories(data);

		return `Deck: ${compat(categories.deck_compat_category)}\n` +
			`Machine: ${compat(categories.machine_compat_category)}\n` +
			`Frame: ${compat(categories.frame_compat_category)}\n` +
			`OS: ${compat(categories.os_compat_category)}`;
	}

	isEmpty(data: CompatdataData): boolean {
		return (data.deck_compat_category == null || data.deck_compat_category === SteamDeckCompatCategory.UNKNOWN) &&
			(data.machine_compat_category == null || data.machine_compat_category === SteamDeckCompatCategory.UNKNOWN) &&
			(data.frame_compat_category == null || data.frame_compat_category === SteamDeckCompatCategory.UNKNOWN) &&
			(data.os_compat_category == null || data.os_compat_category === SteamDeckCompatCategory.UNKNOWN) &&
			
			!data.deck_test_results?.length &&
			!data.machine_test_results?.length &&
			!data.os_test_results?.length &&
			!data.frame_test_results?.length;
	}
	
	protected override cacheData(appId: number, data: CompatdataData | null): void {
		this.data[appId] = data;
	}

	get verified(): boolean
	{
		return this.config.verified;
	}

	set verified(verified: boolean)
	{
		this.config.verified = verified;
		void this.saveConfig();
	}

	get hideUnknown(): boolean
	{
		return this.config.hide_unknown;
	}

	set hideUnknown(verified: boolean)
	{
		let current = this.hideUnknown;
		this.config.hide_unknown = verified;
		void this.saveConfig();

		if(current != this.hideUnknown)
			void this.clearCache();
	}

	get notes(): boolean
	{
		return this.config.notes;
	}

	set notes(notes: boolean)
	{
		this.config.notes = notes;
		void this.saveConfig();
	}

	get testResults(): boolean
	{
		return this.config.test_results;
	}

	set testResults(test_results: boolean)
	{
		this.config.test_results = test_results;
		void this.saveConfig();
	}

	get date(): boolean
	{
		return this.config.date;
	}

	set date(date: boolean)
	{
		this.config.date = date;
		void this.saveConfig();
	}

	override icon = <FaCheckCircle/>;

	override settingsComponent = () => {
		const { loadingData } = useMetaDeckState();
		const [verified, setVerified] = useState(this.verified);
		const [hideUnknown, setHideUnknown] = useState(this.hideUnknown);
		const [notes, setNotes] = useState(this.notes);
		const [testResults, setTestResults] = useState(this.testResults);
		const [date, setDate] = useState(this.date);

		return (
				<DialogControlsSection>
					<Field
						label={t("compatdataSettingsVerified")}
						description={t("compatdataSettingsVerifiedDesc")}>
						<Toggle
							value={verified}
							disabled={loadingData.loading}
							onChange={(checked) => {
								setVerified(checked);
								this.verified = checked;
							}}/>
					</Field>
					<Field
						label={t("compatdataSettingsHideUnknown")}
						description={!verified ?
							t("settingsDependencyNotMet")
								.replace("{setting1}", t("compatdataSettingsHideUnknown"))
								.replace("{setting2}", t("compatdataSettingsVerified")) :
							t("compatdataSettingsHideUnknownDesc")}>
						<Toggle
							value={hideUnknown}
							disabled={loadingData.loading || !verified}
							onChange={(checked) => {
								setHideUnknown(checked);
								this.hideUnknown = checked;
							}}/>
					</Field>
					<Field
						label={t("compatdataSettingsNotes")}
						description={!verified ?
							t("settingsDependencyNotMet")
								.replace("{setting1}", t("compatdataSettingsNotes"))
								.replace("{setting2}", t("compatdataSettingsVerified")) :
							t("compatdataSettingsNotesDesc")}>
						<Toggle
							value={notes}
							disabled={loadingData.loading || !verified}
							onChange={(checked) => {
								setNotes(checked);
								this.notes = checked;
							}}/>
					</Field>
					<Field
						label={t("compatdataSettingsTestResults")}
						description={!verified ?
							t("settingsDependencyNotMet")
								.replace("{setting1}", t("compatdataSettingsTestResults"))
								.replace("{setting2}", t("compatdataSettingsVerified")) :
							t("compatdataSettingsTestResultsDesc")}>
						<Toggle
							value={testResults}
							disabled={loadingData.loading || !verified}
							onChange={(checked) => {
								setTestResults(checked);
								this.testResults = checked;
							}}/>
					</Field>
					<Field
						label={t("compatdataSettingsDates")}
						description={!verified ?
							t("settingsDependencyNotMet")
								.replace("{setting1}", t("compatdataSettingsDates"))
								.replace("{setting2}", t("compatdataSettingsVerified")) :
							t("compatdataSettingsDatesDesc")}>
						<Toggle
							value={date}
							disabled={loadingData.loading || !verified}
							onChange={(checked) => {
								setDate(checked);
								this.date = checked;
							}}/>
					</Field>
				</DialogControlsSection>
		)
	};

	applyOverview(overview: SteamAppOverview): Promise<void>{
		if (!this.verified || this.excludedApps.includes(overview.appid))
			return Promise.resolve();

		const categories = this.computeCompatCategories(this.getCachedData(overview.appid));
		if(this.hideUnknown && Object.values(categories).every(c => c === SteamDeckCompatCategory.UNKNOWN))
			return Promise.resolve();

		// 32 bit (uint): ... | Steam Frame (2) | Steam Machine (2) | Steam OS (2) | ??? (2) | Steam Deck (2)
		overview.steam_hw_compat_category_packed =
			(categories.frame_compat_category << 8) |
			(categories.machine_compat_category << 6) |
			(categories.os_compat_category << 4) |
			(categories.deck_compat_category << 0);

		return Promise.resolve();
	}

	override applyDetails(details: SteamAppDetails): Promise<void>{
		if(!this.verified || this.excludedApps.includes(details.unAppID))
			return Promise.resolve();

		const compatdata = this.getCachedData(details.unAppID);
		if(!compatdata)
			return Promise.resolve();

		let results = ([
			['vecDeckCompatTestResults', 'deck_test_results'],
			['vecSteamMachineCompatTestResults', 'machine_test_results'],
			['vecSteamOSCompatTestResults', 'os_test_results'],
			['vecSteamFrameCompatTestResults', 'frame_test_results']
		] as const);

		let date = this.date && compatdata.date ? new Date(compatdata.date).toISOString().split('T')[0] : undefined;

		// Test results
		// Date
		// Max 5 notes
		if(this.testResults || this.date || this.notes){
			results.forEach(([detRes, compatRes]) => {
				if(compatdata?.[compatRes]?.length){
					details[detRes] = (this.testResults ? compatdata[compatRes]!
							.filter(r => r.test_result !== SteamTestResult.Notes) : [])
						.concat(this.date && date ? [{
							test_loc_token: t("lastUpdated").replace("{date}", date),
							test_result: SteamTestResult.Notes
						}] : [])
						.concat(this.notes ? compatdata[compatRes]!
							.filter(r => r.test_result === SteamTestResult.Notes)
							.slice(0, 5) : []);
				}
			});
		}

		return Promise.resolve();
	}
}