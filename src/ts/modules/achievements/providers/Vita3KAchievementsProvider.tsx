import { call, FileSelectionType, openFilePicker } from "@decky/api";
import Logger from "../../../logger";
import { getAutoLanguageOptions, getCurrentLanguage, getLanguageTitle, isValidLanguage, t, type Language } from "../../../useTranslations";
import { toasterToast } from "../../../util";
import type { MultiIdSerialStationResolver } from "../../../resolvers/MultiId/SerialStation/MultiIdSerialStationResolver";
import { PlayStationAchievementsProvider, type PlayStationAchievementsProviderCache, type PlayStationAchievementsProviderConfig, type PlayStationProvideContext, type PlayStationTrophies, type PlaystationTrophyStatus } from "./PlayStationAchievementsProvider";
import { ps3Languages, RPCS3AchievementsProvider } from "./RPCS3AchievementsProvider";
import { SiPlaystationvita } from "react-icons/si";
import { useMetaDeckState } from "../../../MetaDeckState";
import { DialogControlsSection, DialogControlsSectionHeader, Field, TextField, DialogButton, Dropdown, Toggle } from "@decky/ui";
import React, { useState } from "react";
import { inheritSettings, type IDDictionary, SteamAppTypeShortcut } from "../../../Interfaces";
import { Markdown } from "../../../markdown";
import { IdOverrideComponent } from "../../IdOverrideComponent";
import vita3KProfile from '../../../../../assets/vita3k-profile.jpg';

// https://www.psdevwiki.com/ps3/Languages
const psvLanguages = ps3Languages;

// user_path: Like /home/deck/Emulation/storage/Vita3K/ux0/user/<00>
export interface Vita3KAchievementsProviderConfig extends PlayStationAchievementsProviderConfig<'vita3k_npwr', keyof typeof psvLanguages>{

}

export interface Vita3KAchievementsProviderCache extends PlayStationAchievementsProviderCache{
	
}

type Vita3KProvideContext = PlayStationProvideContext & {
	titleId: string;
};

/**
 * Retrieves trophies from Vita3K for installed games and folders, even not yet installed trophies
 * (for games which have not been run yet), and optionally retrieves trophies rarity from PSN
 */
export class Vita3KAchievementsProvider extends PlayStationAchievementsProvider<'vita3k', keyof typeof psvLanguages, Vita3KProvideContext>{
	identifier = "vita3k" as const;
	title = t("providerAchievementsVita3K");

	logger = new Logger(this.identifier);

	// Try PSN accounts with most PS4 games/trophies in order (https://psnprofiles.com/leaderboard/psvita),
	// since PSN API requires an account to see trophies rarity but the we have no official user here...
	protected psnAccounts = [
		'1826347216847672456',
		'5763876686885923346',
		'4178345327872232404'
	];
	
	private _username?: string;

	private _rpcs3Provider?: RPCS3AchievementsProvider;
	get rpcs3Provider(): RPCS3AchievementsProvider{
		if(!this._rpcs3Provider){
			this._rpcs3Provider = this.module.providers.find(p => p instanceof RPCS3AchievementsProvider);
			if(!this._rpcs3Provider)
				this._rpcs3Provider = new RPCS3AchievementsProvider(this.module);
		}

		return this._rpcs3Provider;
	}

	get titleIdResolver(): MultiIdSerialStationResolver<"vita3k">{
		return this.state.resolvers.vita3k as any;
	}

	override get isValid(): boolean {
		return super.isValid && !!this.userPath && !!this.resolvers[0].ux0Path;
	}

