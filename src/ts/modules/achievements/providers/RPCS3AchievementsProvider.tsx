import { call, fetchNoCors, FileSelectionType, openFilePicker } from "@decky/api";
import Logger from "../../../logger";
import { t, getLanguageTitle, getCurrentLanguage, type Language, getAutoLanguageOptions, isValidLanguage } from "../../../useTranslations";
import { SteamAppTypeShortcut, type IDDictionary } from "../../../Interfaces";
import { type AuthTokensResponse } from "psn-api";
import { copyToClipboard, toasterToast } from "../../../util";
import { getLaunchCommand, romRegex } from "../../../shortcuts";
import { rpcs3RomPathRegex, type MultiIdRPCS3Resolver } from "../../../resolvers/MultiId/SerialStation/MultiIdRPCS3Resolver";
import { SiPlaystation3 } from "react-icons/si";
import { useState } from "react";
import { useMetaDeckState } from "../../../MetaDeckState";
import { DialogButton, DialogControlsSection, DialogControlsSectionHeader, Dropdown, Field, TextField, Toggle } from "@decky/ui";
import React from "react";
import { Markdown } from "../../../markdown";
import { IdOverrideComponent } from "../../IdOverrideComponent";
import rpcs3Profile from '../../../../../assets/rpcs3-profile.jpg';
import { PlayStationAchievementsProvider, type PlayStationAchievementsProviderCache, type PlayStationAchievementsProviderConfig, type PlayStationProvideContext, type PlayStationTrophies, type PlaystationTrophyStatus } from "./PlayStationAchievementsProvider";

const psnHeaders = {
	"Content-Type": "application/x-www-form-urlencoded",
	Authorization: "Basic MDk1MTUxNTktNzIzNy00MzcwLTliNDAtMzgwNmU2N2MwODkxOnVjUGprYTV0bnRCMktxc1A="
};

// https://www.psdevwiki.com/ps3/Languages
export const ps3Languages = {
	'ja': '00',
	'en': '01', // US
	'fr': '02',
	'es': '03',
	'de': '04',

	'it': '05',
	'nl': '06',
	'pt': '07',
	'ru': '08',
	'ko': '09',

	'ch': '10', // Country
	'zh': '11',
	'fi': '12',
	'sv': '13',
	'da': '14',

	'no': '15',
	'pl': '16',
	'br': '17', // Country
	'gb': '18', // Country (UK)
	'tr': '19'
} as const;

// user_path: Like /home/deck/Emulation/storage/rpcs3/dev_hdd0/home/<00000001>
// language: https://github.com/justin-delano/PlayniteAchievements/blob/24b1bcab770277a645ef93f52795823739e0ae0e/source/Providers/RPCS3/Rpcs3TrophyParser.cs#L789
export interface RPCS3AchievementsProviderConfig extends PlayStationAchievementsProviderConfig<'rpcs3_npwr', keyof typeof ps3Languages>{
	psn_npsso: string; // 64-chars token to access PSN API
}

export interface RPCS3AchievementsProviderCache extends PlayStationAchievementsProviderCache{
	
}

type RPCS3ProvideContext = PlayStationProvideContext & {
	romFolder: string | undefined;
	titleId: string | undefined;
};

/**
 * Retrieves trophies from RPCS3 for installed games and folders, even not yet installed trophies
 * (for games which have not been run yet), and optionally retrieves trophies rarity from PSN
 */
export class RPCS3AchievementsProvider extends PlayStationAchievementsProvider<'rpcs3', keyof typeof ps3Languages, RPCS3ProvideContext>{
	identifier = "rpcs3" as const;
	title = t("providerCompatdataRPCS3");

	logger = new Logger(this.identifier);

	// Try PSN accounts with most PS3 games/trophies in order (https://psnprofiles.com/leaderboard/ps3),
	// since PSN API requires an account to see trophies rarity but the we have no official user here...
	protected psnAccounts = [
		'69542030923328854',
		'8477639012129454573',
		'7390413838940571081'
	];

