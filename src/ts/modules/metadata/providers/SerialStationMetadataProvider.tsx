import { fetchNoCors } from "@decky/api";
import Logger from "../../../logger";
import { t, getCurrentLanguage, getAutoLanguageOptions, getLanguageTitle, isValidLanguage, type Language } from "../../../useTranslations";
import type { ProviderCache, ProviderConfig } from "../../Provider";
import { MetadataProvider } from "../MetadataProvider";
import { getAppDetails, replaceHtmlNewLines, stripHtml, toasterToast } from "../../../util";
import { MetadataData, StoreCategory } from "../../../Interfaces";
import { useMetaDeckState } from "../../../MetaDeckState";
import { useState } from "react";
import { DialogControlsSection, Field, Dropdown, DialogControlsSectionHeader } from "@decky/ui";
import { FaPlaystation } from "react-icons/fa";
import { separator } from "../../../resolvers/MultiId/MultiIdResolver";
import { getLaunchCommand, getShortcutCategories, isRPCS3Game, isShadPS4Game } from "../../../shortcuts";

type SerialStationPlatform = "PS3" | "PS4" | "PS5" | "DWC" | "XPERIA"; // DWC Should be PlayStation Portal(?)

type SerialStationNotice = {
	type: string;
	value: string;
	target_platforms: SerialStationPlatform[] | null;
};

export type SerialStationItem = {
	id: string;
	localization: {
		locale: string;
		descriptions: {
			type: "LEGAL" | "LONG" | "SHORT" | "COMPATIBILITY_NOTICE";
			desc: string;
		}[] | null;
		name: string | null;
		release_date: string | null; // ISO timestamp
		lead_publisher_name: string | null;
	} | null;
	compatibility_notices: SerialStationNotice[] | null;
	accessibility_notices: SerialStationNotice[] | null;
};

export type SerialStationStoreProducts = {
	items: SerialStationItem[];
};

export interface SerialStationMetadataProviderConfig extends ProviderConfig<'rpcs3' | 'shadps4'>{
	// COUNTRY.language: en-US, it-IT, only some available
	language: string | null; // null will try to guess or fallback to english
}

export interface SerialStationMetadataProviderCache extends ProviderCache{

}

// Supports only digital title_ids
// https://www.psdevwiki.com/ps3/TITLE_ID
export class SerialStationMetadataProvider extends MetadataProvider<'serialstation'>{
	identifier = "serialstation" as const;
	title = t("providerMetadataSerialStation");

	logger = new Logger(this.identifier);

	private languages: string[] = [];

	override get enabled(){
		return false;
	}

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
		let lang = getCurrentLanguage();
		
		// Try matching a simple country/language code (it-IT, fr-FR, de-DE, ...)
		let language = lang.toLowerCase() + "-" + lang.toUpperCase();
		if(this.languages.includes(language))
			return language;

		// Try matching specific cases 
		if(lang === "es419")
			lang = "es"; // Will match the first non Spain-Spanish below
		else if(lang === "ptBr"){
			if(this.languages.includes("pt-BR"))
				return "pt-BR";
			else
				lang = "pt"; // Will match the first non Portugal-Portuguese below
		}
		else if(lang === "zhCn"){
			if(this.languages.includes("zh-CN"))
				return "zh-CN";
			else
				lang = "zh" as any; // Will match the first non China-Chinese below
		}
		else if(lang === "zhTw"){
			if(this.languages.includes("zh-TW"))
				return "zh-TW";
			else
				lang = "zh" as any; // Will match the first non China-Chinese below
		}

		// Try matching just the language (except english)
		if(lang !== "en"){
			language = this.languages.find(l => l.startsWith(lang + "-"))!;
			if(language)
				return language;
		}

