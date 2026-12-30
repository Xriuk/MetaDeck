import { SiRockstargames } from "react-icons/si";
import type { AchievementsData, ID } from "../../../Interfaces";
import Logger from "../../../logger";
import { getAutoLanguageOptions, getCurrentLanguage, getLanguageTitle, isValidLanguage, t, type Language } from "../../../useTranslations";
import { FuzzySearchAchievementsProvider, type FuzzySearchAchievementsProviderCache, type FuzzySearchAchievementsProviderConfig } from "./FuzzySearchAchievementsProvider";
import { fetchNoCors } from "@decky/api";
import { copyToClipboard, distanceWithLimit, fetchNoCorsLegacyTimeout, getAppDetails, toasterToast } from "../../../util";
import { distance } from "fastest-levenshtein";
import { RAWGMetadataProvider } from "../../metadata/providers/RAWGMetadataProvider";
import { useState } from "react";
import { useMetaDeckState } from "../../../MetaDeckState";
import { DialogControlsSection, DialogControlsSectionHeader, Field, TextField, DialogButton, Dropdown, SliderField, Toggle } from "@decky/ui";
import React from "react";
import { Markdown } from "../../../components/Markdown";
import { IdOverrideComponent } from "../../../components/IdOverrideComponent";
import { getLaunchCommand, isNSLGame, isRockstarLauncherGame } from "../../../shortcuts";

// Taken from https://www.rockstargames.com
const rockstarLanguages = [
	'en-US',
	'de-DE',
	'es-ES',
	'es-MX',
	'fr-FR',

	'it-IT',
	'ja-JP',
	'ko-KR',
	'pl-PL',
	'pt-BR',

	'ru-RU',
	'zh-TW',
	'zh-CN'
] as const;

export interface RockstarLauncherAchievementsProviderConfig extends FuzzySearchAchievementsProviderConfig{
	rsso_nzbk90j8nn_cookie: string; // rsso-nzbk90j8nn
	rmt_cookie: string; // RMT
	fingerprint: string;
	language: typeof rockstarLanguages[number] | null; // en-US, it-IT, ... null will try to guess or fallback to english

	points: boolean;
	description_howto: boolean | null; // null: show howTo/description, true: show howTo, false: show description
}

export interface RockstarLauncherAchievementsProviderCache extends FuzzySearchAchievementsProviderCache{
	accomplishments: Record<number, {
		id: number;
		name: string;
		description: string;
		howTo?: string;
		imageUri?: string;
		visible: boolean;
		points?: number;
		rarity: number | null;
	}[]>;
}

export class RockstarLauncherAchievementsProvider extends FuzzySearchAchievementsProvider<"rockstar">{
	identifier = "rockstar" as const;
	title = t("providerAchievementsRockstar");

	logger: Logger = new Logger(this.identifier);

	private _games: {
		titleId: string;
		rosTitleId: number;
		friendlyName: string;
	}[] = [];

	private _userId?: number;
	private _userDisplayName?: string;
	private _bearer?: string;
	private _bearerExpiration?: Date;

	get rawgProvider(): RAWGMetadataProvider{
		return this.state.modules.metadata.providers.find(p => p instanceof RAWGMetadataProvider)!;
	}

	override get isValid(): boolean {
		return super.isValid && !!this._bearer && !!this._userId;
	}

	get rssoNzbk90j8nnCookie(): string{
		return this.config.rsso_nzbk90j8nn_cookie;
	}

	set rssoNzbk90j8nnCookie(rsso_nzbk90j8nn_cookie: string){
		this.config.rsso_nzbk90j8nn_cookie = rsso_nzbk90j8nn_cookie;
		void this.saveConfig();
	}

	get rmtCookie(): string{
		return this.config.rmt_cookie;
	}

	set rmtCookie(rmt_cookie: string){
		this.config.rmt_cookie = rmt_cookie;
		void this.saveConfig();
	}

	get fingerprint(): string{
		return this.config.fingerprint;
	}

	set fingerprint(fingerprint: string){
		this.config.fingerprint = fingerprint;
		void this.saveConfig();
	}

	get language(): typeof rockstarLanguages[number]{
		return this.config.language
			?? this.getDefaultLanguage();
	}

	set language(locale: typeof rockstarLanguages[number] | null){
		let current = this.language;
		this.config.language = locale as any;
		void this.saveConfig();

		if(current != this.language)
			void this.clearModuleProviderCache();
	}

