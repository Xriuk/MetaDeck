import {MetaDeckState} from "./MetaDeckState";
import Logger from "./logger";
import {systemClock} from "./System";
import {call} from "@decky/api";
import {ModuleCaches, ModuleConfigs} from "./modules/Module";
import {merge} from "lodash-es";
import { Mutex } from "async-mutex";
import type { ResolverConfigs, ResolverCaches } from "./resolvers/Resolver";
import { version } from "@decky/pkg";
import type { EntryData } from "./Interfaces";
import type { SteamAppAchievement } from "./SteamTypes";
import { sleep } from "@decky/ui";
import { ps3Languages } from "./modules/achievements/providers/RPCS3AchievementsProvider";

export type ConfigData = {
	version: string; // Plugin version
	excluded_apps: number[];
	modules: ModuleConfigs;
	resolvers: ResolverConfigs;
}

export type CacheData = {
	version: string; // Plugin version
	modules: ModuleCaches;
	resolvers: ResolverCaches;
}

export class Settings
{
	private readonly state: MetaDeckState;
	private readonly logger: Logger;

	private readonly packet_size: number = 8000; // chars

	static readonly defaultConfig: ConfigData = {
		version: version,
		excluded_apps: [],
		modules: {
			metadata: {
				enabled: true,
				type_override: true,
				descriptions: true,
				release_date: true,
				associations: true,
				categories: true,
				markdown: true,
				title_header: true,
				rating: true,
				install_size: true,
				install_date: true,
				excluded_apps: [],
				providers_overrides: {},
				providers: {
					dbox: {
						enabled: true,
						excluded_apps: [],
						language: null,
						resolvers: {
							xenia_marketplace: {
								enabled: true
							}
						}
					},
					serialstation: {
						enabled: true,
						excluded_apps: [],
						language: null,
						resolvers: {
							rpcs3: {
								enabled: true
							},
							shadps4: {
								enabled: true
							}
						}
					},
					titledb: {
						enabled: true,
						excluded_apps: [],
						language: null,
						resolvers: {
							ryujinx_titleid: {
								enabled: true
							}
						}
					},
					gametdb: {
						enabled: true,
						excluded_apps: [],
						language: null,
						resolvers: {
							dolphin: {
								enabled: true
							},
							cemu: {
								enabled: true
							},
							ryujinx_serial: {
								enabled: true
							},
							rpcs3: {
								enabled: true
							}
						}
					},
					gog: {
						enabled: true,
						language: null,
						excluded_apps: [],
						resolvers: {
							gog_junk: {
								enabled: true
							},
							gog_nsl: {
								enabled: true
							},
							gog_heroic: {
								enabled: true
							}
						}
					},
					steam: {
						enabled: true,
						fuzziness: 5,
						overrides: {},
						language: null,
						excluded_apps: [],
						resolvers: {}
					},
					lizardbyte: {
						enabled: true,
						fuzziness: 5,
						overrides: {},
						excluded_apps: [],
						resolvers: {}
					},
					rawg: {
						enabled: true,
						fuzziness: 5,
						overrides: {},
						api_key: '',
						excluded_apps: [],
						resolvers: {}
					},
					ra: {
						enabled: true,
						excluded_apps: [],
						resolvers: {}
					},
					flathub: {
						enabled: true,
						excluded_apps: [],
						language: null,
						resolvers: {
							flatpak: {
								enabled: true
							}
						}
					},
					emulationgeneralwiki: {
						enabled: true,
						excluded_apps: [],
						resolvers: {}
					},
					eaapp: {
						enabled: true,
						locale: null,
						excluded_apps: [],
						resolvers: {
							ea_gameslug_nsl: {
								enabled: true
							}
						}
					}
				}
			},
			compatdata: {
				enabled: true,
				verified: true,
				notes: true,
				test_results: true,
				date: true,
				excluded_apps: [],
				providers_overrides: {},
				providers: {
					pcsx2: {
						enabled: true,
						excluded_apps: [],
						resolvers: {
							pcsx2: {
								enabled: true
							}
						}
					},
					rpcs3: {
						enabled: true,
						excluded_apps: [],
						resolvers: {
							rpcs3: {
								enabled: true
							}
						}
					},
					shadps4: {
						enabled: true,
						excluded_apps: [],
						resolvers: {
							shadps4: {
								enabled: true
							}
						}
					},
					vita3k: {
						enabled: true,
						excluded_apps: [],
						resolvers: {
							vita3k: {
								enabled: true
							}
						}
					},
					xenia: {
						enabled: true,
						excluded_apps: [],
						resolvers: {
							xenia: {
								enabled: true
							}
						}
					},
					dolphin: {
						enabled: true,
						fuzziness: 5,
						overrides: {},
						excluded_apps: [],
						resolvers: {
							dolphin: {
								enabled: true
							}
						}
					},
					cemu: {
						enabled: true,
						fuzziness: 5,
						overrides: {},
						excluded_apps: [],
						resolvers: {}
					},
					emulationgeneralwiki: {
						enabled: true,
						fuzziness: 5,
						overrides: {},
						excluded_apps: [],
						resolvers: {}
					},
					emudeck: {
						enabled: true,
						fuzziness: 5,
						overrides: {},
						excluded_apps: [],
						resolvers: {}
					},
					apps: {
						enabled: true,
						app_collections: [],
						excluded_apps: [],
						resolvers: {}
					}
				}
			},
			achievements: {
				enabled: true,
				category: true,
				overlay_menu: true,
				dlc_ribbon: true,
				excluded_apps: [],
				providers_overrides: {},
				providers: {
					ra: {
						enabled: true,
						username: '',
						api_key: '',
						points: true,
						achievement_types: true,
						parent_sets: true,
						subsets: true,
						subsets_sets: true,
						excluded_apps: [],
						resolvers: {
							ra: {
								enabled: true
							}
						}
					},
					rpcs3: {
						enabled: true,
						user_path: '/home/deck/Emulation/storage/rpcs3/dev_hdd0/home/00000001',
						language: null,
						trophy_categories: true,
						psn_npsso: '',
						trophy_sets: true,
						trophy_sets_single_platinum: true,
						trophy_groups: true,
						dlc_ownership: true,
						dlc_overrides: {},
						excluded_apps: [],
						resolvers: {
							rpcs3_npwr: {
								enabled: true
							}
						}
					},
					shadps4: {
						enabled: true,
						user_path: '/home/deck/.local/share/shadPS4/home/1000',
						language: null,
						trophy_categories: true,
						trophy_sets: true,
						trophy_sets_single_platinum: true,
						trophy_groups: true,
						dlc_ownership: true,
						dlcs_path: '/home/deck/Emulation/storage/shadps4/dlc',
						dlc_overrides: {},
						excluded_apps: [],
						resolvers: {
							shadps4_npwr: {
								enabled: true
							}
						}
					},
					vita3k: {
						enabled: true,
						user_path: '/home/deck/Emulation/storage/Vita3K/ux0/user/00',
						language: null,
						trophy_categories: true,
						trophy_sets: true,
						trophy_sets_single_platinum: true,
						trophy_groups: true,
						dlc_ownership: true,
						dlc_overrides: {},
						excluded_apps: [],
						resolvers: {
							vita3k_npwr: {
								enabled: true
							}
						}
					},
					xenia: {
						enabled: true,
						user_path: null, // Will try auto-detecting if single profile
						language: null,
						openxbl_api_key: '',
						gamerscore: true,
						description_locked: null,
						achievement_types: false, // Weird categories, we'll disable them by default
						dlcs: true,
						title_updates: true, // Separate categories but not DLCs
						ta_flags: true,
						ta_hide_unachievable: true,
						ta_fuzziness: 15, // Allows adding " (Xbox 360)" to the game name
						ta_overrides: {},
						dbox_fuzziness: 15, // Allows mapping "<Name> Map Pack" to just "<Name>"
						dbox_overrides: {},
						dlc_ownership: true,
						dlc_overrides: {},
						excluded_apps: [],
						resolvers: {
							xenia: {
								enabled: true
							}
						}
					},
					gog: {
						enabled: true,
						auth_code: '',
						language_set: true,
						rarity_levels: true,
						excluded_apps: [],
						resolvers: {
							gog_junk: {
								enabled: true
							},
							gog_nsl: {
								enabled: true
							},
							gog_heroic: {
								enabled: true
							}
						}
					},
					eaapp: {
						enabled: true,
						nx_mpcid_cookie: '',
						sid_cookie: '',
						locale: null,
						excluded_apps: [],
						resolvers: {
							ea_offerid_nsl: {
								enabled: true
							}
						}
					},
					rockstar: {
						enabled: true,
						fuzziness: 10,
						overrides: {},
						rsso_nzbk90j8nn_cookie: '',
						rmt_cookie: '',
						fingerprint: '',
						language: null,
						points: true,
						description_howto: null,
						excluded_apps: [],
						resolvers: {}
					}
				}
			}
		},
		resolvers: {
			ra: {},
			pcsx2: {},
			rpcs3: {},
			rpcs3_npwr: {
				hdd_path: '/home/deck/Emulation/storage/rpcs3/dev_hdd0'
			},
			shadps4: {},
			shadps4_npwr: {
				roms_path: '/home/deck/Emulation/roms/ps4'
			},
			vita3k: {},
			vita3k_npwr: {
				ux0_path: '/home/deck/Emulation/storage/Vita3K/ux0',
			},
			xenia: {},
			xenia_marketplace: {},
			dolphin: {},
			cemu: {},
			ryujinx_titleid: {},
			ryujinx_serial: {},
			gog_nsl: {},
			gog_junk: {},
			gog_heroic: {},
			ea_offerid_nsl: {
				overrides: {}
			},
			ea_gameslug_nsl: {
				overrides: {}
			},
			flatpak: {}
		}
	};

