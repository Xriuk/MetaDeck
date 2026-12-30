import type { EntryData, IDDictionary, AchievementsData } from "../../../Interfaces";
import type Logger from "../../../logger";
import { closestWithLimit, getAppDetails } from "../../../util";
import type { ProviderConfig, ProviderCache } from "../../Provider";
import { AchievementsProvider } from "../AchievementsProvider";
import { useState } from "react";
import { DialogControlsSection, DialogControlsSectionHeader, Field, SliderField } from "@decky/ui";
import { IdOverrideComponent } from "../../../components/IdOverrideComponent";
import { useMetaDeckState } from "../../../MetaDeckState";
import { t } from "../../../useTranslations";
import React from "react";

export interface FuzzySearchAchievementsProviderConfig extends ProviderConfig{
	fuzziness: number;
	overrides: IDDictionary;
}

export interface FuzzySearchAchievementsProviderCache extends ProviderCache{

}

export abstract class FuzzySearchAchievementsProvider<Identifier extends "rockstar">
	extends AchievementsProvider<Identifier>{

	abstract logger: Logger;

	get overrides(): IDDictionary{
		return this.config.overrides;
	}

	set overrides(data: IDDictionary){
		this.config.overrides = data;
		void this.saveConfig();
	}

	get fuzziness(): number{
		return this.config.fuzziness;
	}

	set fuzziness(fuzziness: number){
		this.config.fuzziness = fuzziness;
		void this.saveConfig();
	}

	override test(appId: number): Promise<boolean>{
		if (this.overrides[appId] === 0)
			return Promise.resolve(false);

		// We return true to not double search, as we'll do it inside provide
		return Promise.resolve(true);
	}

	provide(appId: number): Promise<AchievementsData | undefined>{
		if(this.overrides[appId] === 0)
			return Promise.resolve(undefined);

		return this.throttle(() => this.getAchievementsForGame(appId));
	}

	protected abstract search(title: string): Promise<AchievementsData[]>;

	// Used to retrieve initial data for all the results in search and more specific data here if needed
	protected enrichAchievementsForGame(_appId: number, _game: AchievementsData): Promise<void>{
		return Promise.resolve();
	}

	protected async pickDefaultEntry<Entry extends EntryData>(results: Entry[], appId: number): Promise<Entry[]>{
		const details = await getAppDetails(appId);
		if(!details)
			return [];

		const display_name = details.strDisplayName;
		const names = results.map(value => value.title);
		const closest_name = closestWithLimit(this.fuzziness, display_name, names);

		return results.filter(value => value.title === closest_name);
	}

	protected async getAchievementsForGame(appId: number): Promise<AchievementsData | undefined>{
		if(this.overrides[appId] === 0)
			return undefined;

		const details = await getAppDetails(appId);
		if(!details)
			return undefined;

		this.logger.debug(`Fetching achievements for game ${appId}`);

		const results = await this.getAllAchievementsForGame(appId);
		if (!results.length)
			return undefined;

		this.logger.debug("Results", results);

		const data_id = this.overrides[appId];
		this.logger.debug("data_id", data_id);

		let games: AchievementsData[];
		if (data_id === undefined){
			games = await this.pickDefaultEntry(results, appId);

			this.logger.debug(games[0]?.title ?? "", results.map(value => value.title));
			this.logger.debug("Games", games);
		}
		else
			games = results.filter(value => value.id === data_id);

		const game = games[0];
		if (game)
			await this.enrichAchievementsForGame(appId, game);

		this.logger.debug(game);

		return game;
	}

	protected async getAllAchievementsForGame(appId: number): Promise<AchievementsData[]>{
		if(this.overrides[appId] === 0)
			return [];

		const details = await getAppDetails(appId);
		if(!details)
			return [];

		return await this.search(details.strDisplayName);
	}

	override settingsComponent = () => {
		const { loadingData } = useMetaDeckState();
		const [fuzziness, setFuzziness] = useState(this.fuzziness);
		const [overrides, setOverrides] = useState(this.overrides);
		return (
			<>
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