	private _username?: string;
	private _psnTokens?: AuthTokensResponse;
	private _psnTokensExpiration?: Date;

	get titleIdResolver(): MultiIdRPCS3Resolver{
		return this.state.resolvers.rpcs3;
	}

	override get isValid(): boolean {
		return super.isValid && !!this.userPath && !!this.resolvers[0].hddPath;
	}


	get PSNNPSSO(): string
	{
		return this.config.psn_npsso;
	}

	set PSNNPSSO(data: string)
	{
		this.config.psn_npsso = data;
		void this.saveConfig();
	}


	protected getDefaultLanguage(): keyof typeof ps3Languages{
		let lang = getCurrentLanguage();
		
		// Try matching the full language
		if((ps3Languages as any)[lang])
			return lang as any;

		// Try matching specific cases 
		if(lang === "es419")
			return "es";
		else if(lang === "ptBr")
			return "br";
		else if(lang === "zhCn")
			return "zh";
		else if(lang === "zhTw")
			return "ch";

		// Default to english
		return "en";
	}

	private async checkUserPath(silent = false){
		if(!this.userPath)
			return;
		
		try{
			this._username = await call<[string], string | null>("rpcs3_check_user_path", this.userPath) ?? undefined;
			if(!this._username)
				throw new Error("");

			if(!this.resolvers[0].hddPath)
				this.resolvers[0].hddPath = this.userPath.split('/dev_hdd0/home/')[0] + '/dev_hdd0';
		}
		catch{
			if(!silent){
				toasterToast(t("rpcs3PathError"), this);

				this.userPath = "";
				if(this.resolvers[0].hddPath)
					this.resolvers[0].hddPath = "";
			}
		}
	}

	override async mount(): Promise<void> {
		await this.checkUserPath();

		if(this.PSNNPSSO){
			try{
				const accessCodeResponse = await DeckyPluginLoader.legacyFetchNoCors(
					'https://ca.account.sony.com/api/authz/v3/oauth/authorize?' + new URLSearchParams({
						access_type: "offline",
						client_id: "09515159-7237-4370-9b40-3806e67c0891",
						redirect_uri: "com.scee.psxandroid.scecompcall://redirect",
						response_type: "code",
						scope: "psn:mobile.v2.core psn:clientapp"
					}).toString(),
					{
						method: 'GET',
						headers: {
							Cookie: `npsso=${this.PSNNPSSO}`
						},
						allow_redirects: false
					});
				if(!accessCodeResponse.success || typeof accessCodeResponse.result === 'string' || !accessCodeResponse.result?.headers["Location"]?.includes("?code=")){
					toasterToast(t("apiKeyError"), this);

					this.PSNNPSSO = "";
				}
				else{
					const accessCode = new URLSearchParams(accessCodeResponse.result.headers["Location"]!.split("redirect/")[1]).get('code')!;
					const psnTokens = await (await fetchNoCors('https://ca.account.sony.com/api/authz/v3/oauth/token', {
						method: 'POST',
						headers: psnHeaders,
						body: new URLSearchParams({
							code: accessCode,
							redirect_uri: "com.scee.psxandroid.scecompcall://redirect",
							grant_type: "authorization_code",
							token_format: "jwt"
						}).toString()
					})).json();
					this._psnTokens = {
						accessToken: psnTokens.access_token,
						expiresIn: psnTokens.expires_in,
						idToken: psnTokens.id_token,
						refreshToken: psnTokens.refresh_token,
						refreshTokenExpiresIn: psnTokens.refresh_token_expires_in,
						scope: psnTokens.scope,
						tokenType: psnTokens.token_type
					};
					this._psnTokensExpiration = new Date();
					this._psnTokensExpiration.setSeconds(this._psnTokensExpiration.getSeconds() + this._psnTokens.expiresIn - 10);
				}
			}
			catch{
				toasterToast(t("apiKeyError"), this);

				this.PSNNPSSO = "";
			}
		}
	}

