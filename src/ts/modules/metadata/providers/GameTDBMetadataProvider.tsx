import { DialogControlsSection, DialogControlsSectionHeader, Dropdown, Field } from "@decky/ui";
import { useState } from "react";
import Logger from "../../../logger";
import { useMetaDeckState } from "../../../MetaDeckState";
import { t, getLanguageTitle, getCurrentLanguage, getAutoLanguageOptions, getLanguages } from "../../../useTranslations";
import type { ProviderConfig, ProviderCache } from "../../Provider";
import { MetadataProvider } from "../MetadataProvider";
import { separator } from "../../../resolvers/MultiId/MultiIdResolver";
import { getLaunchCommand, getShortcutCategories, isCemuGame, isDolphinGame, isGameCubeId6, isRPCS3Game, isRyujinxGame } from "../../../shortcuts";
import { getAppDetails, toasterToast, waybackMachineGetLatestUrl } from "../../../util";
import { callable, fetchNoCors } from "@decky/api";
import { MetadataData, StoreCategory } from "../../../Interfaces";
import { FaG } from "react-icons/fa6";
import { removeAfterAndIncluding, removeBeforeAndIncluding } from "../../GamesDBResult";

const wiiUrl = "https://www.gametdb.com/wiitdb.zip";
const wiiUUrl = "https://www.gametdb.com/wiiutdb.zip";
const switchUrl = "https://www.gametdb.com/switchtdb.zip";
const ps3Url = "https://www.gametdb.com/ps3tdb.zip";

// GameTDB is extremely unreliable so we try the website and fallback to wayback machine
export async function fetchGameTDBNoCors(url: string){
	try{
		let response = await fetchNoCors(url);
		if(!response.ok && response.status >= 500)
			throw new Error("gateway");
		return response;
	}
	catch(e: any){
		if((e.toString() as string).toLowerCase().includes("gateway"))
			return await fetchNoCors(await waybackMachineGetLatestUrl(url));

		throw e;
	}
}

type GameTDBGame = {
	id: string;
	name: string;
	developer?: string;
	publisher?: string;
	date?: string; // yyyy-MM-dd
	locales?: Record<string, { // Key is language
		title?: string;
		synopsis?: string;
	}>;
	'wi-fi-players'?: number;
	'local-players'?: number;
	controls?: {
		type: string; // Platform-specific
		required?: boolean;
	}[];
};

export interface GameTDBMetadataProviderConfig extends ProviderConfig<'dolphin' | 'cemu' | 'rpcs3' | 'ryujinx_serial'>{
	// https://www.gametdb.com/Main/FAQ > Developers > Naming scheme for languages (locale lang) (EN, IT, ZHCN, ...)
	language: string | null; // null will try to guess or fallback to english
}

export interface GameTDBMetadataProviderCache extends ProviderCache{
	
}

// DEV: add support for DS games
export class GameTDBMetadataProvider extends MetadataProvider<"gametdb">{
	identifier = "gametdb" as const;
	title: string = t("providerMetadataGameTDB");

	logger: Logger = new Logger(this.identifier);

	private languages: string[] = [];

	override get enabled(){
		return false;
	}

	gametdb_get_db = callable<[string]>("gametdb_get_db");
	gametdb_get_entry = callable<[string, string], string | null>("gametdb_get_entry");

	get language(): string{
		return this.config.language
			?? this.getDefaultLanguage();
	}

	set language(language: string | null){
		let current = this.language;
		this.config.language = language;
		void this.saveConfig();

		if(current != this.language)
			void this.clearModuleCache();
	}

	private getDefaultLanguage(){
		let lang = getCurrentLanguage().toUpperCase();
		
		// Try matching the full language
		if(this.languages.includes(lang))
			return lang;

		// Try matching just the language
		lang = lang.substring(0, 2);
		if(this.languages.includes(lang))
			return lang;

		// Default to english or the first
		if(this.languages.includes("EN"))
			return "EN";
		else
			return this.languages[0];
	}