	protected getDefaultLanguage(): typeof rockstarLanguages[number]{
		let lang = getCurrentLanguage();
		
		// Try matching a simple country/language code (it-IT, fr-FR, de-DE, ...)
		let language = lang.toLowerCase() + "-" + lang.toUpperCase();
		if(rockstarLanguages.includes(language as any))
			return language as any;

		// Try matching specific cases 
		if(lang === "es419")
			return "es-MX";
		else if(lang === "pt" || lang === "ptBr")
			return "pt-BR";
		else if(lang === "zhCn")
			return "zh-CN";
		else if(lang === "zhTw")
			return "zh-TW";

		// Try matching just the language (except english)
		if(lang !== "en"){
			language = rockstarLanguages.find(l => l.startsWith(lang.toLowerCase() + "-"))!;
			if(language)
				return language as any;
		}

		// Default to english
		return "en-US";
	}

	get points(): boolean
	{
		return this.config.points;
	}

	set points(data: boolean)
	{
		let current = this.points;
		this.config.points = data;
		void this.saveConfig();

		if(current != data)
			void this.clearModuleProviderCache();
	}

	get descriptionHowto(): boolean | null
	{
		return this.config.description_howto;
	}

	set descriptionHowto(data: boolean | null)
	{
		let current = this.descriptionHowto;
		this.config.description_howto = data;
		void this.saveConfig();

		if(current != data)
			void this.clearModuleProviderCache();
	}

	get accomplishments(){
		return this.cache.accomplishments;
	}

	override async mount(): Promise<void> {
		let response = await fetchNoCors("https://gamedownloads-rockstargames-com.akamaized.net/public/title_metadata.json");
		if(!response.ok){
			toasterToast(t("initError"), this);

			this.logger.error("Error while retrieving games list");
			return;
		}

		this._games = [];

		type gamesType = typeof this._games;
		let games: {
			titles: Record<number, gamesType[number]>;
		} = await response.json();
		for(let game of Object.values(games.titles)){
			if(!game.friendlyName || !game.rosTitleId)
				continue;
			
			this._games.push(game);
		}

		await this.refreshRefreshToken();
	}

	override async test(appId: number): Promise<boolean>{
		if (this.overrides[appId] === 0)
			return false;

		const details = await getAppDetails(appId);
		if (!details)
			return false;

		const launchCommand = getLaunchCommand(details);
		return isNSLGame(launchCommand) && isRockstarLauncherGame(launchCommand);
	}

	protected search(title: string): Promise<AchievementsData[]>{
		// Search with double the fuzziness to retrieve them all, they will be filtered later
		const closest_names = distanceWithLimit(this.fuzziness * 2, title, this._games.map(g => g.friendlyName));
		let results = closest_names.map(n => this._games.find(g => g.friendlyName === n)!);

		// Take max 5 results sorted by distance
		title = title.toLowerCase(); // Lowercase for efficiency
		results = results
			.sort((a, b) => distance(title, a.friendlyName.toLowerCase()) - distance(title, b.friendlyName.toLowerCase()))
			.slice(0, 5);

		return Promise.resolve(results.map(r => ({
			title: r.friendlyName,
			id: r.rosTitleId,

			groups: []
		})));
	}

	private async refreshRefreshToken(silent = false): Promise<void>{
		if(!this.rssoNzbk90j8nnCookie || !this.rmtCookie || !this.fingerprint)
			return;
		
		try{
			let response = await fetchNoCorsLegacyTimeout('https://signin.rockstargames.com/connect/cors/check/rsg', 'POST', {
				headers: {
					'Cookie': `rsso-nzbk90j8nn=${this.rssoNzbk90j8nnCookie};RMT=${this.rmtCookie}`,
					'Content-Type': 'application/x-www-form-urlencoded',
					'X-Requested-With': 'XMLHttpRequest',
					'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:162.0) Gecko/20100101 Firefox/162.0'
				},
				data: { fingerprint: this.fingerprint }
			});
			if(!response.ok)
				throw new Error();

			let code = await response.json(); // Single string
			if(typeof code !== 'string')
				throw new Error();

			response = await fetchNoCors(`https://www.rockstargames.com/auth/gateway.json?code=${code}`);
			if(!response.ok)
				throw new Error();

			const body: { bearerToken: string; } = await response.json();

			this._bearer = body.bearerToken;
			this._bearerExpiration = new Date();
			this._bearerExpiration.setMinutes(this._bearerExpiration.getMinutes() + 4); // Approx.

			// Retrieve user (shouldn't refresh)
			let user = await this.sendRequest<{
				status: boolean;
				viewerRockstarId: number;
				accounts: {
					rockstarAccount: {
						rockstarId: number;
						name: string;
						displayName: string;
					};
				}[];
			}>('https://scapi.rockstargames.com/profile/getbasicprofile');
			if(!user?.accounts.length)
				throw new Error();

			this._userId = user.accounts[0].rockstarAccount.rockstarId;
			this._userDisplayName = user.accounts[0].rockstarAccount.displayName;
		}
		catch{
			if(!silent){
				toasterToast(t("apiKeyError"), this);

				this.rssoNzbk90j8nnCookie = "";
				this.rmtCookie = "";
				this.fingerprint = "";

				this._bearer = undefined;
				this._bearerExpiration = undefined;
			}
		}
	}

