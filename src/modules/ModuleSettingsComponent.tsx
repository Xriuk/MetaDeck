import {FC, useState} from "react";
import {
	DialogBody,
	DialogButton,
	DialogControlsSection,
	DialogControlsSectionHeader,
	Field,
	Navigation,
	Toggle
} from "@decky/ui";
import {Module} from "./Module";
import {Provider} from "./Provider";
import {useMetaDeckState} from "../MetaDeckState";
import {t} from "../useTranslations";
import { ExcludeAppComponent } from "../components/ExcludeAppComponent";
import { IdOverrideComponent } from "../components/IdOverrideComponent";

export interface ModuleSettingsProps{
	module: Module<any, Provider<any, any>>;
}

export const ModuleSettingsComponent: FC<ModuleSettingsProps> = ({module}) => {
	const {loadingData} = useMetaDeckState();

	const [enabled, setEnabled] = useState(module.enabled);
	const [overrides, setOverrides] = useState(module.providerOverrides);
	const [excluded, setExcluded] = useState(module.excludedAppsSelf);

	const providers = Promise.resolve(module.providers.map(p => ({
		title: p.title,
		id: p.identifier
	})));

	return (
		<DialogBody>
			<DialogControlsSection>
				<Field
					label={t("settingsEnabled")}
					description={t("settingsEnabledDesc")}>
					<Toggle
						value={enabled}
						disabled={loadingData.loading}
						onChange={async (checked) => {
							setEnabled(checked);
							if(checked != module.enabled){
								if(checked)
									await module.mount();
								else
									await module.dismount();
							}
							module.enabled = checked;
						}}/>
				</Field>
			</DialogControlsSection>
			
			<DialogControlsSection>
				<Field label={t("settingsModuleProvider").replace("{data}", module.title)}>
					<DialogButton
						onClick={() => {
							Navigation.CloseSideMenus();
							Navigation.Navigate(`/metadeck/${module.identifier}`);
						}}>
						{t("settingsProvider")}
					</DialogButton>
				</Field>
			</DialogControlsSection>

			<module.settingsComponent/>

			<DialogControlsSection>
				<DialogControlsSectionHeader>{t("settingsProviderOverrides")}</DialogControlsSectionHeader>
				<IdOverrideComponent
					description={t("settingsProviderOverridesDesc")}
					source={module}
					value={overrides}
					disabled={loadingData.loading}
					onChange={(value) => {
						let oldValue = module.providerOverrides;
						setOverrides(value as any);
						module.providerOverrides = value as any;
						void module.onOverridesChange(oldValue, value as any);
					}}
					resultsForApp={_ => providers}
					defaultResults={(results, appId) => {
						let selected = module.providerOverrides[appId];
						return Promise.resolve(selected ? results.filter(r => r.id === selected) : []);
					}} />
			</DialogControlsSection>

			<DialogControlsSection>
				<DialogControlsSectionHeader>{t("settingsExclusions")}</DialogControlsSectionHeader>
				<ExcludeAppComponent
					source={module}
					value={excluded}
					disabled={loadingData.loading}
					onChange={(value) => {
						let oldValue = module.excludedAppsSelf;
						setExcluded(value);
						module.excludedAppsSelf = value;
						void module.onExcludedChange(oldValue, value);
					}} />
			</DialogControlsSection>
		</DialogBody>
	)
}