	static readonly defaultCache: CacheData = {
		version: version,
		modules: {
			metadata: {
				data: {},
				data_providers: {},
				providers: {
					gog: {},
					steam: {},
					rawg: {},
					gametdb: {},
					lizardbyte: {},
					ra: {},
					titledb: {},
					dbox: {},
					serialstation: {},
					flathub: {},
					emulationgeneralwiki: {},
					eaapp: {}
				}
			},
			compatdata: {
				data: {},
				data_providers: {},
				providers: {
					emudeck: {},
					pcsx2: {},
					rpcs3: {},
					shadps4: {},
					vita3k: {},
					xenia: {},
					dolphin: {},
					cemu: {},
					emulationgeneralwiki: {},
					apps: {}
				}
			},
			achievements: {
				data: {},
				data_providers: {},
				providers: {
					ra: {
						game_info: {}
					},
					rpcs3: {
						game_trophies: {}
					},
					shadps4: {
						game_trophies: {}
					},
					vita3k: {
						game_trophies: {}
					},
					xenia: {
						game_achievements: {}
					},
					gog: {},
					eaapp: {
						info: {}
					},
					rockstar: {
						accomplishments: {}
					}
				}
			}
		},
		resolvers: {
			gog_junk: {},
			gog_nsl: {},
			gog_heroic: {},
			dolphin: {
				game_id6s: {}
			},
			cemu: {
				game_codes: {}
			},
			ryujinx_titleid: {
				title_ids: {},
				ryujinx_prod_keys: undefined
			},
			// Not used, uses ryujinx_titleid above instead
			ryujinx_serial: {
				title_ids: {},
				ryujinx_prod_keys: undefined
			},
			pcsx2: {
				title_ids: {}
			},
			rpcs3: {
				title_ids: {}
			},
			rpcs3_npwr: {
				npwr_ids: {}
			},
			// Not used, uses shadps4_npwr below instead
			shadps4: {
				title_ids: {}
			},
			shadps4_npwr: {
				title_ids: {},
				npwr_ids: {}
			},
			// Not used, uses vita3k_npwr below instead
			vita3k: {
				title_ids: {}
			},
			vita3k_npwr: {
				title_ids: {},
				npwr_ids: {}
			},
			// Not used, uses xenia_marketplace below instead
			xenia: {
				title_ids: {}
			},
			xenia_marketplace: {
				title_ids: {},
				product_ids: {}
			},
			ra: {
				hashes: {}
			},
			flatpak: {},
			ea_offerid_nsl: {},
			ea_gameslug_nsl: {}
		}
	};

