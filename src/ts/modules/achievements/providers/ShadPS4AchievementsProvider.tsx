import { call, FileSelectionType, openFilePicker } from "@decky/api";
import { inheritSettings, SteamAppTypeShortcut, type IDDictionary } from "../../../Interfaces";
import Logger from "../../../logger";
import { getAutoLanguageOptions, getCurrentLanguage, getLanguageTitle, isValidLanguage, t, type Language } from "../../../useTranslations";
import { SiPlaystation4 } from "react-icons/si";
import { ps3Languages, RPCS3AchievementsProvider } from "./RPCS3AchievementsProvider";
import { toasterToast } from "../../../util";
import { DialogControlsSection, DialogControlsSectionHeader, Field, TextField, DialogButton, Dropdown, Toggle } from "@decky/ui";
import React, { useState } from "react";
import { Markdown } from "../../../markdown";
import { useMetaDeckState } from "../../../MetaDeckState";
import { IdOverrideComponent } from "../../IdOverrideComponent";
import shadPs4Profile from "../../../../../assets/shadps4-profile.jpg";
import { PlayStationAchievementsProvider, type PlayStationAchievementsProviderCache, type PlayStationAchievementsProviderConfig, type PlayStationProvideContext, type PlayStationTrophies, type PlaystationTrophyStatus } from "./PlayStationAchievementsProvider";
import type { MultiIdSerialStationResolver } from "../../../resolvers/MultiId/SerialStation/MultiIdSerialStationResolver";

// https://www.psdevwiki.com/ps3/Languages
const ps4Languages = {
	...ps3Languages,

	'la': '20', // Country
	'ar': '21',
	'ca': '22', // Country (fr-CA)
	'cs': '23',
	'hu': '24',

	'el': '25',
	'ro': '26',
	'th': '27',
	'vi': '28',
	'in': '29',

	'uk': '30'
} as const;

// user_path: Like /home/deck/.local/share/shadPS4/home/<1000>
// language: https://www.psdevwiki.com/ps3/Languages
export interface ShadPS4AchievementsProviderConfig extends PlayStationAchievementsProviderConfig<'shadps4_npwr', keyof typeof ps4Languages>{
	// Like /home/deck/Emulation/storage/shadps4/dlc
	dlcs_path: string;
}

export interface ShadPS4AchievementsProviderCache extends PlayStationAchievementsProviderCache{
	
}

type ShadPS4ProvideContext = PlayStationProvideContext & {
	titleId: string;
	trophyFiles: string[];
};

/**
 * Retrieves trophies from ShadPS4 for installed games and folders, even not yet installed trophies
 * (for games which have not been run yet), and optionally retrieves trophies rarity from PSN
 */
export class ShadPS4AchievementsProvider extends PlayStationAchievementsProvider<'shadps4', keyof typeof ps4Languages, ShadPS4ProvideContext>{
	identifier = "shadps4" as const;
	title = t("providerAchievementsShadPS4");

	logger = new Logger(this.identifier);

	// Try PSN accounts with most PS4 games/trophies in order (https://psnprofiles.com/leaderboard/ps4),
	// since PSN API requires an account to see trophies rarity but the we have no official user here...
	protected psnAccounts = [
		'7532533859249281768',
		'8982354720274779799',
		'2191369749394868808'
	];

	private _rpcs3Provider?: RPCS3AchievementsProvider;
	get rpcs3Provider(): RPCS3AchievementsProvider{
		if(!this._rpcs3Provider){
			this._rpcs3Provider = this.module.providers.find(p => p instanceof RPCS3AchievementsProvider);
			if(!this._rpcs3Provider)
				this._rpcs3Provider = new RPCS3AchievementsProvider(this.module);
		}

		return this._rpcs3Provider;
	}

	get titleIdResolver(): MultiIdSerialStationResolver<"shadps4">{
		return this.state.resolvers.shadps4 as any;
	}

	override get isValid(): boolean {
		return super.isValid && !!this.userPath && !!this.resolvers[0].romsPath;
	}


	get dlcsPath(): string{
		return this.config.dlcs_path;
	}

	set dlcsPath(data: string){
		this.config.dlcs_path = data;
		void this.saveConfig();
	}


	// Adds support for "la" (previously mapped to "es")
	protected getDefaultLanguage(): keyof typeof ps4Languages{
		let lang = getCurrentLanguage();
		
		// Try matching the full language
		if((ps4Languages as any)[lang])
			return lang as any;

		// Try matching specific cases 
		if(lang === "es419")
			return "la";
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
		if(this.userPath && !await call<[string], boolean>("shadps4_check_user_path", this.userPath) && !silent){
			toasterToast(t("shadPs4PathError"), this);

			this.userPath = "";
		}
	}

	private async checkRomsPath(silent = false){
		if(this.resolvers[0].romsPath && !await call<[string], boolean>("shadps4_check_roms_path", this.resolvers[0].romsPath) &&!silent){
			toasterToast(t("shadPs4PathError"), this);

			this.resolvers[0].romsPath = "";
		}
	}

