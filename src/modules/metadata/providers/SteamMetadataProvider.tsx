// https://blog.hloth.dev/moreofme/#reverse-engineering-steams-secret-apis

import { DialogControlsSection, DialogControlsSectionHeader, Dropdown, Field, SliderField } from "@decky/ui";
import { useState } from "react";
import { StoreCategory, type MetadataData } from "../../../Interfaces";
import Logger from "../../../logger";
import { getAutoLanguageOptions, getCurrentLanguage, getLanguageTitle, isValidLanguage, t, type Language } from "../../../useTranslations";
import React from "react";
import { useMetaDeckState } from "../../../MetaDeckState";
import { IdOverrideComponent } from "../../../components/IdOverrideComponent";
import { type FuzzySearchMetadataProviderConfig, type FuzzySearchMetadataProviderCache, FuzzySearchMetadataProvider } from "./FuzzySearchMetadataProvider";
import type { AppDetailsResponse } from "type-steamapi";
import { FaSteam } from "react-icons/fa";
import { fetchNoCorsLegacyTimeout, toasterToast } from "../../../util";
import { fetchNoCors } from "@decky/api";
import { removeAfterAndIncluding, removeBeforeAndIncluding } from "../../GamesDBResult";

export interface SteamMetadataProviderConfig extends FuzzySearchMetadataProviderConfig{
	// https://partner.steamgames.com/doc/store/localization/languages?l=english (API language code)
	language: string | null; // null will try to guess or fallback to english
}

export interface SteamMetadataProviderCache extends FuzzySearchMetadataProviderCache{
	
}

export class SteamMetadataProvider extends FuzzySearchMetadataProvider<"steam">{
	identifier = "steam" as const;
	title = t("providerMetadataSteam");

	logger: Logger = new Logger(this.identifier);