	configData: ConfigData = merge({}, Settings.defaultConfig);
	private readonly configMutex = new Mutex();
	private configRead = false; // To avoid writing before reading
	private configAllowSaving = 0;

	cacheData: CacheData = merge({}, Settings.defaultCache);
	private readonly cacheMutex = new Mutex();
	private cacheRead = false; // To avoid writing before reading
	private cacheAllowSaving = 0;

	constructor(state: MetaDeckState){
		this.state = state;
		this.logger = new Logger("Settings");
	}


	private createProxy<T extends object>(targetObj: T, name: string): T{
		const self: Settings = this;

		const createHandler = <T>(path: string[] = []) => ({
			get: (target: T, key: keyof T): any => {
				if (key == 'isProxy')
					return true;

				if (typeof target[key] === 'object' && target[key] != null){
					return new Proxy(
						target[key],
						createHandler<any>([...path, key as string])
					);
				}

				return target[key];
			},
			set: (target: T, key: keyof T, value: any) =>  {
				self.logger.debug(`Setting ${name} ${[...path, key]} to: `, value);

				target[key] = value;

				self.state.notifyUpdate();
				return true;
			},
			deleteProperty: (target: T, key: keyof T) => {
				self.logger.debug(`Deleting ${name} ${[...path, key]}`);

				delete target[key];

				self.state.notifyUpdate();
				return true;
			}
		});

		return new Proxy(targetObj, createHandler<T>() as any);
	}