	protected override async getProvideContext(appId: number, trophyIds?: string[]): Promise<RPCS3ProvideContext | undefined> {
		// Trophy ids match trophy folders/files
		let context = await super.getProvideContext(appId, trophyIds);
		if(!context)
			return context;

		const launchCommand = getLaunchCommand(context.details);
		const rom = launchCommand.match(romRegex)?.[0];
		if(!rom){
			this.gameTrophies[appId] = null;
			return undefined;
		}

		let romFolder = rom.match(new RegExp(rpcs3RomPathRegex))?.[1];
		context.romFolder = romFolder;

		context.titleId = context.titleIds?.[0];

		return context;
	}

	private getTrophyTrpFilePath(context: RPCS3ProvideContext, trophyIdIndex: number){
		let trophyId = context.trophyIds[trophyIdIndex];

		if(context.romFolder)
			return context.romFolder + "/TROPDIR/" + trophyId + "/TROPHY.TRP";
		else if(context.titleId)
			return this.resolvers[0].hddPath + "/game/" + context.titleId + "/TROPDIR/" + trophyId + "/TROPHY.TRP";
		else
			return undefined;
	}

	protected override async getAllTrophies(context: RPCS3ProvideContext, trophyIdIndex: number, language: keyof typeof ps3Languages): Promise<[PlayStationTrophies | undefined, boolean]> {
		let trophyId = context.trophyIds[trophyIdIndex];
		
		// Try retrieving the trophies from the user directory first (only if it matches the current language)
		let result: string | null;
		let trophies: PlayStationTrophies;
		if(language == this.language){
			result = await call<[string, string], string>("rpcs3_get_all_trophies_user", this.userPath, trophyId) ?? null;
			trophies = JSON.parse(result ?? '{}') as PlayStationTrophies;
			if(trophies.trophies?.length)
				return [trophies, false];
		}

		// If we found nothing we search the game folder
		let trpFolder = this.getTrophyTrpFilePath(context, trophyIdIndex);
		if(!trpFolder)
			return [undefined, false];

		result = await call<[string, typeof ps3Languages[keyof typeof ps3Languages]], string>("rpcs3_get_all_trophies_game", trpFolder, ps3Languages[language]) ?? null;
		if(result){
			trophies = JSON.parse(result ?? '{}') as PlayStationTrophies;
			if(trophies.trophies?.length)
				return [trophies, true];
		}

		return [undefined, false];
	}

	public override async getPsnAccessToken(){
		if(!this._psnTokens)
			return undefined;

		// Refresh the token if needed
		if(this._psnTokensExpiration && new Date() >= this._psnTokensExpiration){
			try{
				const psnTokens = await (await fetchNoCors('https://ca.account.sony.com/api/authz/v3/oauth', {
					method: 'POST',
					headers: psnHeaders,
					body: new URLSearchParams({
						refresh_token: this._psnTokens.refreshToken,
						grant_type: "refresh_token",
						token_format: "jwt",
						scope: "psn:mobile.v2.core psn:clientapp"
					}).toString()
				})).json();
				this._psnTokens = {
					accessToken: psnTokens.access_token,
					expiresIn: psnTokens.expires_in,
					idToken: psnTokens.id_token,
					refreshToken: psnTokens.refresh_token,
					refreshTokenExpiresIn: psnTokens.refresh_token_expires_in,
					scope: psnTokens.scope,
					tokenType: psnTokens.token_type
				};
				this._psnTokensExpiration = new Date();
				this._psnTokensExpiration.setSeconds(this._psnTokensExpiration.getSeconds() + this._psnTokens.expiresIn - 10);
			}
			catch(e){
				toasterToast(t("apiKeyError"), this);

				this.logger.debug('PSN token refresh error', e);
				this._psnTokens = undefined;
				this._psnTokensExpiration = undefined;
			}
		}

		return this._psnTokens?.accessToken;
	}