	override async mount(): Promise<void> {
		// Retrieve available languages
		let response = await fetchGameTDBNoCors("https://www.gametdb.com/Main/FAQ");
		if(!response.ok){
			toasterToast(t("initError"), this);

			this.logger.error("Error while retrieving language list");
			return;
		}

		// FAQ lang list
		let body = removeAfterAndIncluding(removeBeforeAndIncluding(removeBeforeAndIncluding(await response.text(), '<strong>Naming scheme for languages (locale lang):</strong>'), '.'), '<br />');
		this.languages = body.split(',').map(l => l.trim());

		this.logger.debug("Languages", this.languages);

		// Save in backend instead of returning because there's a lot of data
		let errors: any[] = [];
		const urls = [
			wiiUrl, wiiUUrl, switchUrl,
			ps3Url
		];
		for(let url of urls){
			try{
				await this.gametdb_get_db(url);
			}
			catch(e1){
				// DEV: maybe check if gateway error
				this.logger.error(e1);
				
				try{
					await this.gametdb_get_db(await waybackMachineGetLatestUrl(url));
				}
				catch(e2){
					errors.push(e2);
				}
			}
		}
		if(errors.length){
			toasterToast(t("initError"), this);
			
			this.logger.error("Error while retrieving one or more zip file", errors);
		}
	}

	private getLocalized(
		locales: [string, NonNullable<GameTDBGame['locales']>[string]][],
		predicate: (locale: NonNullable<GameTDBGame['locales']>[string]) => any):
			NonNullable<GameTDBGame['locales']>[string] | undefined{

		// Retrieve localized version
		let language = this.language;
		let locale = locales.find(l => l[0] === language && predicate(l[1]));

		// If we haven't found anything we try retrieving english
		if(language !== "EN")
			locale ??= locales.find(l => l[0] === "EN" && predicate(l[1]));
		
		return locale?.[1];
	}

	override test(appId: number, external?: boolean): Promise<boolean> {
		if(!this.languages.length)
			return Promise.resolve(false);
		else
			return super.test(appId, external);
	}

	async provide(appId: number): Promise<MetadataData | undefined>{
		if(!this.languages.length)
			return undefined;

		const details = await getAppDetails(appId);
		if (!details)
			return undefined;
		
		const launchCommand = getLaunchCommand(details);
		const cats = getShortcutCategories(launchCommand);
		cats.push(StoreCategory.SinglePlayer);
		
		let entries: GameTDBGame[] = [];
		if(isDolphinGame(launchCommand)){
			entries = await this.getDolphinGameEntries(appId);

			if(entries.length){
				cats.push(StoreCategory.TrackedControllerSupport);
				if (entries.some(e => e.controls?.some(c => c.type === 'gamecube' || c.type === 'classiccontroller')) ||
					(await this.resolve(appId))!.toString().split(separator).some(i => isGameCubeId6(i))){

					cats.push(StoreCategory.FullController);
				}
				else
					cats.push(StoreCategory.PartialController);
			}
		}
		else if(isCemuGame(launchCommand)){
			entries = await this.getCemuGameEntries(appId);

			if(entries.length){
				cats.push(StoreCategory.FullController);
				if(entries.some(e => e.controls?.some(c => c.type === 'wiimote' || c.type === 'nunchuk')))
					cats.push(StoreCategory.TrackedControllerSupport);
			}
		}
		else if(isRyujinxGame(launchCommand)){
			entries = await this.getRyujinxGameEntries(appId);

			if(entries.length){
				cats.push(StoreCategory.FullController);
				if(entries.some(e => e.controls?.some(c => c.type === 'joycon' && c.required === true)))
					cats.push(StoreCategory.TrackedControllerSupport);
			}
		}
		else if(isRPCS3Game(launchCommand)){
			entries = await this.getRPCS3GameEntries(appId);

			if(entries.length){
				cats.push(StoreCategory.FullController);
				if(entries.some(e => e.controls?.some(c => c.type === 'move')))
					cats.push(StoreCategory.TrackedControllerSupport);
			}
		}

		if(!entries.length)
			return undefined;

		if(entries.some(e => e["local-players"] && e["local-players"] > 1)){
			cats.push(StoreCategory.LocalMultiPlayer);
			cats.push(StoreCategory.MultiPlayer);
		}
		if(entries.some(e => e["wi-fi-players"])){
			cats.push(StoreCategory.OnlineMultiPlayer);
			cats.push(StoreCategory.MultiPlayer);
		}

		let locales = entries.flatMap(e => Object.entries(e.locales ?? {}));
		let release = entries.find(e => e.date)?.date;

		let localized = this.getLocalized(locales, l => l.synopsis);

		return {
			title: this.getLocalized(locales, l => l.title)?.title
				?? entries[0].name,
			id: entries[0].id,

			description: localized?.synopsis || t("noDescription"),
			matches_user_language: localized && locales.find(l => l[1] === localized)?.[0] === this.language,

			release_date: release ? new Date(release).toISOString() : undefined,
			developers: entries
				.find(e => e.developer)?.developer
				?.split(',')
				.map(d => ({name: d.trim(), url: ""})),
			publishers: entries
				.find(e => e.publisher)?.publisher
				?.split(',')
				.map(d => ({name: d.trim(), url: ""})),
			store_categories: cats
		};
	}

