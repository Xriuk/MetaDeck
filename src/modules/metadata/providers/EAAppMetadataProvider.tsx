import { DialogControlsSection, DialogControlsSectionHeader, Field, Dropdown } from "@decky/ui";
import React, { useState } from "react";
import { SiEa } from "react-icons/si";
import { useMetaDeckState } from "../../../MetaDeckState";
import { getAutoLanguageOptions, getCurrentLanguage, getLanguageTitle, isValidLanguage, t, type Language } from "../../../useTranslations";
import { distanceWithLimit, getAppDetails } from "../../../util";
import { EAAppAchievementsProvider, eaLocales, graphQlUrl } from "../../achievements/providers/EAAppAchievementsProvider";
import type { ProviderCache, ProviderConfig } from "../../Provider";
import { MetadataProvider } from "../MetadataProvider";
import { inheritSettings, StoreCategory, type MetadataData } from "../../../Interfaces";
import { getLaunchCommand, getShortcutCategories } from "../../../shortcuts";
import { IdOverrideComponent } from "../../../components/IdOverrideComponent";
import { distance } from "fastest-levenshtein";

export interface EAAppMetadataProviderConfig extends ProviderConfig<'ea_gameslug_nsl'>{
	locale: typeof eaLocales[number] | null; // "en", "it", ... null will try to guess or fallback to english
}

export interface EAAppMetadataProviderCache extends ProviderCache{

}

export class EAAppMetadataProvider extends MetadataProvider<'eaapp'>{
	identifier = "eaapp" as const;
	title = t("providerAchievementsEAApp");

	get eaProvider(): EAAppAchievementsProvider{
		return this.state.modules.achievements.providers.find(p => p instanceof EAAppAchievementsProvider)!;
	}

	get locale(): typeof eaLocales[number]{
		return this.config.locale
			?? this.getDefaultLocale();
	}

	set locale(locale: typeof eaLocales[number] | null){
		let current = this.locale;
		this.config.locale = locale as any;
		void this.saveConfig();

		if(current != this.locale)
			void this.clearModuleProviderCache();
	}

	protected getDefaultLocale(): typeof eaLocales[number]{
		let lang = getCurrentLanguage();
		
		// Try matching the full language
		if(eaLocales.includes(lang as any))
			return lang as any;

		// Try matching specific cases 
		if(lang === "es419")
			return "es-mx";
		else if(lang === "pt" || lang === "ptBr")
			return "pt-br";
		else if(lang === "zhCn")
			return "zh-hans";
		else if(lang === "zhTw")
			return "zh-hant";

		// Default to english
		return "en";
	}

	override async provide(appId: number): Promise<MetadataData | undefined> {
		const details = await getAppDetails(appId);
		if (!details)
			return undefined;

		let gameSlug = await this.resolve(appId);
		if(!gameSlug)
			return undefined;

		let response = await this.eaProvider.sendRequest(graphQlUrl + '?' + new URLSearchParams({
			operationName: 'FullGameOverview',
			variables: `{"locale":"${this.locale}","gameId":"${gameSlug}"}`,
			// When will this change?
			extensions: '{"persistedQuery":{"version":1,"sha256Hash":"f48cbb17ac6be280dff7d29231e22718ec3b30be51bef0db4424b0d4801628eb"}}'
		}).toString(), 'GET');
		if(!response.ok)
			return undefined;

		const cats = getShortcutCategories(getLaunchCommand(details));
		cats.push(StoreCategory.SinglePlayer);

		let game: {
			data: {
				game: {
					id: string;
					title: string;
					shortDescription?: string;
					releaseDate?: string;
					publisher?: {
						name: string;
					};
					studio?: {
						name: string;
					};
				};
			};
		} = await response.json();

		return {
			id: game.data.game.id,
			title: game.data.game.title,

			description: game.data.game.shortDescription || t("noDescription"),
			matches_user_language: true,

			release_date: game.data.game.releaseDate, // Already ISO (DateOnly)
			developers: game.data.game.studio ? [ { name: game.data.game.studio.name, url: "" } ] : undefined,
			publishers: game.data.game.publisher ? [ { name: game.data.game.publisher.name, url: "" } ] : undefined,
			store_categories: cats
		};
	}

	override icon = <SiEa/>;

	override settingsComponent = () => {
		const { loadingData } = useMetaDeckState();
		const [locale, setLocale] = useState(this.config.locale);
		const [overrides, setOverrides] = useState(this.resolvers[0].overrides);

		const languageTitle = (language: typeof eaLocales[number]) => {
			let finalLanguage: Language;
			if(language === 'es-mx')
				finalLanguage = "es419";
			else if(language === 'pt-br')
				finalLanguage = "ptBr";
			else if(language === 'zh-hans')
				finalLanguage = 'zhCn';
			else if(language === 'zh-hant')
				finalLanguage = 'zhTw';
			else
				finalLanguage = language as any;

			return (isValidLanguage(finalLanguage) ? getLanguageTitle(finalLanguage) : finalLanguage);
		};

		return (
			<>
				{inheritSettings(this.eaProvider, { inherited: true })()}

				<DialogControlsSection>
					<DialogControlsSectionHeader>{t("settings")}</DialogControlsSectionHeader>
					<Field
						label={t("language")}
						childrenContainerWidth={'fixed'}>
						<Dropdown
							rgOptions={getAutoLanguageOptions(languageTitle(this.getDefaultLocale()))
								.concat(eaLocales
									.map(lang => ({ data: lang, label: languageTitle(lang as any) }))
									.sort((a, b) => a.label.localeCompare(b.label)))}
							selectedOption={locale}
							disabled={loadingData.loading}
							onChange={(newVal) => {
								setLocale(newVal.data);
								this.locale = newVal.data;
							}} />
					</Field>
				</DialogControlsSection>

				<DialogControlsSection>
					<DialogControlsSectionHeader>{t("settingsOverrides")}</DialogControlsSectionHeader>
					<IdOverrideComponent
						source={this}
						value={overrides}
						disabled={loadingData.loading}
						onChange={(value) => {
							let oldValue = this.resolvers[0].overrides;
							setOverrides(value);
							this.resolvers[0].overrides = value;
							void this.onOverridesChange(oldValue, value);
						}}
						resultsForApp={(appId) => {
							let appDisplayName = appStore.GetAppOverviewByAppID(appId)?.display_name ?? '';
							const closest_names = distanceWithLimit(10, appDisplayName, this.resolvers[0].eaResolver.ownedGameProducts.map(p => p.name!).filter(n => n));
							appDisplayName = appDisplayName.toLowerCase(); // Lowercase for efficiency
							return Promise.resolve(this.resolvers[0].eaResolver.ownedGameProducts
								.filter(p => p.name && closest_names.includes(p.name) && p.slug)
								.sort((a, b) => distance(appDisplayName, a.name!.toLowerCase()) - distance(appDisplayName, b.name!.toLowerCase()))
								.slice(0, 5)
								.map(p => ({
									title: p.name ?? '<unknown>',
									id: p.slug!
								})));
						}} />
				</DialogControlsSection>
			</>
		);
	}
}