		// Default to english or the first
		if(this.languages.includes("en-US"))
			return "en-US";
		else if(this.languages.includes("en-GB"))
			return "en-GB";
		else{
			language = this.languages.find(l => l.startsWith("en-"))!;
			if(language)
				return language;
			else
				return this.languages[0];
		}
	}

	private async getPlatform(appId: number): Promise<SerialStationPlatform | undefined>{
		const details = await getAppDetails(appId);
		if (!details)
			return undefined;
		const launchCommand = getLaunchCommand(details);

		if(isRPCS3Game(launchCommand))
			return 'PS3'; // PlayStation 3
		else if(isShadPS4Game(launchCommand))
			return 'PS4'; // PlayStation 4
		
		else
			return undefined; // Unknown (match all)
	}

	override async mount(): Promise<void> {
		// Retrieve available languages
		const response = await fetchNoCors("https://www.playstation.com/country-selector/index.html");
		if(!response.ok){
			toasterToast(t("initError"), this);

			return;
		}

		const parser = new DOMParser();
		const doc = parser.parseFromString(await response.text(), "text/html");

		let languagesLists = doc.querySelectorAll('.c-list--margin');

		// zh-hans-hk and chs-hk all map to zh-CN (simplified)
		// zh-hant-hk and cht-hk all map to zh-HK (traditional)
		// zh-hant-tw maps to zh-TW (traditional)
		let languagesSet = new Set<string>();
		languagesLists.forEach(list => {
			for(let langNode of list.children){
				if(langNode.nodeName !== 'LI')
					continue;

				let url = langNode.firstElementChild;
				if(url?.nodeName !== 'A')
					continue;

				// https://www.playstation.com/zh-hans-cn/
				// zh-hans-cn/
				// zh-hans-cn
				let locale = (url as HTMLAnchorElement).getAttribute("href")!
					.replace("https://www.playstation.com/", '')
					.replace('/', '')
					.replace('zh-hant-', 'zh-')
					.replace('cht-', 'zh-');

				// Map simplified chinese
				if(locale.startsWith('zh-hans-') || locale.startsWith('chs-') || locale.endsWith("-cn"))
					languagesSet.add("zh-CN");
				else
					languagesSet.add(locale.substring(0, 2) + "-" + locale.substring(3).toUpperCase());
			}
		});
		
		this.languages = Array.from(languagesSet);

		this.logger.debug("Languages", this.languages);
	}

	override test(appId: number, external?: boolean): Promise<boolean> {
		if(!this.languages.length)
			return Promise.resolve(false);
		else
			return super.test(appId, external);
	}

	private getLocalized(
		products: SerialStationItem[],
		predicate: (locale: NonNullable<SerialStationItem['localization']>) => any):
			NonNullable<SerialStationItem['localization']> | undefined{

		if(!products?.length)
			return undefined;

		// Retrieve localized version
		let language = this.language;
		let item = products.find(i => i.localization?.locale === language && predicate(i.localization));

		// If we haven't found anything we try retrieving english
		if(!item){
			item = products.find(i => i.localization?.locale=== "en-US" && predicate(i.localization))
				?? products.find(i => i.localization?.locale === "en-GB" && predicate(i.localization))
				?? products.find(i => i.localization?.locale.startsWith("en-") && predicate(i.localization));
		}
		
		return item?.localization!;
	}

	public hasNotice(
		products: SerialStationItem[],
		notices: (product: SerialStationItem) => SerialStationNotice[] | null,
		platform: SerialStationPlatform | undefined,
		type: string | ((type: string) => any),
		valueCheck: (value: string) => any){

		return products
			.flatMap(p => notices(p))
			?.some(c => (typeof type === 'function' ? c && type(c.type) : c?.type === type) &&
				valueCheck(c!.value) &&
				(!platform || !c!.target_platforms?.length || c!.target_platforms.includes(platform)));
	}

	async provide(appId: number): Promise<MetadataData | undefined> {
		if(!this.languages.length)
			return undefined;

		const details = await getAppDetails(appId);
		if (!details)
			return undefined;

		const launchCommand = getLaunchCommand(details);
		const defaultCats = getShortcutCategories(launchCommand);
		defaultCats.push(StoreCategory.SinglePlayer, StoreCategory.FullController);

		let platform = await this.getPlatform(appId);

		// Loop through products like MetadataModule and score results, if we find a perfect match we return it,
		// otherwise we pick the best or combine items from them (whichever has the highest score)
		let results: MetadataData[] = [];
		for await (let [titleId, products] of this.getProducts(appId, true)){
			let cats = defaultCats.slice();

			// List of available notices provided by SerialStation admin
			// Compatibility
			if(this.hasNotice(products, p => p.compatibility_notices, platform,
				t => t === 'NO_OF_PLAYERS' || t === 'NO_OF_PS_MOVE_CONTROLLERS' || t === 'NO_OF_PS_VR_CONTROLLERS',
				v => {
					try{
						let int = parseInt(v, 10);
						return !isNaN(int) && int > 1;
					}
					catch{
						return false;
					}
				})){

				cats.push(StoreCategory.LocalMultiPlayer, StoreCategory.MultiPlayer);
			}
			if(this.hasNotice(products, p => p.compatibility_notices, platform,
				t => t === 'NO_OF_NETWORK_PLAYERS' || t === 'NO_OF_NETWORK_PLAYERS_PS_PLUS' || t === 'NUMBER_OF_NETWORK_PLAYERS',
				v => {
					try{
						let int = parseInt(v, 10);
						return !isNaN(int) && int > 1;
					}
					catch{
						return false;
					}
				})){
				
				cats.push(StoreCategory.OnlineMultiPlayer, StoreCategory.MultiPlayer);
			}
			if(this.hasNotice(products, p => p.compatibility_notices, platform, 'PLAYSTATION_VR_REQUIRED', v => v?.toUpperCase() === 'TRUE'))
				cats.push(StoreCategory.VRSupport, StoreCategory.VRSupported, StoreCategory.VROnly);
			if(this.hasNotice(products, p => p.compatibility_notices, platform, 'PLAYSTATION_VR_ENABLED', v => v?.toUpperCase() === 'TRUE'))
				cats.push(StoreCategory.VRSupport, StoreCategory.VRSupported);
			if(this.hasNotice(products, p => p.compatibility_notices, platform, 'PLAYSTATION_MOVE', v => v?.toUpperCase() !== 'NOTREQUIRED'))
				cats.push(StoreCategory.TrackedControllerSupport);
			
			// Accessibility
			if(this.hasNotice(products, p => p.accessibility_notices, platform, 'VOLUME_CONTROLS', v => v?.toUpperCase() === 'TRUE'))
				cats.push(StoreCategory.CustomVolumeControls);
			if(this.hasNotice(products, p => p.accessibility_notices, platform, 'GAME_SPEED', v => v))
				cats.push(StoreCategory.PlayableAtYourOwnPace);
			if(this.hasNotice(products, p => p.accessibility_notices, platform, 'MANUAL_SAVING', v => v?.toUpperCase() === 'TRUE'))
				cats.push(StoreCategory.SaveAnytime);
			if(this.hasNotice(products, p => p.accessibility_notices, platform,
				t => t === 'SIMPLIFIED_QUICK_TIME_EVENTS' || t === 'PLAYABLE_WITHOUT_RAPID_BUTTON_PRESSES',
				v => v?.toUpperCase() === 'TRUE')){

				cats.push(StoreCategory.PlayableWithoutTimedInput);
			}
			if(this.hasNotice(products, p => p.accessibility_notices, platform, 'ADJUSTABLE_DIFFICULTY', v => v))
				cats.push(StoreCategory.AdjustableDifficulty);
			if(this.hasNotice(products, p => p.accessibility_notices, platform, 'TEXT_CHAT_TRANSCRIPTION', v => v?.toUpperCase() === 'TRUE'))
				cats.push(StoreCategory.ChatTTS);
			if(this.hasNotice(products, p => p.accessibility_notices, platform, 'VOICE_CHAT_TRANSCRIPTION', v => v?.toUpperCase() === 'TRUE'))
				cats.push(StoreCategory.ChatSTT);
			if(this.hasNotice(products, p => p.accessibility_notices, platform,
				t => t === 'SUBTITLES' || t === 'CLEAR_SUBTITLES' || t === 'LARGE_SUBTITLES',
				v => v)){

				cats.push(StoreCategory.SubtitleOptions);
			}
			if(this.hasNotice(products, p => p.accessibility_notices, platform,
				t => t === 'CAPTIONS' || t === 'CLEAR_CAPTIONS' || t === 'LARGE_CAPTIONS',
				v => v)){

				cats.push(StoreCategory.CaptionsAvailable);
			}
			if(this.hasNotice(products, p => p.accessibility_notices, platform, 'COLOR_ALTERNATIVES', v => v?.toUpperCase() === 'TRUE'))
				cats.push(StoreCategory.ColorAlternatives);
			if(this.hasNotice(products, p => p.accessibility_notices, platform, 'HIGH_CONTRAST_VISUALS', v => v?.toUpperCase() === 'TRUE'))
				cats.push(StoreCategory.ContrastControls);

			let description = this.getLocalized(products, l => l.descriptions?.some(d => d.type === 'LONG'));
			let reducedDescription = this.getLocalized(products, l => l.descriptions?.some(d => d.type === 'SHORT'));

			let language = this.language;

			let release = this.getLocalized(products, l => l.release_date)?.release_date;
			let publisher = this.getLocalized(products, l => l.lead_publisher_name)?.lead_publisher_name;

			let data = {
				id: titleId,
				title: this.getLocalized(products, l => l.name)?.name
					?? appStore.GetAppOverviewByAppID(appId)?.display_name
					?? '',

				description: stripHtml(replaceHtmlNewLines((description?.descriptions?.find(d => d.type === 'LONG')?.desc
					?? description?.descriptions?.find(d => d.type === 'SHORT')?.desc)))
					|| t("noDescription"),
				snippet: stripHtml(replaceHtmlNewLines(description?.descriptions?.find(d => d.type === 'SHORT')?.desc)) ?? undefined,
				matches_user_language: description?.locale === language || reducedDescription?.locale === language,

				release_date: release ? new Date(release).toISOString() : undefined,
				developers: undefined, // No info...
				publishers: publisher ? [{name: publisher, url: ''}] : undefined,
				store_categories: cats
			};

			// If we have a "perfect" entry we return it rightaway
			let score = this.module.getEntryScore(data);
			if(score === Number.MAX_VALUE)
				return data;

			results.push(data);
		}

		// If we didn't find a "perfect" entry we try matching the best,
		// or if we have a single entry we use that
		if(results.length){
			let entries = results.sort((a, b) => this.module.getEntryScore(a) -  this.module.getEntryScore(b));

			let obj: {
				score: number | 'max';
				entry: MetadataData;
			}[] = entries.map(e => {
				let score = this.module.getEntryScore(e);
				return {
					score: score === Number.MAX_VALUE ? 'max' : score,
					entry: e
				};
			});
			this.logger.debug(`Resulting metadata for ${appId}: `, obj);
			
			return entries[entries.length-1];
		}

		return undefined;
	}

	override icon = <FaPlaystation/>;

	override settingsComponent = () => {
		const { loadingData } = useMetaDeckState();
		const [language, setLanguage] = useState(this.config.language);

		const languageTitle = (language: string) => {
			// getDefaultLanguage can return undefined if no language was loaded
			if(!language)
				return '';

			let [lang, country]: [Language, string] = language.split('-') as any;
			let finalLanguage: Language;
			if(lang === "es" && country !== "ES")
				finalLanguage = "es419";
			else if(lang === "pt" && country !== "PT")
				finalLanguage = "ptBr";
			else if ((lang as any) === "zh"){
				if(country === "CN")
					finalLanguage = "zhCn";
				else
					finalLanguage = "zhTw";
			}
			else
				finalLanguage = lang;

			return (isValidLanguage(finalLanguage) ? getLanguageTitle(finalLanguage) : finalLanguage) +
				(this.languages.filter(l => l.startsWith(lang + "-") || l.endsWith("-" + country)).length > 1 ? ` (${country})` : "");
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
								.map(l => ({ data: l, label: languageTitle(l) }))
								.sort((a, b) => a.label.localeCompare(b.label)))}
						selectedOption={language}
						disabled={loadingData.loading}
						onChange={(newVal) => {
							setLanguage(newVal.data);
							this.language = newVal.data;
						}}
					/>
				</Field>
			</DialogControlsSection>
		);
	}

	// Async generator for performance
	public async * getProducts(appId: number, language: boolean): AsyncGenerator<[string, SerialStationItem[]]>{
		let titleIds = (await this.resolve(appId))?.toString().split(separator) ?? [];
		if(!titleIds.length)
			return [];

		const details = await getAppDetails(appId);
		if (!details)
			return [];
		let isPs4 = isShadPS4Game(getLaunchCommand(details));

		// DEV: optimize retrieval by sorting titleIds according to language (eg: if we have Japanese we try first japan/asia titleIds)

		let parameters = language ? {
			headers: { 'Accept-Language': this.language }
		} : undefined;

		for(let titleId of titleIds){
			// Skip non-digital PS3 title ids, since they won't have GAME entries in the store...
			// PS4 shares the same title_ids for physical and digital games, so no checks here
			if(!isPs4 && !titleId.startsWith("NP"))
				continue;

			while(true){
				// We don't filter by platform because entries appear not to have platform info
				const response = await fetchNoCors('https://api.serialstation.com/v1/store/products?' + new URLSearchParams({
					top_category: 'GAME',
					title_id_search: titleId
				}).toString(), parameters);

				if(response.ok){
					let products: SerialStationStoreProducts = await response.json();

					yield [titleId, products.items];
					break;
				}
				else if (response.status === 429)
					await this.throttle(() => Promise.resolve); // Wait and retry
				else
					break;
			}
		}
	}
}