	private async checkDlcsPath(silent = false){
		if(this.dlcsPath && !await call<[string], boolean>("shadps4_check_dlcs_path", this.dlcsPath) && !silent){
			toasterToast(t("shadPs4PathError"), this);

			this.dlcsPath = "";
		}
	}

	override async mount(): Promise<void> {
		await this.checkUserPath();
		await this.checkRomsPath();
		await this.checkDlcsPath();
	}

	protected override async getProvideContext(appId: number, trophyIds?: string[]): Promise<ShadPS4ProvideContext | undefined> {
		let context = await super.getProvideContext(appId, trophyIds);
		if(!context)
			return context;

		let titleId = context.titleIds?.[0];
		if(!titleId){
			this.gameTrophies[appId] = null;
			return undefined;
		}

		context.titleId = titleId;

		// Trophy ids do not match trophy folders/files, so we retrieve both
		// DEV: cache
		const trophyFiles = await call<[string], string[]>('shadps4_get_trophy_dir_files', this.resolvers[0].romsPath + "/" + titleId);
		if(trophyFiles.length !== context.trophyIds.length){
			this.gameTrophies[appId] = null;
			return undefined;
		}

		context.trophyFiles = trophyFiles;

		return context;
	}

	private getTrophyTrpFilePath(context: ShadPS4ProvideContext, trophyIdIndex: number){
		return this.resolvers[0].romsPath + "/" + context.titleId + "/sce_sys/trophy/" + context.trophyFiles[trophyIdIndex];
	}

	protected override async getAllTrophies(context: ShadPS4ProvideContext, trophyIdIndex: number, language: keyof typeof ps4Languages): Promise<[PlayStationTrophies | undefined, boolean]> {
		let trophyId = context.trophyIds[trophyIdIndex];
		
		// Try retrieving the installed trophies first
		let result = await call<[string, string, typeof ps4Languages[keyof typeof ps4Languages]], string>("shadps4_get_all_trophies_installed", this.userPath, trophyId, ps4Languages[language]) ?? null;
		let trophies = JSON.parse(result ?? '{}') as PlayStationTrophies;
		if(trophies.trophies?.length)
			return [trophies, false];

		// If we found nothing we search the game folder
		result = await call<[string, string, typeof ps4Languages[keyof typeof ps4Languages]], string>("shadps4_get_all_trophies_game", this.getTrophyTrpFilePath(context, trophyIdIndex), trophyId, ps4Languages[language]);

		if(result){
			trophies = JSON.parse(result ?? '{}') as PlayStationTrophies;
			if(trophies.trophies?.length)
				return [trophies, true];
		}

		return [undefined, false];
	}

	public override getPsnAccessToken(): Promise<string | undefined> {
		return this.rpcs3Provider.getPsnAccessToken();
	}

	protected override async getTrophyIcon(context: ShadPS4ProvideContext, trophyIdIndex: number, trophyId: string, trophiesFromGameFolder: boolean): Promise<string> {
		// Retrieve from installed folder first, then default to game
		let icon = '';
		if(!trophiesFromGameFolder)
			icon = (await call<[string, string, string], string>("shadps4_get_trophy_icon_installed", this.userPath, context.trophyIds[trophyIdIndex], trophyId)) ?? '';
		
		if(!icon)
			icon = (await call<[string, string], string>("shadps4_get_trophy_icon_game", this.getTrophyTrpFilePath(context, trophyIdIndex), trophyId)) ?? '';

		return icon;
	}

	protected override async getAllTrophiesStatus(context: ShadPS4ProvideContext, trophyIdIndex: number): Promise<Record<string, PlaystationTrophyStatus>> {
		let result = (await call<[string, string], string>("shadps4_get_all_trophies_status", this.userPath, context.trophyIds[trophyIdIndex])) ?? null;
		return JSON.parse(result ?? '{}') as Record<string, PlaystationTrophyStatus>;
	}

	protected override async checkDlcOwned(context: ShadPS4ProvideContext, _trophyIdIndex: number, dlcContentIds: string[]): Promise<boolean> {
		if(!this.dlcsPath)
			return false;

		let contentIds = new Set(dlcContentIds
			.map(c => c.split('-').pop()!)
			.filter(c => !!c));

		for(let content_id of contentIds){
			if(await call<[string, string, string], boolean>("shadps4_check_dlc", this.dlcsPath, context.titleId, content_id))
				return true;
		}

		return false;
	}

	protected override async getDlcIcon(context: ShadPS4ProvideContext, trophyIdIndex: number, groupId: string, trophiesFromGameFolder: boolean): Promise<string> {
		// Retrieve from installed folder first, then default to game
		let icon = '';
		if(!trophiesFromGameFolder)
			icon = (await call<[string, string, string], string>("shadps4_get_group_icon_installed", this.userPath, context.trophyIds[trophyIdIndex], groupId)) ?? '';

		if(!icon)
			icon = (await call<[string, string], string>("shadps4_get_group_icon_game", this.getTrophyTrpFilePath(context, trophyIdIndex), groupId)) ?? '';

		return icon;
	}

	override icon = <SiPlaystation4/>;