	public get config(): ConfigData{
		return this.createProxy(this.configData, 'config');
	}

	public get cache(): CacheData{
		return this.createProxy(this.cacheData, 'cache');
	}
	

	public async readSettings(): Promise<void>{
		this.logger.debug("Reading settings...");
		const start = systemClock.getTimeMs();
		await this.readConfig();
		await this.readCache();
		const end = systemClock.getTimeMs();
		this.logger.debug("Read settings in " + (end - start) + "ms");
	}

	public async writeSettings(): Promise<void>{
		this.logger.debug("Writing settings...");
		const start = systemClock.getTimeMs();
		await this.writeConfig();
		await this.writeCache();
		const end = systemClock.getTimeMs();
		this.logger.debug("Wrote settings in " + (end - start) + "ms");
	}


	private async readConfig(): Promise<void>{
		const release = await this.configMutex.acquire();
		try{
			this.logger.debug("Reading config...");
			const start = systemClock.getTimeMs();

			let buffer = "";
			try{
				// If length -1 is returned we are already reading or writing (probably a plugin reload)
				let retry = 0;
				let sleep_ms = 2000;
				let length: number;
				do{
					length = await call<[number], number>("start_read_config", this.packet_size);
					if(length < 0){
						this.logger.debug("Config read/write already in progress, retrying", retry);
						retry++;
						await sleep(sleep_ms);
						sleep_ms *= 2;
					}
				}
				while(length < 0 && retry < 5);
				if(length < 0)
					throw new Error("Could not read config, maximum retries exceeded");

				for (let i = 0; i < length; i++){
					buffer += await call<[number], string>("read_config", i);
				}
				this.logger.debug("Config buffer", buffer);
			}
			catch(e){
				this.logger.error("Error while reading config", e);
			}

			let savedData: ConfigData = JSON.parse(buffer || "{}");

			// Migrate versions if needed
			if(savedData.version != version){
				// If we have no version we assume 4.0.0
				if(!savedData.version)
					savedData.version = "4.0.0";

				// If we are lower than 4.2.0 and we have achievement types set to true we disable TA flags
				if(savedData.modules?.achievements?.providers?.xenia?.achievement_types &&
					savedData.version.localeCompare("4.2.0", undefined, { numeric: true }) < 0){
					
					this.logger.debug("Migrating Xenia achievements provider achievement types/TA flags");

					savedData.modules.achievements.providers.xenia.ta_flags = false;
				}

				// If we are lower than 4.2.0 we migrate RPCS3 language to language instead of number
				if(savedData.modules?.achievements?.providers?.rpcs3?.language &&
					savedData.version.localeCompare("4.2.0", undefined, { numeric: true }) < 0){
					
					this.logger.debug("Migrating RPCS3 achievements provider language");

					savedData.modules.achievements.providers.rpcs3.language = (ps3Languages[savedData.modules.achievements.providers.rpcs3.language] as any)
						?? 'en';
				}
			}
			savedData.version = version;

			this.configData = merge({}, Settings.defaultConfig, savedData);
			const end = systemClock.getTimeMs();
			this.logger.debug("Read config in " + (end - start) + "ms", this.configData);

			this.configRead = true;
		}
		finally{
			release();
		}
	}