	override icon = <FaG/>;

	override settingsComponent = () => {
		const { loadingData } = useMetaDeckState();
		const [language, setLanguage] = useState(this.config.language);

		const languages = getLanguages();
		const languageTitle = (language: string) => {
			// getDefaultLanguage can return undefined if no language was loaded
			if(!language)
				return '';
			
			let finalLanguage = languages.find(l => l.toUpperCase() === language);
			return finalLanguage ? getLanguageTitle(finalLanguage) : language;
		};

		return (
			<DialogControlsSection>
				<DialogControlsSectionHeader>{t("settings")}</DialogControlsSectionHeader>
				<Field
					label={t("language")}
					childrenContainerWidth={'fixed'}>
					<Dropdown
						rgOptions={getAutoLanguageOptions(languageTitle(this.getDefaultLanguage()))
							.concat(this.languages
								.map(lang => ({ data: lang, label: languageTitle(lang) }))
								.sort((a, b) => a.label.localeCompare(b.label)))}
						selectedOption={language}
						disabled={loadingData.loading}
						onChange={(newVal) => {
							setLanguage(newVal.data);
							this.language = newVal.data;
						}} />
				</Field>
			</DialogControlsSection>
		);
	}
	
	private async getGameEntries(appId: number, url: string): Promise<GameTDBGame[]>{
		const resolved = await this.resolve(appId, true);
		if (!resolved)
			return [];

		const ids = resolved.toString().split(separator);
		if(!ids?.length)
			return [];

		this.logger.debug("Games ids", appId, ids);

		let entries: GameTDBGame[] = [];
		for(let id of ids){
			let entry = await this.gametdb_get_entry(url, id);
			if(entry)
				entries.push(JSON.parse(entry));
		}

		return entries;
	}
	

	public async getDolphinGameEntries(appId: number): Promise<GameTDBGame[]>{
		const details = await getAppDetails(appId);
		if (!details)
			return [];
		const launchCommand = getLaunchCommand(details);
		if(!isDolphinGame(launchCommand))
			return [];
		
		return this.getGameEntries(appId, wiiUrl);
	}

	public async getCemuGameEntries(appId: number): Promise<GameTDBGame[]>{
		const details = await getAppDetails(appId);
		if (!details)
			return [];
		const launchCommand = getLaunchCommand(details);
		if(!isCemuGame(launchCommand))
			return [];
		
		return this.getGameEntries(appId, wiiUUrl);
	}

	public async getRyujinxGameEntries(appId: number): Promise<GameTDBGame[]>{
		const details = await getAppDetails(appId);
		if (!details)
			return [];
		const launchCommand = getLaunchCommand(details);
		if(!isRyujinxGame(launchCommand))
			return [];
		
		return this.getGameEntries(appId, switchUrl);
	}

	public async getRPCS3GameEntries(appId: number): Promise<GameTDBGame[]>{
		const details = await getAppDetails(appId);
		if (!details)
			return [];
		const launchCommand = getLaunchCommand(details);
		if(!isRPCS3Game(launchCommand))
			return [];
		
		return this.getGameEntries(appId, ps3Url);
	}
}