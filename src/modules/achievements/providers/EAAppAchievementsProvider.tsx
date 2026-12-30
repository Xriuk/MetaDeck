import { DialogButton, DialogControlsSection, DialogControlsSectionHeader, Dropdown, Field, TextField } from "@decky/ui";
import { AchievementsProvider } from "../AchievementsProvider";
import React, { useState } from "react";
import { Markdown } from "../../../components/Markdown";
import { getAutoLanguageOptions, getCurrentLanguage, getLanguageTitle, isValidLanguage, t, type Language } from "../../../useTranslations";
import { copyToClipboard, distanceWithLimit, fetchNoCorsLegacyTimeout, toasterToast } from "../../../util";
import { SiEa } from "react-icons/si";
import { useMetaDeckState } from "../../../MetaDeckState";
import type { ProviderCache, ProviderConfig } from "../../Provider";
import Logger from "../../../logger";
import type { AchievementsData, ID } from "../../../Interfaces";
import { RAWGMetadataProvider } from "../../metadata/providers/RAWGMetadataProvider";
import { call } from "@decky/api";
import { cloneDeep } from "lodash-es";
import { IdOverrideComponent } from "../../../components/IdOverrideComponent";
import { distance } from "fastest-levenshtein";

const tokenUrl = "https://accounts.ea.com/connect/auth?client_id=ORIGIN_JS_SDK&response_type=token&display=junoWeb/login&redirect_uri=nucleus:rest";
export const graphQlUrl = "https://service-aggregation-layer.juno.ea.com/graphql";

type EAAuthResponse = {
	expires_in: number,
	token_type: "Bearer",
	access_token: string
};

type EAIdentityResponse = {
	data: {
		me: {
			player: {
				psd: string;
				displayName: string;
			}
		}
	}
};

export const eaLocales = [
	'de',
	'en',
	'es-mx',
	'es',
	'fr',
	'it',
	'pl',
	'pt-br',
	'ru',
	'th',
	'ko',
	'zh-hant',
	'zh-hans',
	'ja',
	'tr',
	'id',
	'fil', // Filipino
	'vi',
	'ms'
] as const;

export interface EAAppAchievementsProviderConfig extends ProviderConfig<'ea_offerid_nsl'>{
	nx_mpcid_cookie: string; // _nx_mpcid: Unique guid, doesn't change after login
	sid_cookie: string; // sid: Refreshes everytime

	locale: typeof eaLocales[number] | null; // "en", "it", ... null will try to guess or fallback to english
}

export interface EAAppAchievementsProviderCache extends ProviderCache{
	info: Record<ID, Record<string, Record<string, {
		rarity?: number | null;
		icon?: string;
	}>>>; // Offer id: Achievement set id: Image url (208 or first, since achievement id changes between languages): rarity/icon
}

export class EAAppAchievementsProvider extends AchievementsProvider<'eaapp'>{
	identifier = "eaapp" as const;
	title = t("providerAchievementsEAApp");

	logger = new Logger(this.identifier);

	private _userPsd?: string;
	private _userDisplayName?: string;
	private _bearer?: string;
	private _bearerExpiration?: Date;

	get rawgProvider(): RAWGMetadataProvider{
		return this.state.modules.metadata.providers.find(p => p instanceof RAWGMetadataProvider)!;
	}

	override get isValid(): boolean {
		return super.isValid && !!this._bearer && !!this._userPsd;
	}

	get nxMpCidCookie(): string{
		return this.config.nx_mpcid_cookie;
	}

	set nxMpCidCookie(nx_mpcid_cookie: string){
		this.config.nx_mpcid_cookie = nx_mpcid_cookie;
		void this.saveConfig();
	}

	get sidCookie(): string{
		return this.config.sid_cookie;
	}