	public async writeConfig(): Promise<void>{
		const release = await this.configMutex.acquire();
		try{
			if(!this.configRead || this.configAllowSaving)
				return;

			this.logger.debug("Writing config...");
			const start = systemClock.getTimeMs();

			const buffer = JSON.stringify(this.configData);
			const chunks = Math.ceil(buffer.length / this.packet_size);

			// If false is returned we are already reading or writing (probably a plugin reload)
			let retry = 0;
			let sleep_ms = 2000;
			while(!await call<[number], boolean>("start_write_config", chunks)){
				if(retry >= 5)
					throw new Error("Could not write config, maximum retries exceeded");

				this.logger.debug("Config read/write already in progress, retrying", retry);
				retry++;
				await sleep(sleep_ms);
				sleep_ms *= 2;
			}

			for (let i = 0; i < chunks; i++){
				const data = buffer.slice(i * this.packet_size, (i + 1) * this.packet_size);
				await call<[number, string], void>("write_config", i, data);
			}

			const end = systemClock.getTimeMs();
			this.logger.debug("Wrote config in " + (end - start) + "ms", this.configData);
		}
		finally{
			release();
		}
	}


	private async readCache(): Promise<void>{
		const release = await this.cacheMutex.acquire();
		try{
			this.logger.debug("Reading cache...");
			const start = systemClock.getTimeMs();

			let buffer = "";
			try{
				// If length -1 is returned we are already reading or writing (probably a plugin reload)
				let retry = 0;
				let sleep_ms = 2000;
				let length: number;
				do{
					length = await call<[number], number>("start_read_cache", this.packet_size);
					if(length < 0){
						this.logger.debug("Cache read/write already in progress, retrying", retry);
						retry++;
						await sleep(sleep_ms);
						sleep_ms *= 2;
					}
				}
				while(length < 0 && retry < 5);
				if(length < 0)
					throw new Error("Could not read cache, maximum retries exceeded");

				for (let i = 0; i < length; i++){
					buffer += await call<[number], string>("read_cache", i);
				}
				this.logger.debug("Cache buffer", buffer);
			}
			catch(e){
				this.logger.error("Error while reading cache", e);
			}

			let savedData: CacheData = JSON.parse(buffer || "{}");

			// Migrate versions if needed
			if(savedData.version != version){
				// If we have no version we assume 4.0.0
				if(!savedData.version)
					savedData.version = "4.0.0";

				// If we are lower than 4.1.0 we upgrade achievements cache to use sets
				if(savedData.modules?.achievements?.data &&
					savedData.version.localeCompare("4.1.0", undefined, { numeric: true }) < 0){

					this.logger.debug("Migrating achievements cache to include achievement sets");

					for(let appId in savedData.modules.achievements.data){
						let oldData: EntryData & {
							achievements: SteamAppAchievement[];
						} | null = savedData.modules.achievements.data[appId] as any;
						if(!oldData)
							continue;

						savedData.modules.achievements.data[appId] = {
							id: oldData.id,
							title: oldData.title,
							groups: [{
								name: '',
								achievements: oldData.achievements
							}]
						};
					}
				}

				// If we are lower than 4.2.0 we move xenia resolver cache to xenia_marketplace,
				// and convert dates from seconds to strings
				if(savedData.version.localeCompare("4.2.0", undefined, { numeric: true }) < 0){
					if(Object.keys(savedData.resolvers?.xenia?.title_ids ?? {}).length){
						this.logger.debug("Migrating Xenia resolver cache");

						savedData.resolvers.xenia_marketplace ??= {} as any;
						savedData.resolvers.xenia_marketplace.title_ids = savedData.resolvers.xenia.title_ids;
						savedData.resolvers.xenia.title_ids = {};
					}

					if(Object.values(savedData.modules.metadata.data).some(d => d?.release_date || d?.install_date)){
						this.logger.debug("Migrating Metadata dates cache");

						for(let entry of Object.values(savedData.modules.metadata.data)){
							if(entry?.release_date)
								entry.release_date = new Date((entry.release_date as unknown as number) * 1000).toISOString();
							if(entry?.install_date)
								entry.install_date = new Date((entry.install_date as unknown as number) * 1000).toISOString();
						}
					}
				}
			}
			savedData.version = version;

			this.cacheData = merge({}, Settings.defaultCache, savedData);
			const end = systemClock.getTimeMs();
			this.logger.debug("Read cache in " + (end - start) + "ms", this.cacheData);

			this.cacheRead = true;
		}
		finally{
			release();
		}
	}