	protected override async getTrophyIcon(context: RPCS3ProvideContext, trophyIdIndex: number, trophyId: string, trophiesFromGameFolder: boolean): Promise<string> {
		// Retrieve from user folder first, then default to game
		let icon = '';
		if(!trophiesFromGameFolder)
			icon = (await call<[string, string, string], string>("rpcs3_get_trophy_icon_user", this.userPath, context.trophyIds[trophyIdIndex], trophyId)) ?? '';
		
		if(!icon){
			let trpFolder = this.getTrophyTrpFilePath(context, trophyIdIndex);
			if(trpFolder)
				icon = (await call<[string, string], string>("rpcs3_get_trophy_icon_game", trpFolder, trophyId)) ?? '';
		}

		return icon;
	}

	protected override async getAllTrophiesStatus(context: RPCS3ProvideContext, trophyIdIndex: number): Promise<Record<string, PlaystationTrophyStatus>> {
		let result = (await call<[string, string], string>("rpcs3_get_all_trophies_status", this.userPath, context.trophyIds[trophyIdIndex])) ?? null;
		return JSON.parse(result ?? '{}') as Record<string, PlaystationTrophyStatus>;
	}

	protected override async checkDlcOwned(_context: RPCS3ProvideContext, _trophyIdIndex: number, dlcContentIds: string[]): Promise<boolean> {
		for(let content_id of dlcContentIds){
			if(await call<[string, string], boolean>("rpcs3_check_rap_file", this.userPath, content_id))
				return true;
		}

		return false;
	}

	protected override async getDlcIcon(context: RPCS3ProvideContext, trophyIdIndex: number, groupId: string, trophiesFromGameFolder: boolean): Promise<string> {
		// Retrieve from user folder first, then default to game
		let icon = '';
		if(!trophiesFromGameFolder)
			icon = (await call<[string, string, string], string>("rpcs3_get_group_icon_user", this.userPath, context.trophyIds[trophyIdIndex], groupId)) ?? '';

		if(!icon){
			let trpFolder = this.getTrophyTrpFilePath(context, trophyIdIndex);
			if(trpFolder)
				icon = (await call<[string, string], string>("rpcs3_get_group_icon_game", trpFolder, groupId)) ?? '';
		}

		return icon;
	}

	override icon = <SiPlaystation3/>;