	set sidCookie(sid_cookie: string){
		this.config.sid_cookie = sid_cookie;
		void this.saveConfig();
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

	get info(){
		return this.cache.info;
	}

	public async sendRequest(url: string, method: string, body?: any, silent = false): Promise<Response>{
		// Refresh token if needed
		if(!this._bearer || (this._bearerExpiration && new Date() >= this._bearerExpiration))
			await this.refreshRefreshToken();

		if(!this._bearer)
			throw new Error("Missing EA token");

		// It seems that it hangs for some reason...
		let response = await fetchNoCorsLegacyTimeout(url, method, {
			headers: {
				'Authorization': `Bearer ${this._bearer}`,
				'Content-Type': 'application/json; charset=utf-8',
				// EA server hangs on aiohttp default user agent (Python/3.14 aiohttp/3.14.5), also on other non-browser ones...
				'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:162.0) Gecko/20100101 Firefox/162.0'
			},
			json: body
		}, 10); // Hard timeout
		if(response.status == 401 || response.status == 403){
			if(!silent){
				toasterToast(t("apiKeyError"), this);

				this.logger.debug('EA token error');
				this.nxMpCidCookie = "";
				this.sidCookie = "";
			}

			throw new Error("EA token error");
		}

		// Save new SID cookie if needed
		// Check needed to avoid loops in settings
		if(response.headers.getSetCookie().some(c => c.includes("sid="))){
			let newSid = response.headers.getSetCookie()
				.find(c => c.includes("sid="))!.split(';')
				.find(s => s.includes("sid="))!.split('=')[1].trim();

			if(newSid != this.sidCookie)
				this.sidCookie = newSid;
		}

		return response;
	}

	public sendGraphQLRequest(query: string, variables?: Record<string, any>, silent = false): Promise<Response>{
		return this.sendRequest(graphQlUrl, 'POST', variables ? {
			query,
			variables
		} : {
			query
		}, silent);
	}

	private async refreshRefreshToken(silent = false): Promise<void>{
		if(!this.nxMpCidCookie || !this.sidCookie)
			return;

		try{
			// Need to use legacy because it is not setting cookies
			const response = await fetchNoCorsLegacyTimeout(tokenUrl, 'GET', {
				headers: { 'Cookie': `_nx_mpcid=${this.nxMpCidCookie};sid=${this.sidCookie}` }
			});
			if(!response.ok)
				throw new Error();

			const body: EAAuthResponse = await response.json();
			
			this._bearer = body.access_token;
			this._bearerExpiration = new Date();
			this._bearerExpiration.setSeconds(this._bearerExpiration.getSeconds() + body.expires_in - 10);

			// Retrieve user (shouldn't refresh)
			let identity = await this.sendGraphQLRequest(
`query {
	me {
		player {
			psd
			displayName
		}
	}
}`, undefined, silent);
			if(!identity.ok)
				throw new Error();
			
			let identityResponse: EAIdentityResponse = await identity.json();
			this._userPsd = identityResponse.data.me.player.psd;
			this._userDisplayName = identityResponse.data.me.player.displayName;
		}
		catch{
			if(!silent){
				toasterToast(t("apiKeyError"), this);

				this.nxMpCidCookie = "";
				this.sidCookie = "";

				this._bearer = undefined;
				this._bearerExpiration = undefined;
			}
		}
	}

	private async getAchievements(offerId: ID, locale: typeof eaLocales[number]){
		let response = await this.sendRequest(graphQlUrl + '?' + new URLSearchParams({
			operationName: 'ownedGameAchievements',
			variables: `{"showHidden":true,"offerId":"${offerId.toString().replace(/"/g, "\"")}","playerPsd":"${this._userPsd}","locale":"${locale}"}`,
			// When will this change?
			extensions: '{"persistedQuery":{"version":1,"sha256Hash":"aaf7932f6324d96ea026751365825bb4605776ed6023f29cb1e620477691b727"}}'
		}).toString(), 'GET');
		if(!response.ok)
			return undefined;

		let achievementSets: {
			data: {
				achievements: {
					id: string;
					achievements: {
						id: string;
						name: string;
						description: string;
						awardCount: number;
						date: string;
						isHidden: boolean;
						images: {
							path: string;
						}[];
					}[];
				}[];
			};
		} = await response.json();
		if(!achievementSets.data.achievements?.length)
			return undefined;

		return achievementSets;
	}

	// Matching by image instead of id because achievement id is different by language
	private getImage(achievement: NonNullable<Awaited<ReturnType<typeof this.getAchievements>>>['data']['achievements'][number]['achievements'][number]){
		return achievement.images.find(i => i.path.endsWith("-208.png"))?.path
			?? achievement.images[achievement.images.length-1].path;
	}

	override mount(){
		return this.refreshRefreshToken();
	}

	override async provide(appId: number): Promise<AchievementsData | undefined> {
		let offerId = await this.resolve(appId);
		if(!offerId)
			return undefined;

		let achievementSets = await this.getAchievements(offerId, this.locale);
		if(!achievementSets)
			return undefined;

		// Retrieve and cache rarity,
		// Also if we have RAWG we retrieve achievements icons to save on data size instead of using base 64
		// Because EA achievement urls are under CORS...
		let achievementsInfo: (typeof this.info)[ID];
		if(this.info[offerId])
			achievementsInfo = cloneDeep(this.info[offerId]);
		else{
			achievementsInfo = {};

			if(this.rawgProvider.isValid){
				const rawgAchievements = await this.rawgProvider.getAchievementsForGame(appId);

				// If we have achievements we'll need to match them with local ones, but we need english titles
				if(rawgAchievements?.length){
					let achievementsNames: Record<string, [string, string]> = {}; // { English name: [Achievement set id, achievement image] }
					if(this.locale === "en"){
						for(let set of achievementSets.data.achievements){
							for(let achievement of set.achievements){
								achievementsNames[achievement.name] = [set.id, this.getImage(achievement)];
							}
						}
					}
					else{
						let englishAchievementSets = await this.getAchievements(offerId, "en");
						if(englishAchievementSets){
							for(let set of englishAchievementSets.data.achievements){
								for(let achievement of set.achievements){
									achievementsNames[achievement.name] = [set.id, this.getImage(achievement)];
								}
							}
						}
					}

					if(Object.keys(achievementsNames).length){
						this.logger.debug("Matching RAWG achievements with names", rawgAchievements, achievementsNames);
						for(let achievement of rawgAchievements){
							let result = achievementsNames[achievement.name];
							if(!result)
								continue;

							if(achievement.percent){
								achievementsInfo[result[0]] ??= {};
								achievementsInfo[result[0]][result[1]] ??= {};
								achievementsInfo[result[0]][result[1]].rarity = parseFloat(achievement.percent);
							}

							// Skip images not hosted on RAWG
							if(achievement.image?.includes("rawg.io")){
								achievementsInfo[result[0]] ??= {};
								achievementsInfo[result[0]][result[1]] ??= {};
								achievementsInfo[result[0]][result[1]].icon = achievement.image;
							}
						}
					}
				}
			}

			this.info[offerId] = cloneDeep(achievementsInfo);
		}

		// Retrieve achievements icons if needed
		for(let set of achievementSets.data.achievements){
			for(let achievement of set.achievements){
				let image = this.getImage(achievement);

				if(!achievementsInfo?.[set.id]?.[image]?.icon && achievement.images.length){
					achievementsInfo ??= {};
					achievementsInfo[set.id] ??= {};
					achievementsInfo[set.id][image] ??= {};
					achievementsInfo[set.id][image].icon = await call<[string], string>("get_base64_png", this.getImage(achievement));
				}
			}
		}

		return {
			title: '',
			id: offerId,

			groups: achievementSets.data.achievements.map(set => ({
				name: achievementSets.data.achievements.length > 1 ? set.id : '',
				achievements: set.achievements.map(a => {
					let image = this.getImage(a);

					return {
						bAchieved: a.awardCount > 0,
						bHidden: a.isHidden,
						flAchieved: achievementsInfo?.[set.id]?.[image]?.rarity ?? 0,
						rtUnlocked: a.awardCount > 0 && a.date ? Math.floor(Date.parse(a.date) / 1000) : 0,
						strDescription: a.description,
						strID: a.id,
						strImage: achievementsInfo?.[set.id]?.[image]?.icon ?? '', 
						strName: a.name
					};
				})
			}))
		};
	}

	override icon = <SiEa/>;

	override settingsComponent = (props?: { inherited?: boolean }) => {
		const { loadingData } = useMetaDeckState();
		const [nxMpCidCookie, setNxMpCidCookie] = useState(this.nxMpCidCookie);
		const [sidCookie, setSidCookie] = useState(this.sidCookie);
		const [userDisplayName, setUserDisplayName] = useState(this._userDisplayName);
		const [locale, setLocale] = useState(this.config.locale);
		const [overrides, setOverrides] = useState(this.resolvers[0].overrides);

		const authUrl = "https://accounts.ea.com/connect/auth?client_id=DX_DROP_JS_WEB_APP&response_type=token&display=junoWeb/login&redirect_uri=https://www.ea.com/";
		const homeUrl = "https://www.ea.com";
		const devUrl = "https://developer.mozilla.org/en-US/docs/Learn_web_development/Howto/Tools_and_setup/What_are_browser_developer_tools#how_to_open_the_devtools_in_your_browser";

		const refresh = async () => {
			if(this._bearer && this._bearerExpiration && new Date() < this._bearerExpiration)
				return;

			await this.refreshRefreshToken(true);

			// Check needed to avoid loops
			if(this.sidCookie !== sidCookie)
				setSidCookie(this.sidCookie);
			if(this._userDisplayName !== userDisplayName)
				setUserDisplayName(this._userDisplayName);
		};
		void refresh();

		const markdown = t("eaAppCookieInstructions")
			.replace("{eaUrl}", `[accounts.ea.com](${authUrl})`)
			.replace("{homeUrl}", `[ea.com](${homeUrl})`)
			.replace("{devUrl}", `[developer.mozilla.org](${devUrl})`);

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
				<DialogControlsSection>
					{
						!props?.inherited && <DialogControlsSectionHeader>{t("settings")}</DialogControlsSectionHeader>
					}
					<Field
						label={t("eaAppCookie").replace("{name}", "_nx_mpcid")}
						description={
							<TextField
								value={nxMpCidCookie}
								disabled={loadingData.loading}
								onChange={(event) => {
									setNxMpCidCookie(event.target.value);
									this.nxMpCidCookie = event.target.value;
									this._bearer = undefined;
									this._bearerExpiration = undefined;
									
									if(this.nxMpCidCookie.length > 30 && this.sidCookie.length > 50)
										void refresh();
								}}/>
						} />
					<Field
						label={t("eaAppCookie").replace("{name}", "sid")}
						description={
							<>
								<TextField
									value={sidCookie}
									disabled={loadingData.loading}
									onChange={(event) => {
										setSidCookie(event.target.value);
										this.sidCookie = event.target.value;
										this._bearer = undefined;
										this._bearerExpiration = undefined;
										
										if(this.nxMpCidCookie.length > 30 && this.sidCookie.length > 50)
											void refresh();
									}}/>
								{
									(!!userDisplayName) && <Field
										label={t("detectedUser")}
										description={userDisplayName}/>
								}
							</>
						} />
					<Field description={<Markdown>{markdown}</Markdown>}>
						<DialogButton
							onClick={() => void copyToClipboard(authUrl)}>
							{t("copyAuthUrl")}
						</DialogButton>
						<DialogButton
							onClick={() => void copyToClipboard(homeUrl)}>
							{t("copyHomeUrl")}
						</DialogButton>
					</Field>
					{
						!props?.inherited && <Field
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
					}
				</DialogControlsSection>

				{
					!props?.inherited && <DialogControlsSection>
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
								const closest_names = distanceWithLimit(10, appDisplayName, this.resolvers[0].ownedGameProducts.map(p => p.name!).filter(n => n));
								appDisplayName = appDisplayName.toLowerCase(); // Lowercase for efficiency
								return Promise.resolve(this.resolvers[0].ownedGameProducts
									.filter(p => p.name && closest_names.includes(p.name))
									.sort((a, b) => distance(appDisplayName, a.name!.toLowerCase()) - distance(appDisplayName, b.name!.toLowerCase()))
									.slice(0, 5)
									.map(p => ({
										title: p.name ?? '<unknown>',
										id: p.offerId
									})));
							}} />
					</DialogControlsSection>
				}
			</>
		);
	};
}