	public async writeCache(): Promise<void>{
		const release = await this.cacheMutex.acquire();
		try{
			if(!this.cacheRead || this.cacheAllowSaving)
				return;

			this.logger.debug("Writing cache...");
			const start = systemClock.getTimeMs();

			const buffer = JSON.stringify(this.cacheData);
			const chunks = Math.ceil(buffer.length / this.packet_size);

			// If false is returned we are already reading or writing (probably a plugin reload)
			let retry = 0;
			let sleep_ms = 2000;
			while(!await call<[number], boolean>("start_write_cache", chunks)){
				if(retry >= 5)
					throw new Error("Could not write cache, maximum retries exceeded");

				this.logger.debug("Cache read/write already in progress, retrying", retry);
				retry++;
				await sleep(sleep_ms);
				sleep_ms *= 2;
			}

			for (let i = 0; i < chunks; i++){
				const data = buffer.slice(i * this.packet_size, (i + 1) * this.packet_size);
				await call<[number, string], void>("write_cache", i, data);
			}

			const end = systemClock.getTimeMs();
			this.logger.debug("Wrote cache in " + (end - start) + "ms", this.cacheData);
		}
		finally{
			release();
		}
	}


	public async runInDisabledSaveState<TReturn>(action: () => Promise<TReturn>): Promise<TReturn>{
		let releaseConfig = await this.configMutex.acquire();
		try{
			this.configAllowSaving++;
		}
		finally{
			releaseConfig();
		}

		try{
			let releaseCache = await this.cacheMutex.acquire();
			try{
				this.cacheAllowSaving++;
			}
			finally{
				releaseCache();
			}
			
			try{
				return await action();
			}
			finally{
				releaseCache = await this.cacheMutex.acquire();
				try{
					this.cacheAllowSaving--;
					if(this.cacheAllowSaving < 0){
						this.logger.warn("cacheAllowSaving was not 0 when restoring");
						this.cacheAllowSaving = 0;
					}
				}
				finally{
					releaseCache();
				}
			}
		}
		finally{
			releaseConfig = await this.configMutex.acquire();
			try{
				this.configAllowSaving--;
				if(this.configAllowSaving < 0){
					this.logger.warn("configAllowSaving was not 0 when restoring");
					this.configAllowSaving = 0;
				}
			}
			finally{
				releaseConfig();
			}
		}
	}
}