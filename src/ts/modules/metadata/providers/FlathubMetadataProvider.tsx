import type { MetadataData } from "../../../Interfaces";
import Logger from "../../../logger";
import { getAutoLanguageOptions, getCurrentLanguage, getLanguageTitle, isValidLanguage, t, type Language } from "../../../useTranslations";
import { fetchNoCorsLegacyTimeout, getAppDetails, stripHtml, toasterToast } from "../../../util";
import { SiFlatpak } from "react-icons/si";
import { fetchNoCors } from "@decky/api";
import type { ProviderCache, ProviderConfig } from "../../Provider";
import { removeAfterAndIncluding, removeBeforeAndIncluding } from "../../GamesDBResult";
import { MetadataProvider } from "../MetadataProvider";
import { DialogControlsSection, DialogControlsSectionHeader, Field, Dropdown } from "@decky/ui";
import { useState } from "react";
import { useMetaDeckState } from "../../../MetaDeckState";
import { getLaunchCommand, getShortcutCategories } from "../../../shortcuts";

export interface FlathubMetadataProviderConfig extends ProviderConfig<"flatpak">{
	// https://flathub.org/en/languages
	language: string | null; // null will try to guess or fallback to english
}

export interface FlathubMetadataProviderCache extends ProviderCache{

}

type Appstream = {
	id?: string;
	categories?: string[]; // freedesktop.org categories: "Game", "ActionGame", "Network"...
	name?: string;
	summary?: string;
	description?: string; // AppStream markup: <p>, <ul>/<ol>, <li>, <em>, <code>
	developer_name?: string;
	developer?: { name?: string };
};

// Inspired by: https://github.com/Schrofingerbib/MetaDeck/blob/542efb0fab6959fcb986284d580e5264f8b61391/src/ts/modules/metadata/providers/FlathubMetadataProvider.tsx
export class FlathubMetadataProvider extends MetadataProvider<"flathub">{
	identifier = "flathub" as const;
	title = t("providerMetadataFlathub");

	logger: Logger = new Logger(this.identifier);

	private languages: string[] = [];

	override get isValid(): boolean {
		return super.isValid && this.languages.length > 0;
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
			void this.clearModuleProviderCache();
	}

	private getDefaultLanguage(){
		let lang = getCurrentLanguage();
		
		// Try matching the language
		if(this.languages.includes(lang))
			return lang;

		// Try matching specific cases 
		if(lang === "es419"){
			if(this.languages.includes("es"))
				return "es";
		}
		else if(lang === "ptBr"){
			if(this.languages.includes("pt-BR"))
				return "pt-BR";
			else if(this.languages.includes("pt"))
				return "pt";
		}
		else if(lang === "zhCn"){
			if(this.languages.includes("zh-Hans"))
				return "zh-Hans";
			else if(this.languages.includes("zh-Hant"))
				return "zh-Hant";
		}
		else if(lang === "zhTw"){
			if(this.languages.includes("zh-Hant"))
				return "zh-Hant";
			else if(this.languages.includes("zh-Hans"))
				return "zh-Hans";
		}

		// Default to english or the first
		if(this.languages.includes("en"))
			return "en";
		else if(this.languages.includes("en-GB"))
			return "en-GB";
		else{
			let language = this.languages.find(l => l.startsWith("en-"))!;
			if(language)
				return language;
			else
				return this.languages[0];
		}
	}

	override async mount(): Promise<void> {
		// Retrieve available languages
		let response = await fetchNoCors("https://flathub.org/en/languages");
		if(!response.ok){
			toasterToast(t("initError"), this);

			this.logger.error("Error while retrieving language list");
			return;
		}

		let body = removeAfterAndIncluding("<ul" + removeBeforeAndIncluding(await response.text(), '<ul'), '</ul>') + "</ul>";

		const parser = new DOMParser();
		const doc = parser.parseFromString(body, "text/html");

		this.logger.debug("Retrieved languages", doc.body);

		this.languages = [];
		if(!doc.body.firstElementChild){
			toasterToast(t("initError"), this);

			this.logger.error("Error while retrieving language list");
			return;
		}

		for(let rowNode of doc.body.firstElementChild!.children){
			if(rowNode.nodeName !== 'LI')
				continue;

			let a = rowNode.firstElementChild as HTMLAnchorElement;
			if(a?.nodeName !== 'A')
				continue;
			
			// /en
			this.languages.push(a.getAttribute("href")!.split('/')[1]);
		}

		this.logger.debug("Languages", this.languages);
	}

	override async provide(appId: number): Promise<MetadataData | undefined>{
		const resolved = await this.resolve(appId);
		if(!resolved)
			return undefined;

		const response = await fetchNoCorsLegacyTimeout("https://flathub.org/api/v2/appstream/" + resolved + "?locale=" + this.language);
		if (!response.ok)
			return undefined;

		const details = await getAppDetails(appId);
		if (!details)
			return undefined;
		const launchCommand = getLaunchCommand(details);

		const app: Appstream = await response.json();
		const developer = app.developer_name || app.developer?.name;

		return {
			id: appId,
			title: app.name || '',

			description: (app.description ? stripHtml(app.description) : app.summary) || t("noDescription"),
			//snippet: app.summary || undefined, // DEV: summary is way too short...
			matches_user_language: true, // We cannot verify if the returned locale matches so we assume it does

			// Flathub has no publisher: the developer publishes the app
			developers: developer ? [{ name: developer, url: "" }] : [],
			// Flathub only keeps the latest releases: no release date rather than a wrong one
			store_categories: getShortcutCategories(launchCommand)
		};
	}

	override icon = <SiFlatpak/>;

	override settingsComponent = () => {
		const { loadingData } = useMetaDeckState();
		const [language, setLanguage] = useState(this.config.language);

		const languageTitle = (language: string) => {
			// getDefaultLanguage can return undefined if no language was loaded
			if(!language)
				return '';

			let [lang, _]: [Language, string] = language.split('-') as any;
			let finalLanguage: Language;
			if(language === "en-GB")
				finalLanguage = "en";
			else if(language === "pt-BR")
				finalLanguage = "ptBr";
			else if(language === "zh-Hans")
				finalLanguage = "zhCn";
			else if(language === "zh-Hant")
				finalLanguage = "zhTw";
			else
				finalLanguage = lang;

			return (isValidLanguage(finalLanguage) ? getLanguageTitle(finalLanguage) : finalLanguage) +
				(language === 'en' || language === 'en-GB' ? ` (${(language === 'en-GB' ? 'GB' : 'US')})` : "");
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
						}} />
				</Field>
			</DialogControlsSection>
		);
	}
}