	override settingsComponent = () => {
		const { loadingData } = useMetaDeckState();
		const [romsPath, setRomsPath] = useState(this.resolvers[0].romsPath);
		const [userPath, setUserPath] = useState(this.userPath);
		const [language, setLanguage] = useState(this.config.language);

		const [trophyCategories, setTrophyCategories] = useState(this.trophyCategories);
		const [trophySets, setTrophySets] = useState(this.trophySets);
		const [trophySetsSinglePlatinum, setTrophySetsSinglePlatinum] = useState(this.trophySetsSinglePlatinum);
		const [trophyGroups, setTrophyGroups] = useState(this.trophyGroups);

		const [dlcOwnership, setDlcOwnership] = useState(this.dlcOwnership);
		const [dlcsPath, setDlcsPath] = useState(this.dlcsPath);
		const [dlcOverrides, setDlcOverrides] = useState(this.dlcOverrides);

		const romsPathMarkdown = t("shadPs4PathFolderDesc")
			.replace("{shadPs4Path}", '/home/deck/Emulation/roms/ps4')
			.replace("{shadPs4Folder}", 'shortcuts');
		const userPathMarkdown = t("shadPs4PathFolderDesc")
				.replace("{shadPs4Path}", '/home/deck/.local/share/shadPS4/home/<1000>')
				.replace("{shadPs4Folder}", 'savedata') + "  \n" + 
			t("shadPs4UserPathInstructions") + "  \n" + 
			`![ShadPS4 Manage Users](${shadPs4Profile})`;
		const dlcsPathMarkdown = t("shadPs4PathDesc")
			.replace("{shadPs4Path}", '/home/deck/Emulation/storage/shadps4/dlc');

		const languageTitle = (language: keyof typeof ps4Languages) => {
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
			else if(language === 'la')
				finalLanguage = "es419";
			else if(language === 'ca')
				finalLanguage = "fr";
			else
				finalLanguage = language as any;

			return (isValidLanguage(finalLanguage) ? getLanguageTitle(finalLanguage) : finalLanguage) +
				(language === 'en' || language === 'gb' ? ` (${(language === 'gb' ? 'GB' : 'US')})` : 
				(language === 'fr' || language === 'ca' ? ` (${(language === 'fr' ? 'FR' : 'CA')})` : ''));
		};

		return (
			<>
				<DialogControlsSection>
					<DialogControlsSectionHeader>{t("settings")}</DialogControlsSectionHeader>
					<Field
						label={t("romsPath")}
						description={
							<>
								<TextField
									value={romsPath}
									disabled={loadingData.loading}
									onChange={(event) => {
										setRomsPath(event.target.value);
										this.resolvers[0].romsPath = event.target.value; 
									}}/>
								<Markdown>{romsPathMarkdown}</Markdown>
							</>
						}>
						<DialogButton
							disabled={loadingData.loading}
							onClick={async () => {
								let result = await openFilePicker(FileSelectionType.FOLDER, romsPath && romsPath != '/home/deck/Emulation/roms/ps4' ? romsPath : '/home', false, true, undefined, undefined, true, true);
								let resultPath = result.path ?? '';
								setRomsPath(resultPath);
								this.resolvers[0].romsPath = resultPath; 
							}}>
							{t("browse")}
						</DialogButton>
					</Field>
					<Field
						label={t("userPath")}
						description={
							<>
								<TextField
									value={userPath}
									disabled={loadingData.loading}
									onChange={(event) => {
										setUserPath(event.target.value);
										this.userPath = event.target.value; 
									}}/>
								<Markdown>{userPathMarkdown}</Markdown>
							</>
						}>
						<DialogButton
							disabled={loadingData.loading}
							onClick={async () => {
								let result = await openFilePicker(FileSelectionType.FOLDER, userPath && userPath != '/home/deck/.local/share/shadPS4/home/1000' ? userPath : '/home', false, true, undefined, undefined, true, true);
								let resultPath = result.path ?? '';
								setUserPath(resultPath);
								this.userPath = resultPath; 
							}}>
							{t("browse")}
						</DialogButton>
					</Field>
					<Field
						label={t("language")}
						childrenContainerWidth={'fixed'}>
						<Dropdown
							rgOptions={getAutoLanguageOptions(languageTitle(this.getDefaultLanguage()))
								.concat(Object.entries(ps4Languages)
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
						<Field
							label={t("dlcsPath")}
							description={
								<>
									<TextField
										value={dlcsPath}
										disabled={(!dlcOwnership || loadingData.loading)}
										onChange={(event) => {
											setDlcsPath(event.target.value);
											this.dlcsPath = event.target.value; 
										}}/>
									<Markdown>{dlcsPathMarkdown}</Markdown>
								</>
							}>
							<DialogButton
								disabled={loadingData.loading}
								onClick={async () => {
									let result = await openFilePicker(FileSelectionType.FOLDER, dlcsPath && dlcsPath != '/home/deck/Emulation/storage/shadps4/dlc' ? dlcsPath : '/home', false, false, undefined, undefined, true, true);
									let resultPath = result.path ?? '';
									setDlcsPath(resultPath);
									this.dlcsPath = resultPath; 
								}}>
								{t("browse")}
							</DialogButton>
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