	protected getDefaultLanguage(): keyof typeof psvLanguages{
		let lang = getCurrentLanguage();
		
		// Try matching the full language
		if((psvLanguages as any)[lang])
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
			this._username = await call<[string], string | null>("vita3k_check_user_path", this.userPath) ?? undefined;
			if(!this._username)
				throw new Error("");

			if(!this.resolvers[0].ux0Path)
				this.resolvers[0].ux0Path = this.userPath.split('/ux0/user/')[0] + '/ux0';
		}
		catch{
			if(!silent){
				toasterToast(t("vita3kPathError"), this);

				this.userPath = "";
				if(this.resolvers[0].ux0Path)
					this.resolvers[0].ux0Path = "";
			}
		}
	}

	override mount(): Promise<void> {
		return this.checkUserPath();
	}

	protected override async getProvideContext(appId: number, trophyIds?: string[]): Promise<Vita3KProvideContext | undefined> {
		// Trophy ids match trophy folders/files
		let context = await super.getProvideContext(appId, trophyIds);
		if(!context)
			return context;

		let titleId = context.titleIds?.[0];
		if(!titleId){
			this.gameTrophies[appId] = null;
			return undefined;
		}

		context.titleId = titleId;

		return context;
	}

	private getTrophyTrpFilePath(context: Vita3KProvideContext, trophyIdIndex: number){
		return this.resolvers[0].ux0Path + "/app/" + context.titleId + "/sce_sys/trophy/" + context.trophyIds[trophyIdIndex] + "/TROPHY.TRP";
	}

	protected override async getAllTrophies(context: Vita3KProvideContext, trophyIdIndex: number, language: keyof typeof psvLanguages): Promise<[PlayStationTrophies | undefined, boolean]> {
		let trophyId = context.trophyIds[trophyIdIndex];
		
		// Try retrieving the trophies from the user directory first
		let result = await call<[string, string, typeof psvLanguages[keyof typeof psvLanguages]], string>("vita3k_get_all_trophies_user", this.userPath, trophyId, psvLanguages[language]) ?? null;
		let trophies = JSON.parse(result ?? '{}') as PlayStationTrophies;
		if(trophies.trophies?.length)
			return [trophies, false];

		// If we found nothing we search the game folder
		result = await call<[string, typeof psvLanguages[keyof typeof psvLanguages]], string>("vita3k_get_all_trophies_game", this.getTrophyTrpFilePath(context, trophyIdIndex), psvLanguages[language]);

		if(result){
			trophies = JSON.parse(result ?? '{}') as PlayStationTrophies;
			if(trophies.trophies?.length)
				return [trophies, true];
		}

		return [undefined, false];
	}

	override getPsnAccessToken(): Promise<string | undefined> {
		return this.rpcs3Provider.getPsnAccessToken();
	}

	protected override async getTrophyIcon(context: Vita3KProvideContext, trophyIdIndex: number, trophyId: string, trophiesFromGameFolder: boolean): Promise<string> {
		// Retrieve from user folder first, then default to game
		let icon = '';
		if(!trophiesFromGameFolder)
			icon = (await call<[string, string, string], string>("vita3k_get_trophy_icon_user", this.userPath, context.trophyIds[trophyIdIndex], trophyId)) ?? '';

		if(!icon)
			icon = (await call<[string, string], string>("vita3k_get_trophy_icon_game", this.getTrophyTrpFilePath(context, trophyIdIndex), trophyId)) ?? '';

		return icon;
	}

	protected override async getAllTrophiesStatus(context: Vita3KProvideContext, trophyIdIndex: number): Promise<Record<string, PlaystationTrophyStatus>> {
		let result = (await call<[string, string], string>("vita3k_get_all_trophies_status", this.userPath, context.trophyIds[trophyIdIndex])) ?? null;
		return JSON.parse(result ?? '{}') as Record<string, PlaystationTrophyStatus>;
	}

	protected override async checkDlcOwned(context: Vita3KProvideContext, _trophyIdIndex: number, dlcContentIds: string[]): Promise<boolean> {
		let contentIds = new Set(dlcContentIds
			.map(c => c.split('-').pop()!)
			.filter(c => !!c));

		for(let content_id of contentIds){
			if(await call<[string, string, string], boolean>("vita3k_check_dlc", this.resolvers[0].ux0Path, context.titleId, content_id))
				return true;
		}

		return false;
	}

	protected override async getDlcIcon(context: Vita3KProvideContext, trophyIdIndex: number, groupId: string, trophiesFromGameFolder: boolean): Promise<string> {
		// Retrieve from user folder first, then default to game
		let icon = '';
		if(!trophiesFromGameFolder)
			icon = (await call<[string, string, string], string>("vita3k_get_group_icon_user", this.userPath, context.trophyIds[trophyIdIndex], groupId)) ?? '';

		if(!icon)
			icon = (await call<[string, string], string>("vita3k_get_group_icon_game", this.getTrophyTrpFilePath(context, trophyIdIndex), groupId)) ?? '';

		return icon;
	}

	override icon = <SiPlaystationvita/>;

	override settingsComponent = () => {
		const { loadingData } = useMetaDeckState();
		const [userPath, setUserPath] = useState(this.userPath);
		const [username, setUsername] = useState(this._username);
		const [language, setLanguage] = useState(this.config.language);

		const [trophyCategories, setTrophyCategories] = useState(this.trophyCategories);
		const [trophySets, setTrophySets] = useState(this.trophySets);
		const [trophySetsSinglePlatinum, setTrophySetsSinglePlatinum] = useState(this.trophySetsSinglePlatinum);
		const [trophyGroups, setTrophyGroups] = useState(this.trophyGroups);

		const [dlcOwnership, setDlcOwnership] = useState(this.dlcOwnership);
		const [dlcOverrides, setDlcOverrides] = useState(this.dlcOverrides);

		const markdown = t("rpcs3UserPathDesc")
				.replace("{rpcs3Path}", '/home/deck/Emulation/storage/Vita3K/ux0/user/<00>')
				.replace("{rpcs3File}", 'user.xml') + "  \n" + 
			t("vita3kUserPathInstructions") + "  \n" + 
			`![Vita3K User Management](${vita3KProfile})`;

		const check = async () => {
			await this.checkUserPath(true);
			if(this._username !== username)
				setUsername(this._username);
		};
		void check();

		const setUserAndUx0Path = (user: string) => {
			if(user && user.endsWith('/'))
				user = user.substring(0, user.length-1);
			setUserPath(user);
			this.userPath = user;
			this.resolvers[0].ux0Path = user ? user.split('/ux0/user/')[0] + '/ux0' : '';

			if(user && user.length >= 'Vita3K/ux0/user/00'.length)
				void check();
		};

		const languageTitle = (language: keyof typeof psvLanguages) => {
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
				<DialogControlsSection>
					<DialogControlsSectionHeader>{t("settings")}</DialogControlsSectionHeader>
					<Field
						label={t("userPath")}
						description={
							<>
								<TextField
									value={userPath}
									disabled={loadingData.loading}
									onChange={(event) => setUserAndUx0Path(event.target.value)}/>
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
								let result = await openFilePicker(FileSelectionType.FOLDER, userPath && userPath != '/home/deck/Emulation/storage/Vita3K/ux0/user/00' ? userPath : '/home', true, true, undefined, undefined, true, true);
								setUserAndUx0Path(result.path ?? '');
							}}>
							{t("browse")}
						</DialogButton>
					</Field>
					<Field
						label={t("language")}
						childrenContainerWidth={'fixed'}>
						<Dropdown
							rgOptions={getAutoLanguageOptions(languageTitle(this.getDefaultLanguage()))
								.concat(Object.entries(psvLanguages)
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

				<DialogControlsSection>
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

				{inheritSettings(this.rpcs3Provider, { inherited: true })()}

				{
					this.module.hasAchievementSetsSupport && <DialogControlsSection>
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