	languages: Partial<Record<Language, string>> = {};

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
			void this.clearModuleProviderCache();
	}

	private getDefaultLanguage(): Language{
		let lang = getCurrentLanguage();
		
		// Try matching the language
		if(this.languages[lang])
			return lang;

		// Default to english or the first
		if(this.languages['en'])
			return "en";
		else
			return Object.keys(this.languages)[0] as any;
	}

	override async mount(): Promise<void> {
		// Retrieve available languages
		let response = await fetchNoCors("https://partner.steamgames.com/doc/store/localization/languages?l=english");
		if(!response.ok){
			toasterToast(t("initError"), this);

			this.logger.error("Error while retrieving language list");
			return;
		}

		// Languages table data (cannot parse just rows as it is invalid HTML)
		let body = '<table>' + removeAfterAndIncluding(removeBeforeAndIncluding(removeBeforeAndIncluding(await response.text(), 'Full Platform Supported Languages</h2>'), '<table>'), '</table>') + '</table>';

		const parser = new DOMParser();
		const doc = parser.parseFromString(body, "text/html");

		this.languages = {};
		for(let tableNode of doc.body.firstElementChild!.children){
			if(tableNode.nodeName !== 'TBODY')
				continue;

			for(let rowNode of tableNode.children){
				if(rowNode.nodeName !== 'TR')
					continue;

				let apiLanguageCode = ''; // english
				let webApiLanguageCode = ''; // en
				let i = 0;
				for(let colNode of rowNode.children){
					if(colNode.nodeName !== 'TD')
						continue;

					if(i === 2)
						apiLanguageCode = colNode.textContent?.trim() ?? '';
					else if(i === 3)
						webApiLanguageCode = colNode.textContent?.trim() ?? '';
					i++;
				}

				if(apiLanguageCode && webApiLanguageCode){
					// Same as getCurrentLanguage()
					let language = webApiLanguageCode.toLowerCase().replace(
						/-(.)/g,
						(_, letter) => letter.toUpperCase()) as Language;
					
					this.languages[language] = apiLanguageCode;
				}
			}
		}

		this.logger.debug("Languages", this.languages);
	}

	override test(appId: number): Promise<boolean> {
		if(!Object.keys(this.languages).length)
			return Promise.resolve(false);
		else
			return super.test(appId);
	}

	protected async search(title: string): Promise<MetadataData[]>{
		if(!Object.keys(this.languages).length)
			return [];

		// Basic fetchNoCors is buggy AF and the encoded JSON doesn't play well
		// (it throws when we have titles containing HTTP not encoded chars),
		// so we use legacy here...
		const response = (await fetchNoCorsLegacyTimeout("https://api.steampowered.com/IStoreQueryService/SearchSuggestions/v1/?input_json=" +
			encodeURIComponent(JSON.stringify({
				search_term: title,
				max_results: 5, // Will filter them by distance
				context:{
					"language": this.language,
					"country_code": "US", // Should not be needed
					"steam_realm": "1"
				},
				filters:{
					type_filters: { include_games: true }
				},
				data_request:{
					include_basic_info: true,
					include_release: true
				}
			}))));
		if (response.ok){
			let games: {
				response?: {
					store_items?: {
						id: number;
						name: string;
						categories?: {
							supported_player_categoryids?: number[];
							feature_categoryids?: number[];
							controller_categoryids?: number[];
						};
						basic_info?: {
							short_description?: string;
							publishers?: {
								name: string;
							}[];
							developers?: {
								name: string;
							}[];
						};
						release?: {
							steam_release_date?: number;
							original_release_date?: number; // May be 0
						};
					}[];
				};
			} = await response.json();
			if(!games.response?.store_items?.length)
				return [];

			return games.response.store_items.map(i => {
				let release = i.release?.original_release_date || i.release?.steam_release_date || undefined;

				return {
					id: i.id,
					title: i.name,

					description: i.basic_info?.short_description || t("noDescription"),
					matches_user_language: true,

					rating: undefined, // DEV: maybe retrieve from full page in enrich?
					release_date: release ? new Date(release * 1000).toISOString() : undefined,
					developers: i.basic_info?.developers?.map(d => ({ name: d.name, url: '' })),
					publishers: i.basic_info?.publishers?.map(p => ({ name: p.name, url: '' })),
					store_categories: (i.categories?.supported_player_categoryids ?? [])
						.concat(i.categories?.feature_categoryids ?? [])
						.concat(i.categories?.controller_categoryids ?? [])
						.filter(c => StoreCategory[c])
						.map(c => StoreCategory[StoreCategory[c] as any] as unknown as StoreCategory)
				};
			});
		}
		else if (response.status === 429)
			return this.throttle(() => this.search(title));
		else if (response.status >= 500)
			return [];
		else
			throw Error(`Could not find metadata for "${title}": \n${(await response.text())}`);
	}

	override icon = <FaSteam/>;

	override settingsComponent = () => {
		const { loadingData } = useMetaDeckState();
		const [language, setLanguage] = useState(this.config.language);
		const [fuzziness, setFuzziness] = useState(this.fuzziness);
		const [overrides, setOverrides] = useState(this.overrides);

		const languageTitle = (language: Language) => {
			// getDefaultLanguage can return undefined if no language was loaded
			if(!language)
				return '';
			else if(isValidLanguage(language))
				return getLanguageTitle(language);
			else
				return language;
		};

		return (
			<>
				<DialogControlsSection>
					<DialogControlsSectionHeader>{t("settings")}</DialogControlsSectionHeader>
					<Field
						label={t("language")}
						childrenContainerWidth={'fixed'}>
						<Dropdown
							rgOptions={getAutoLanguageOptions(languageTitle(this.getDefaultLanguage()))
							.concat(Object.entries(this.languages)
								.map(([lang, id]) => ({ data: id, label: languageTitle(lang as Language) }))
								.sort((a, b) => a.label.localeCompare(b.label)))}
							selectedOption={language}
							disabled={loadingData.loading}
							onChange={(newVal) => {
								setLanguage(newVal.data);
								this.language = newVal.data;
							}} />
					</Field>
				</DialogControlsSection>

				<DialogControlsSection>
					<DialogControlsSectionHeader>{t("settingsFuzzySearch")}</DialogControlsSectionHeader>
					<Field
						label={t("fuzziness")}
						description={
							<SliderField
								value={fuzziness}
								disabled={loadingData.loading}
								min={0}
								max={20}
								step={1}
								showValue={true}
								resetValue={5}
								editableValue={true}
								validValues={'steps'}
								onChange={(value) => {
									setFuzziness(value);
									this.fuzziness = value;
								}}
							/>
						} />
					<IdOverrideComponent
						source={this}
						value={overrides}
						disabled={loadingData.loading}
						onChange={(value) => {
							let oldValue = this.overrides;
							setOverrides(value);
							this.overrides = value;
							void this.onOverridesChange(oldValue, value);
						}}
						resultsForApp={(appId) => this.throttle(() => this.getAllMetadataForGame(appId))}
						defaultResults={(results, appId) => this.pickDefaultEntry(results, appId)} />
				</DialogControlsSection>
			</>
		)
	}

	// Missing release_date
	public async getAppMetadata(appId: number): Promise<MetadataData | undefined>{
		if(!Object.keys(this.languages).length)
			return undefined;

		// Currency code is required otherwise some entries are not returned successfully for some languages...
		let response = await fetchNoCorsLegacyTimeout(
			"https://store.steampowered.com/api/appdetails?appids={0}&l={1}&cc=EUR"
				.replace("{0}", appId.toString())
				.replace("{1}", this.language));
		if (!response.ok)
			return undefined;

		const result: Record<string, AppDetailsResponse> = await response.json();
		if(!result || Object.values(result).length !== 1)
			return undefined;
		
		let game = Object.values(result)[0];
		if(!game.success)
			return undefined;
		
		return {
			id: game.data.steam_appid,
			title: game.data.name,

			description: game.data.short_description || t("noDescription"),
			matches_user_language: true,

			rating: game.data.metacritic?.score,
			release_date: undefined, // Cannot parse
			developers: game.data.developers.map(d => ({name: d, url: ""})),
			publishers: game.data.publishers.map(p => ({name: p, url: ""})),
			store_categories: game.data.categories
				.filter(c => StoreCategory[c.id])
				.map(c => StoreCategory[StoreCategory[c.id] as any] as unknown as StoreCategory)
		};
	}
}