	private async sendRequest<Type extends { status: boolean; }>(url: string, headers?: HeadersInit){
		let refresh = true;
		while(true){
			let response = await fetchNoCors(url, {
				headers: {
					...(headers ?? {}),
					'X-Requested-With': 'XMLHttpRequest',
					'Authorization': `Bearer ${this._bearer}`
				}
			});
			if(!response.ok){
				if((response.status === 401 || response.status == 403) && refresh){
					try{
						await this.refreshRefreshToken();
					}
					catch{}
					refresh = false;
					continue;
				}
				else
					break;
			}

			let body: Type = await response.json();
			if(body.status)
				return body;
		}

		return undefined;
	}

	private async getAchievements(title: ID, language: typeof rockstarLanguages[number]){
		type accomplishmentsType = typeof this.accomplishments;
		return (await this.sendRequest<{
				status: boolean;
				achievements: accomplishmentsType[number]
			}>(`https://scapi.rockstargames.com/achievements/all?title=${title}&platform=pc`, {
			'Accept-Language': language
		}))?.achievements ?? [];
	}

	protected override async enrichAchievementsForGame(appId: number, game: AchievementsData): Promise<void> {
		if(game.groups.length)
			return;

		// Retrieve or cache accomplishments definitions
		let accomplishments: (typeof this.accomplishments)[number];
		if(this.accomplishments[appId])
			accomplishments = this.accomplishments[appId];
		else{
			accomplishments = await this.getAchievements(game.id, this.language);

			// Fix Akamai achievement icons as they are not available...
			// Also add missing achievement icons (eg GTA IV)
			for(let accomplishment of accomplishments){
				if(accomplishment.imageUri && !accomplishment.imageUri.includes("prod-achievements-rockstargames-com.akamaized.net"))
					continue;

				// First is game id (eg: "gta5")
				let url = accomplishment.imageUri?.split("prod-achievements-rockstargames-com.akamaized.net/")[1].split('/');

				// Fix URL
				let slug = url?.[0];
				let startsFromZero = false;
				if(!slug){
					if(game.id === 1)
						slug = "gtaiv";
					else if(game.id === 9)
						slug = "lan"; // LA Noire
					else if(game.id === 24)
						slug = "lanvr"; // LA Noire VR
				}
				else if(slug === "gta5")
					slug = "gtav";
				else if(slug?.endsWith("unreal")) // GTA trilogy (SA, Vice City, 3)
					slug = slug.substring(slug.length - 6); // "unreal" length
				if(slug === "bully")
					startsFromZero = true;
				if(!slug)
					continue;

				accomplishment.imageUri = `https://s.rsg.sc/sc/images/react/games/${slug}/achievements/achievement${(accomplishment.id - (startsFromZero ? 1 : 0)).toString().padStart(2, "0")}.png`
			}

			// Retrieve accomplishments rarity from RAWG,
			// Also if we have RAWG we retrieve achievements icons to make sure they exist (since we computed the urls previously)
			//if(this.rawgProvider.isValid){
				const rawgAchievements = await this.rawgProvider.getAchievementsForGame(appId);

				// If we have accomplishments we'll need to match them with local ones, but we need english titles
				if(rawgAchievements?.length){
					let accomplishmentNames: Record<string, number> = {};
					if(this.language === 'en-US'){
						for(let accomplishment of accomplishments){
							accomplishmentNames[accomplishment.name] = accomplishment.id;
						}
					}
					else{
						let englishAccomplishments = await this.getAchievements(game.id, 'en-US');
						for(let accomplishment of englishAccomplishments){
							accomplishmentNames[accomplishment.name] = accomplishment.id;
						}
					}

					if(Object.keys(accomplishmentNames).length){
						this.logger.debug("Matching RAWG achievements with names", rawgAchievements, accomplishmentNames);
						for(let achievement of rawgAchievements){
							let accomplishmentId = accomplishmentNames[achievement.name];
							if(!accomplishmentId)
								continue;

							let accomplishment = accomplishments.find(a => a.id === accomplishmentId)!;
							accomplishment.rarity = achievement.percent ? parseFloat(achievement.percent) : null;

							// Skip images not hosted on RAWG
							if(achievement.image?.includes("rawg.io"))
								accomplishment.imageUri = achievement.image;
						}
						this.logger.debug("Achievements not matched:", accomplishments.filter(a => a.rarity == null));
					}
				}
			//}

			this.accomplishments[appId] = accomplishments;
		}

		// Retrieve user progress
		let awardedAchievements = (await this.sendRequest<{
			status: boolean;
			awardedAchievements: Record<string, {
				id: number;
				progress: number; // 0 - 100 // DEV: is it used?
				achieved: boolean;
				dateAchieved: string; // ISO
			}>
		}>(`https://scapi.rockstargames.com/achievements/awardedAchievements?title=${game.id}&platform=pc&rockstarId=${this._userId}`));

		game.groups.push({
			name: '',
			achievements: accomplishments.map(a => {
				let achieved = awardedAchievements?.awardedAchievements[a.id.toString()];

				return {
					bAchieved: achieved?.achieved === true,
					bHidden: !a.visible,
					// DEV: add progress? Maybe not used yet by Rockstar...
					flAchieved: a.rarity ?? 0,
					rtUnlocked: achieved?.achieved === true && achieved.dateAchieved ? Math.floor(Date.parse(achieved.dateAchieved) / 1000) : 0,
					strDescription: [
						((this.points && a.points) ? `${a.points} P` : undefined),
						(((achieved && this.descriptionHowto == null) || this.descriptionHowto === false || !a.howTo) ?
							a.description :
							a.howTo)
					].filter(d => d).join(' - '),
					strID: a.id.toString(),
					strImage: a.imageUri ?? '',
					strName: a.name
				};
			})
		});
	}