	override settingsComponent = (props?: { inherited?: boolean }) => {
		const { loadingData } = useMetaDeckState();
		const [userPath, setUserPath] = useState(this.userPath);
		const [username, setUsername] = useState(this._username);
		const [language, setLanguage] = useState(this.config.language);
		const [PSNNPSSO, setPSNNPSSO] = useState(this.PSNNPSSO);

		const [trophyCategories, setTrophyCategories] = useState(this.trophyCategories);
		const [trophySets, setTrophySets] = useState(this.trophySets);
		const [trophySetsSinglePlatinum, setTrophySetsSinglePlatinum] = useState(this.trophySetsSinglePlatinum);
		const [trophyGroups, setTrophyGroups] = useState(this.trophyGroups);

		const [dlcOwnership, setDlcOwnership] = useState(this.dlcOwnership);
		const [dlcOverrides, setDlcOverrides] = useState(this.dlcOverrides);

		const authUrl = "https://www.playstation.com";
		const tokenUrl = "https://ca.account.sony.com/api/v1/ssocookie";

		const markdown = t("rpcs3UserPathDesc")
				.replace("{rpcs3Path}", '/home/deck/Emulation/storage/rpcs3/dev_hdd0/home/<00000001>')
				.replace("{rpcs3File}", 'localusername') + "  \n" + 
			t("rpcs3UserPathInstructions") + "  \n" + 
			`![RPCS3 User Accounts](${rpcs3Profile})`;

		const check = async () => {
			await this.checkUserPath(true);
			if(this._username !== username)
				setUsername(this._username);
		};
		void check();

		const setUserAndHddPath = (user: string) => {
			if(user && user.endsWith('/'))
				user = user.substring(0, user.length-1);
			setUserPath(user);
			this.userPath = user;
			this.resolvers[0].hddPath = user ? user.split('/dev_hdd0/home/', 1)[0] + '/dev_hdd0' : '';

			if(user && user.length >= 'rpcs3/dev_hdd0/home/00000001'.length)
				void check();
		};

		const languageTitle = (language: keyof typeof ps3Languages) => {
			// getDefaultLanguage can return undefined if no language was loaded
			if(!language)
				return '';

			let finalLanguage: Language;
			if(language === 'br')
				finalLanguage = "ptBr";
			else if(language === 'zh')
				finalLanguage = 'zhCn';
			else if(language === 'ch')
				finalLanguage = 'zhTw';
			else if(language === 'gb')
				finalLanguage = 'en';
			else
				finalLanguage = language;

			return (isValidLanguage(finalLanguage) ? getLanguageTitle(finalLanguage) : finalLanguage) +
				(language === 'en' || language === 'gb' ? ` (${(language === 'gb' ? 'GB' : 'US')})` : "");
		};

		return (
			<>
				{
					!props?.inherited && <DialogControlsSection>
						<DialogControlsSectionHeader>{t("settings")}</DialogControlsSectionHeader>
						<Field
							label={t("userPath")}
							description={
								<>
									<TextField
										value={userPath}
										disabled={loadingData.loading}
										onChange={(event) => setUserAndHddPath(event.target.value)}/>
									{
										(!!username) && <Field
											label={t("detectedUser")}
											description={username}/>
									}
									<Markdown>{markdown}</Markdown>
								</>
							}>
							<DialogButton
								disabled={loadingData.loading}
								onClick={async () => {
									let result = await openFilePicker(FileSelectionType.FOLDER, userPath && userPath != '/home/deck/Emulation/storage/rpcs3/dev_hdd0/home/00000001' ? userPath : '/home', true, true, undefined, undefined, true, true);
									setUserAndHddPath(result.path ?? '');
								}}>
								{t("browse")}
							</DialogButton>
						</Field>
						<Field
							label={t("language")}
							childrenContainerWidth={'fixed'}>
							<Dropdown
								rgOptions={getAutoLanguageOptions(languageTitle(this.getDefaultLanguage()))
									.concat(Object.entries(ps3Languages)
										.map(([lang, id]) => ({ data: id, label: languageTitle(lang as any) }))
										.sort((a, b) => a.label.localeCompare(b.label)))}
								selectedOption={language}
								disabled={loadingData.loading}
								onChange={(newVal) => {
									setLanguage(newVal.data);
									this.language = newVal.data;
								}} />
						</Field>
					</DialogControlsSection>
				}

				{
					!props?.inherited && <DialogControlsSection>
						<DialogControlsSectionHeader>{(this.module.hasAchievementSetsSupport ? t("settingsAchievementsSets") : t("settingsAchievementsPrefixes"))}</DialogControlsSectionHeader>
						<Field
							label={(this.module.hasAchievementSetsSupport ? t("rpcs3TrophiesCatSets") : t("rpcs3TrophiesCatPrefixes"))}
							description={(this.module.hasAchievementSetsSupport ? t("rpcs3TrophiesCatSetsDesc") : t("rpcs3TrophiesCatPrefixesDesc"))}>
							<Toggle
								value={trophyCategories}
								disabled={loadingData.loading}
								onChange={(checked) => {
									setTrophyCategories(checked);
									this.trophyCategories = checked;
								}}/>
						</Field>
						<Field
							label={(this.module.hasAchievementSetsSupport ? t("rpcs3TrophiesSetSets") : t("rpcs3TrophiesSetPrefixes"))}
							description={(this.module.hasAchievementSetsSupport ? t("rpcs3TrophiesSetSetsDesc") : t("rpcs3TrophiesSetPrefixesDesc"))}>
							<Toggle
								value={trophySets}
								disabled={loadingData.loading}
								onChange={(checked) => {
									setTrophySets(checked);
									this.trophySets = checked;
								}}/>
						</Field>
						{
							this.module.hasAchievementSetsSupport && <Field
								label={t("rpcs3TrophiesSetSinglePlatinum")}
								description={t("rpcs3TrophiesSetSinglePlatinumDesc")}>
								<Toggle
									value={trophySetsSinglePlatinum}
									disabled={(loadingData.loading || !trophyCategories || !trophySets)}
									onChange={(checked) => {
										setTrophySetsSinglePlatinum(checked);
										this.trophySetsSinglePlatinum = checked;
									}}/>
							</Field>
						}
						<Field
							label={(this.module.hasAchievementSetsSupport ? t("rpcs3TrophiesGroupSets") : t("rpcs3TrophiesGroupPrefixes"))}
							description={(this.module.hasAchievementSetsSupport ? t("rpcs3TrophiesGroupSetsDesc") : t("rpcs3TrophiesGroupPrefixesDesc"))}>
							<Toggle
								value={trophyGroups}
								disabled={loadingData.loading}
								onChange={(checked) => {
									setTrophyGroups(checked);
									this.trophyGroups = checked;
								}}/>
						</Field>
					</DialogControlsSection>
				}

				<DialogControlsSection>
					<DialogControlsSectionHeader>{t("rpcs3Psn")}</DialogControlsSectionHeader>
					<Field
						label={t("rpcs3PsnApiKey")}
						description={
							<TextField
								value={PSNNPSSO}
								disabled={loadingData.loading}
								onChange={(event) => {
									setPSNNPSSO(event.target.value);
									this.PSNNPSSO = event.target.value;
								}}/>
						} />
					<Field description={
						<Markdown>{t("rpcs3PsnApiKeyInstructions")
							.replace("{playstationUrl}", `[www.playstation.com](${authUrl})`)
							.replace("{cookieUrl}", `[ca.account.sony.com/api/v1/ssocookie](${tokenUrl})`)
							.replace("{response}", "`{ \"npsso\": \"<" + t("rpcs3PsnApiKeyInstructionsResponse") + ">\", ... }`")}</Markdown>
					}>
						<DialogButton
							onClick={() => void copyToClipboard(authUrl)}>
							{t("copyAuthUrl")}
						</DialogButton>
						<DialogButton
							onClick={() => void copyToClipboard(tokenUrl)}>
							{t("copyTokenUrl")}
						</DialogButton>
					</Field>
				</DialogControlsSection>

				{
					!props?.inherited && this.module.hasAchievementSetsSupport && <DialogControlsSection>
						<DialogControlsSectionHeader>{t("settingsAchievementsDlcs")}</DialogControlsSectionHeader>
						<Field
							label={t("rpcs3DlcOwnership")}
							description={t("rpcs3DlcOwnershipDesc")}>
							<Toggle
								value={dlcOwnership}
								disabled={loadingData.loading}
								onChange={(checked) => {
									setDlcOwnership(checked);
									this.dlcOwnership = checked;
								}}/>
						</Field>
						{
							dlcOwnership && <IdOverrideComponent
								label={t("settingsDlcOverrides")}
								description={t("settingsDlcOverridesDesc")}
								source={this}
								value={dlcOverrides}
								disabled={loadingData.loading}
								onChange={(value) => {
									let oldValue = this.dlcOverrides;

									// Convert appId: dlc id to packed
									let newValue: IDDictionary = {};
									for(let appId in value){
										if(appStore.GetAppOverviewByAppID(+appId)?.app_type == SteamAppTypeShortcut)
											newValue[this.module.packAppAndDlcIds(+appId, +value[appId])] = '';
										else
											newValue[appId] = '';
									}

									setDlcOverrides(newValue);
									this.dlcOverrides = newValue;
									void this.onOverridesChange(oldValue, newValue);
								}}
								resultsForApp={async (appId) => {
									// Packed appId + dlcId comes from config,
									// just appId comes from dropdown options
									let [realAppId, _] = this.module.unpackAppAndDlcIds(appId);
									if(appStore.GetAppOverviewByAppID(realAppId)?.app_type == SteamAppTypeShortcut){
										return [{
											title: '',
											id: ''
										}];
									}
									else{
										let data = await this.provide(appId);
										return (data?.dlcs
											?.filter(d => d.name !== t("otherDlcsAchievementSet"))
											.map((d, i) => ({
												title: d.name,
												id: i
											})) ?? []);
									}
								}} />
						}
					</DialogControlsSection>
				}
			</>
		)
	}
}