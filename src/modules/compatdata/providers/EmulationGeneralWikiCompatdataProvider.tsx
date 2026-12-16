import {CompatdataData, SteamDeckCompatCategory, SteamTestResult} from "../../../Interfaces";
import {t} from "../../../useTranslations";
import Logger from "../../../logger";
import { distanceWithLimit, getAppDetails, toasterToast, waybackMachineGetLatestUrl } from "../../../util";
import { fetchNoCors } from "@decky/api";
import { FuzzySearchCompatdataProvider, type FuzzySearchCompatdataProviderCache, type FuzzySearchCompatdataProviderConfig } from "./FuzzySearchCompatdataProvider";
import { BsNintendoSwitch } from "react-icons/bs";
import { getLaunchCommand, isRyujinxGame } from "../../../shortcuts";
import { removeAfterAndIncluding, removeBeforeAndIncluding } from "../../GamesDBResult";
import { distance } from "fastest-levenshtein";

export interface EmulationGeneralWikiCompatdataProviderConfig extends FuzzySearchCompatdataProviderConfig{
	
}

export interface EmulationGeneralWikiCompatdataProviderCache extends FuzzySearchCompatdataProviderCache{

}

export class EmulationGeneralWikiCompatdataProvider extends FuzzySearchCompatdataProvider<"emulationgeneralwiki">{
	identifier = "emulationgeneralwiki" as const;
	title = t("providerCompatdataEmulationGeneralWiki");

	logger = new Logger(this.identifier);

	private compatData: Record<string, {
		status: "Playable" | "Ingame" | "Menus" | "Boots" | "Nothing";
		date?: Date;
	}> = {};

	override async mount(): Promise<void>{
		// Protected by Cloudflare, so we have to resort to Wayback machine...
		let response = await fetchNoCors(await waybackMachineGetLatestUrl("https://emulation.gametechwiki.com/index.php/Ryujinx_Game_Compatibility_List?action=raw"));
		if(!response.ok){
			toasterToast(t("initError"), this);

			return;
		}

		let entries = removeAfterAndIncluding(removeBeforeAndIncluding(await response.text(), '|-'), '|}').split('|-');
		for(let entry of entries){
			let rows = entry.trim().split('\n');
			if(rows.length < 3)
				continue;

			let status = rows[1].substring(2).split(' | ')[1]?.trim() as any;
			let date = new Date(rows[2].substring(2).trim());
			if(status){
				this.compatData[rows[0].substring(2).trim()] = {
					status: status,
					date: date && !isNaN(date.getTime()) ? date : undefined
				};
			}
		}
	}

	async test(appId: number): Promise<boolean>{
		if (this.overrides[appId] === 0)
			return false;

		const details = await getAppDetails(appId);
		if(!details)
			return false;
		
		return isRyujinxGame(getLaunchCommand(details));
	}

	protected async search(title: string): Promise<CompatdataData[]>{
		// Search with double the fuzziness to retrieve them all, they will be filtered later
		const closest_names = distanceWithLimit(this.fuzziness * 2, title, Object.keys(this.compatData));
		let results = closest_names.map(n => ({
			title: n,
			compat: this.compatData[n]
		}));

		// Take max 5 results sorted by distance
		title = title.toLowerCase(); // Lowercase for efficiency
		results = results
			.sort((a, b) => distance(title, a.title.toLowerCase()) - distance(title, b.title.toLowerCase()))
			.slice(0, 5);

		return results.map(res =>  ({
			title: res.title,
			id: res.title,

			date: res.compat.date?.toISOString(),

			deck_compat_category: res.compat.status === 'Playable' ? SteamDeckCompatCategory.VERIFIED :
				res.compat.status === 'Ingame' ? SteamDeckCompatCategory.PLAYABLE :
				SteamDeckCompatCategory.UNSUPPORTED
		}));
	}

	protected override enrichCompatdataForGame(_appId: number, game: CompatdataData): Promise<void> {
		game.deck_test_results ??= [];
		game.machine_test_results ??= [];
		game.os_test_results ??= [];
		game.frame_test_results ??= [];

		const deckAndMachine = [
			[game.deck_test_results, "SteamDeckVerified" as string],
			[game.machine_test_results, "SteamMachine" as string]
		] as const;
		const deckMachineAndFrame = [
			[game.deck_test_results, "SteamDeckVerified" as string],
			[game.machine_test_results, "SteamMachine" as string],
			[game.frame_test_results, "SteamFrame" as string]
		] as const;
		const machineAndFrame = [
			[game.machine_test_results, "SteamMachine" as string],
			[game.frame_test_results, "SteamFrame" as string]
		] as const;

		// The glyphs obviously do not match
		// Controller works by default
		game.deck_test_results!.push({
			test_loc_token: '#SteamDeckVerified_TestResult_ControllerGlyphsDoNotMatchDeckDevice',
			test_result: SteamTestResult.Playable
		});
		machineAndFrame.forEach(([results, cat]) => {
			results.push(
				{
					test_loc_token: `#${cat}_TestResult_ControllerGlyphsDoNotMatchDevice`,
					test_result: SteamTestResult.Playable
				}
			);
		});
		deckMachineAndFrame.forEach(([results, cat]) => {
			results.push(
				{
					test_loc_token: `#${cat}_TestResult_DefaultControllerConfigFullyFunctional`,
					test_result: SteamTestResult.Verified
				}
			);
		});

		// Default configuration works fine for playable games (we cannot assume for the Frame here)
		if(game.deck_compat_category === SteamDeckCompatCategory.VERIFIED){
			deckAndMachine.forEach(([results, cat]) => {
				results.push(
					{
						test_loc_token: `#${cat}_TestResult_DefaultConfigurationIsPerformant`,
						test_result: SteamTestResult.Verified
					}
				);
			});
		}

		return Promise.resolve();
	}

	override icon = <BsNintendoSwitch/>;
}