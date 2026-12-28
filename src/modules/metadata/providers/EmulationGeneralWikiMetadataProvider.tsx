import type { ID, MetadataData } from "../../../Interfaces";
import { getLaunchCommand, getShortcutCategories, isCemu, isDolphin, isDuckstation, isEmulatedGame, isFlycast, isMelonDS, isMGBA, isPCSX2, isPPSSPP, isRetroArch, isRosaliesMupenGUI, isRPCS3, isRyujinx, isScummVM, isShadPS4, isVita3K, isXemu, isXenia } from "../../../shortcuts";
import { getCurrentLanguage, t } from "../../../useTranslations";
import { getAppDetails, stripHtml, waybackMachineGetLatestUrl } from "../../../util";
import type { ProviderConfig, ProviderCache } from "../../Provider";
import { MetadataProvider } from "../MetadataProvider";
import { removeAfterAndIncluding, removeBeforeAndIncluding } from "../../GamesDBResult";
import { FaE } from "react-icons/fa6";
import { fetchNoCors } from "@decky/api";
import { sleep } from "@decky/ui";

export interface EmulationGeneralWikiMetadataProviderConfig extends ProviderConfig{
	
}

export interface EmulationGeneralWikiMetadataProviderCache extends ProviderCache{

}

// Provides metadata for Emulators
export class EmulationGeneralWikiMetadataProvider extends MetadataProvider<"emulationgeneralwiki">{
	identifier = "emulationgeneralwiki" as const;
	title = t("providerCompatdataEmulationGeneralWiki");

	// Sometimes Web Archive goes down, we track that here and try again later...
	_500ErrorsCount = 0;
	_down?: Date; // Date when we can try again

	// DEV: check if we can replace this with a fuzzy search instead,
	// so far "PCSX2 (Emulator)" shows no results, so it's not very reliable...
	override async resolve(appId: number, external?: boolean): Promise<ID | undefined> {
		if(!external && this.excludedApps.includes(appId))
			return undefined;

		const details = await getAppDetails(appId);
		if (!details)
			return undefined;

		// Exclude apps with ROMs
		const launchCommand = getLaunchCommand(details);
		if(isEmulatedGame(launchCommand))
			return undefined;

		if(isXemu(launchCommand))
			return "Xemu";
		else if(isXenia(launchCommand))
			return "Xenia";

		else if(isDuckstation(launchCommand))
			return "DuckStation";
		else if(isPCSX2(launchCommand))
			return "PCSX2";
		else if(isRPCS3(launchCommand))
			return "RPCS3";
		else if(isShadPS4(launchCommand))
			return "ShadPS4";
		else if(isPPSSPP(launchCommand))
			return "PPSSPP";
		else if(isVita3K(launchCommand))
			return "Vita3K";

		else if(isDolphin(launchCommand))
			return "Dolphin";
		else if(isCemu(launchCommand))
			return "Cemu";
		else if(isMelonDS(launchCommand))
			return "MelonDS";
		else if(isMGBA(launchCommand))
			return "MGBA";
		else if(isRosaliesMupenGUI(launchCommand))
			return "RMG";
		else if(isRyujinx(launchCommand))
			return "Ryujinx";

		else if(isFlycast(launchCommand))
			return "Flycast";

		else if(isRetroArch(launchCommand))
			return "RetroArch";

		else if(isScummVM(launchCommand))
			return "ScummVM";

		return undefined;
	}

	override async test(appId: number, external?: boolean): Promise<boolean> {
		return !!(await this.resolve(appId, external));
	}

	private stripNotes(text: string): string{
		return text.replace(/\[[0-9]+\]/g, "");
	}

	override async provide(appId: number): Promise<MetadataData | undefined> {
		let resolved = await this.resolve(appId);
		if(!resolved)
			return undefined;

		// Check if Web Archive is down
		if(this._down){
			let now = new Date();
			if(now <= this._down)
				return undefined;

			// Reset after delay
			this._down = undefined;
			this._500ErrorsCount = 0;
		}

		// Protected by Cloudflare, so we have to resort to Wayback machine... but that too sometimes crashes so we retry
		let url = await waybackMachineGetLatestUrl(`https://emulation.gametechwiki.com/index.php/${resolved}`);
		let retry = 0;
		let sleep_ms = 2000;
		let response: Response | undefined;
		while (retry < 5 && !this._down){
			if (retry > 0){
				await sleep(sleep_ms);
				sleep_ms *= 2;
			}

			response = await this.throttle(() => fetchNoCors(url));
			if (response.status == 429 || response.status == 504 || response.status == 500)
				retry++;
			else if (response.ok)
				break;
		}
		if(!response?.ok || this._down){
			if(response?.status === 500 && !this._down){
				this._500ErrorsCount++;
				if(this._500ErrorsCount > 4){ // After 4 errored entries we are down
					this._down = new Date();
					this._down.setMinutes(this._down.getMinutes() + 5); // Try again in 5 minutes
				}
			}

			return undefined;
		}

		this._500ErrorsCount = 0;

		const details = await getAppDetails(appId);
		if (!details)
			return undefined;
		const launchCommand = getLaunchCommand(details);

		let text = await response.text();

		let snippet = this.stripNotes(stripHtml(removeAfterAndIncluding(removeBeforeAndIncluding(removeBeforeAndIncluding(text, '</caption>'), '</table>'), '<div id="toc"')).trim());

		const parseDevelopers = (name: string) => text.includes(name) ?
			this.stripNotes(stripHtml(removeAfterAndIncluding(removeBeforeAndIncluding(removeBeforeAndIncluding(removeBeforeAndIncluding(text, name), '<td'), '>'), '</td>')))
				.split(/,| and /).map(d => d.trim())
				.filter(d => d) :
			[];
		let developers = [
			...parseDevelopers('Original developer(s)'),
			...parseDevelopers('Developer(s)'),
			...parseDevelopers('Current developer(s)')
		];

		return {
			id: resolved,
			title: removeAfterAndIncluding(text, '</caption>').split('>').pop()!.trim(),

			description: (text.includes('id="Overview"') ? this.stripNotes(stripHtml(removeAfterAndIncluding(removeBeforeAndIncluding(removeBeforeAndIncluding(removeBeforeAndIncluding(text, 'id="Overview"'), '</h2>'), '</div>'), '<h2'))).trim() : snippet) || t('noDescription'),
			snippet: snippet,
			matches_user_language: getCurrentLanguage() === "en",

			developers: developers.length ? developers.map(d => ({ name: d, url: ''})) : undefined,
			store_categories: getShortcutCategories(launchCommand)
		}
	}

	override icon = <FaE/>;
}