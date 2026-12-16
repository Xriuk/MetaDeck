import { MdApps } from "react-icons/md";
import { CompatdataProvider } from "../CompatdataProvider";
import type { ProviderCache, ProviderConfig } from "../../Provider";
import { getAppDetails } from "../../../util";
import { getLaunchCommand, isEmulator, isFlatpakApp } from "../../../shortcuts";
import { SteamDeckCompatCategory, type CompatdataData } from "../../../Interfaces";
import { t } from "../../../useTranslations";
import { DialogButton, DialogControlsSection, DialogControlsSectionHeader, Dropdown, Field, Focusable, SteamSpinner, type DropdownOption } from "@decky/ui";
import { useEffect, useState } from "react";
import { useMetaDeckState } from "../../../MetaDeckState";
import React from "react";
import { FaPlus, FaTrash } from "react-icons/fa";

interface CollectionEntry{
	label: string;
	collectionId: string;
}

export interface AppsCompatdataProviderConfig extends ProviderConfig{
	app_collections: string[]; // SteamCollection.ids of collections to be marked as apps
}

export interface AppsCompatdataProviderCache extends ProviderCache{

}

// Marks installed apps as compatible, or hides the compatdata info
export class AppsCompatdataProvider extends CompatdataProvider<'apps'>{
	identifier = "apps" as const;
	title = t("providerCompatdataApps");

	get appCollections(): string[]{
		return this.config.app_collections;
	}

	set appCollections(app_collections: string[]){
		this.config.app_collections = app_collections;
		void this.saveConfig();
	}

	override async test(appId: number, _external?: boolean): Promise<boolean> {
		const details = await getAppDetails(appId);
		if (!details)
			return false;
		
		const launchCommand = getLaunchCommand(details);
		return isFlatpakApp(launchCommand) || isEmulator(launchCommand) ||
			this.appCollections.some(c => collectionStore.userCollections.find(cc => cc.id === c)?.apps.has(appId));
	}

	override provide(appId: number): Promise<CompatdataData | undefined> {
		return Promise.resolve({
			title: '',
			id: appId,

			deck_compat_category: SteamDeckCompatCategory.VERIFIED,
			frame_compat_category: SteamDeckCompatCategory.VERIFIED
		});
	}

	override icon = <MdApps/>;

	override settingsComponent = () => {
		const { loadingData } = useMetaDeckState();
		const [appCollections, setAppCollections] = useState(this.appCollections);

		const [collection, setCollection] = useState<string>();
		const [collectionOptions, setCollectionOptions] = useState<DropdownOption[]>([]);
		const [entries, setEntries] = useState<CollectionEntry[]>([]);
		const [loaded, setLoaded] = useState(false);

		useEffect(() => {
			(() => {
				setLoaded(false);
				const ret: CollectionEntry[] = Array.from(new Set(appCollections)).map(c => ({
					label: collectionStore.userCollections.find(cc => cc.id === c)?.displayName || '<unknown>',
					collectionId: c
				}));
				setEntries(ret);
				setLoaded(true);
				this.module.logger.debug("Loaded", ret);
			})()
		}, [appCollections]);

		useEffect(() => {
			setCollectionOptions(collectionStore.userCollections
				.filter(coll => !Object.values(entries).some((value) => value.collectionId === coll.id))
				.map(coll => ({
					label: coll.displayName,
					data: coll.id
				}))
			);
		}, [entries]);

		const onChange = (collectionIds: string[]) => {
			setAppCollections(collectionIds);
			this.appCollections = collectionIds;
		};

		return (
			<>
				<DialogControlsSection>
					<DialogControlsSectionHeader>{t("appsCollections")}</DialogControlsSectionHeader>
					<Field
						label={t("appsCollections")}
						description={t("appsCollectionsDesc")}
						childrenLayout={"below"}
						bottomSeparator={"thick"}
					>
						<Focusable
							style={{
								display: "flex",
								marginLeft: "auto",
								height: "40px"
							}}
						>
							<div style={{height: '40px', minWidth: '120px', marginRight: '10px', flexGrow: "2"}}>
								<Dropdown
									disabled={loadingData.loading}
									rgOptions={collectionOptions}
									selectedOption={collection}
									onChange={(value) => setCollection(value.data)}
								/>
							</div>
							<DialogButton
								disabled={loadingData.loading}
								style={{
									height: '40px',
									width: '40px',
									padding: '10px 12px',
									minWidth: '40px',
									display: 'flex',
									flexDirection: 'column',
									justifyContent: 'center',
								}}
								onClick={() => {
									const obj = (entries);
									if(collection && !obj.some(o => o.collectionId === collection)){
										obj.push({
											label: collectionStore.userCollections.find(c => c.id === collection)?.displayName ?? "<unknown>",
											collectionId: collection
										});
										onChange(obj.map(e => e.collectionId));
									}
								}}>
								<FaPlus/>
							</DialogButton>
						</Focusable>
					</Field>

					{loaded ? <>
						{
							entries
								.sort((a, b) => a.label.localeCompare(b.label))
								.map((entry) =>

								<Field
									label={entry.label}
									childrenLayout={"inline"}
									bottomSeparator={"standard"}
								>
									<Focusable
										style={{
											display: "flex",
											marginLeft: "auto",
											height: "40px",
											alignItems: "center"
										}}
									>
										<DialogButton
											style={{
												height: '40px',
												width: '40px',
												padding: '10px 12px',
												minWidth: '40px',
												display: 'flex',
												flexDirection: 'column',
												justifyContent: 'center',
											}}
											disabled={loadingData.loading}
											onClick={() => {
												const obj = (entries);
												const index = obj.findIndex(e => e.collectionId === entry.collectionId);
												if(index !== -1){
													obj.splice(index, 1);
													onChange(obj.map(e => e.collectionId));
												}
												setCollection(undefined);
											}}
										>
											<FaTrash/>
										</DialogButton>
									</Focusable>
								</Field>
							)
						}
					</> : <SteamSpinner/>}
				</DialogControlsSection>
			</>
		)
	}
}