	override icon = <SiRockstargames/>;

	override settingsComponent = () => {
		const { loadingData } = useMetaDeckState();
		const [rssoNzbk90j8nnCookie, setRssoNzbk90j8nnCookie] = useState(this.rssoNzbk90j8nnCookie);
		const [rmtCookie, setRmtCookie] = useState(this.rmtCookie);
		const [fingerprint, setFingerprint] = useState(this.fingerprint);
		const [userDisplayName, setUserDisplayName] = useState(this._userDisplayName);
		const [language, setLanguage] = useState(this.config.language);

		const [points, setPoints] = useState(this.points);
		const [descriptionHowto, setDescriptionHowto] = useState(this.descriptionHowto);

		const [fuzziness, setFuzziness] = useState(this.fuzziness);
		const [overrides, setOverrides] = useState(this.overrides);

		const authUrl = "https://signin.rockstargames.com/signin/user-form?cid=rsg&returnUrl=%2F";
		const cookieUrl = "https://signin.rockstargames.com/create?cid=rsg";
		const devUrl = "https://developer.mozilla.org/en-US/docs/Learn_web_development/Howto/Tools_and_setup/What_are_browser_developer_tools#how_to_open_the_devtools_in_your_browser";
	
		const fingerprintUrl = "https://xriuk.github.io/MetaDeck/rockstar-fingerprint/";

		const refresh = async () => {
			if(this._bearer && this._bearerExpiration && new Date() < this._bearerExpiration)
				return;

			await this.refreshRefreshToken(true);

			// Check needed to avoid loops
			if(this.rssoNzbk90j8nnCookie !== rssoNzbk90j8nnCookie)
				setRssoNzbk90j8nnCookie(this.rssoNzbk90j8nnCookie);
			if(this.rmtCookie !== rmtCookie)
				setRmtCookie(this.rmtCookie);
			if(this._userDisplayName !== userDisplayName)
				setUserDisplayName(this._userDisplayName);
		};
		void refresh();

		const cookiesMarkdown = t("eaAppCookieInstructions")
			.replace("{eaUrl}", `[signin.rockstargames.com](${authUrl})`)
			.replace("{homeUrl}", `[signin.rockstargames.com/create?cid=rsg](${cookieUrl})`)
			.replace("{devUrl}", `[developer.mozilla.org](${devUrl})`);

		const fingerprintMarkdown = t("rockstarFingerprintInstructions")
			.replace("{url}", `[xriuk.github.io/MetaDeck/rockstar-fingerprint](fingerprintUrl)`);

		const languageTitle = (language: typeof rockstarLanguages[number]) => {
			let finalLanguage: Language;
			if(language === 'es-MX')
				finalLanguage = "es419";
			else if(language === 'pt-BR')
				finalLanguage = "ptBr";
			else if(language === 'zh-CN')
				finalLanguage = 'zhCn';
			else if(language === 'zh-TW')
				finalLanguage = 'zhTw';
			else
				finalLanguage = language.split('-')[0] as any;

			return (isValidLanguage(finalLanguage) ? getLanguageTitle(finalLanguage) : finalLanguage);
		};

		return (
			<>
				<DialogControlsSection>
					<DialogControlsSectionHeader>{t("settings")}</DialogControlsSectionHeader>
					<Field
						label={t("eaAppCookie").replace("{name}", "rsso-nzbk90j8nn")}
						description={
							<TextField
								value={rssoNzbk90j8nnCookie}
								disabled={loadingData.loading}
								onChange={(event) => {
									setRssoNzbk90j8nnCookie(event.target.value);
									this.rssoNzbk90j8nnCookie = event.target.value;
									this._bearer = undefined;
									this._bearerExpiration = undefined;
									
									if(this.rssoNzbk90j8nnCookie.length > 200 && this.rmtCookie.length > 50 && this.fingerprint.length > 10)
										void refresh();
								}}/>
						} />
					<Field
						label={t("eaAppCookie").replace("{name}", "RMT")}
						description={
							<>
								<TextField
									value={rmtCookie}
									disabled={loadingData.loading}
									onChange={(event) => {
										setRmtCookie(event.target.value);
										this.rmtCookie = event.target.value;
										this._bearer = undefined;
										this._bearerExpiration = undefined;
										
										if(this.rssoNzbk90j8nnCookie.length > 200 && this.rmtCookie.length > 50 && this.fingerprint.length > 10)
										void refresh();
									}}/>
								{
									(!!userDisplayName) && <Field
										label={t("detectedUser")}
										description={userDisplayName}/>
								}
							</>
						} />
					<Field description={<Markdown>{cookiesMarkdown}</Markdown>}>
						<DialogButton
							onClick={() => void copyToClipboard(authUrl)}>
							{t("copyAuthUrl")}
						</DialogButton>
						<DialogButton
							onClick={() => void copyToClipboard(cookieUrl)}>
							{t("copyHomeUrl")}
						</DialogButton>
					</Field>
					<Field
						label={t("rockstarFingerprint")}
						description={
							<TextField
								value={fingerprint}
								disabled={loadingData.loading}
								onChange={(event) => {
									setFingerprint(event.target.value);
									this.fingerprint = event.target.value;
									this._bearer = undefined;
									this._bearerExpiration = undefined;
									
									if(this.rssoNzbk90j8nnCookie.length > 200 && this.rmtCookie.length > 50 && this.fingerprint.length > 10)
										void refresh();
								}}/>
						} />
					<Field description={<Markdown>{fingerprintMarkdown}</Markdown>}>
						<DialogButton
							onClick={() => void copyToClipboard(fingerprintUrl)}>
							{t("copyUrl")}
						</DialogButton>
					</Field>
					<Field
						label={t("language")}
						childrenContainerWidth={'fixed'}>
						<Dropdown
							rgOptions={getAutoLanguageOptions(languageTitle(this.getDefaultLanguage()))
								.concat(rockstarLanguages
									.map(lang => ({ data: lang, label: languageTitle(lang as any) }))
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
					<DialogControlsSectionHeader>{t("settingsDetails")}</DialogControlsSectionHeader>
					<Field
						label={t("rockstarPoints")}
						description={t("rockstarPointsDesc")}>
						<Toggle
							value={points}
							disabled={loadingData.loading}
							onChange={(checked) => {
								setPoints(checked);
								this.points = checked;
							}}/>
					</Field>
					<Field
						label={t('rockstarDescription')}
						description={t('rockstarDescriptionDesc')}
						childrenContainerWidth={'fixed'}>
						<Dropdown
							rgOptions={[
								{ data: null, label: t("rockstarDescriptionBoth") },
								{ data: true, label: t("rockstarDescriptionHowTo") },
								{ data: false, label: t("rockstarDescriptionDescr") }
							]}
							selectedOption={descriptionHowto}
							disabled={loadingData.loading}
							onChange={(newVal) => {
								setDescriptionHowto(newVal.data);
								this.descriptionHowto = newVal.data;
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
						resultsForApp={(appId) => this.throttle(() => this.getAllAchievementsForGame(appId))}
						defaultResults={(results, appId) => this.pickDefaultEntry(results, appId)} />
				</DialogControlsSection>
			</>
		);
	};
}