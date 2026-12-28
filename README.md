Decky Loader Steam Deck, Steam Machine and Steam Frame Plugin for viewing metadata, achievements (also supports achievement sets!) and compatibility for Non-Steam games inside your game's app page just like with Steam games.


## How to install

- Download [latest MetaDeck.zip available in Releases](https://github.com/Xriuk/MetaDeck/releases/latest) and install it via Developer settings on Decky.
- Also available via [DeckyHub](https://deckyhub.com/plugins/metadeck.html).


## Screenshots

#### Metadata and compatibility
![Metadata and compatdata](./assets/metadata-compatdata.jpg)

#### Compatibility, tests and notes
PCSX2 (Verified = Playable or Perfect via official compatibility list) with compatibility test results (control glyphs, resolutions and minor issues for non-Perfect games)
![Compatdata tests](./assets/compatdata-tests.jpg)
DuckStation (Playable = EmuDeck user feedback) with compatibility test results and user notes
![Compatdata tests and notes](./assets/compatdata-tests-notes.jpg)

#### Achievements, achievement sets and DLCs
PCSX2 (RetroAchievements with subsets)
![Achievements 1](./assets/achievements1.jpg)
DuckStation (RetroAchievements with subsets)
![Achievements 2](./assets/achievements2.jpg)
Xenia (supports DLCs, checks which ones are installed)
![Achievements 3](./assets/achievements3.jpg)
RPCS3 (supports trophy categories Bronze, Silver, Gold and Platinum, also supports DLCs, checks which ones are installed)
![Achievements 4](./assets/achievements4.jpg)


## Building

```bash
pnpm i # Installs dependencies
decky plugin build # Builds installable zip file
```

vscode and intellj IDEA run configs are included


## Credits

Thanks to:
- [SmallRob](https://greasyfork.org/en/scripts/607828-ea-%E5%B9%B3%E5%8F%B0%E5%A2%9E%E5%BC%BA/code) and [galaxy-integration-ead](https://github.com/BellezaEmporium/galaxy-integration-ead) for EA App references
- [Steam Cartridges](https://github.com/gunCannoli/steam-cartridges) for Vita3K TROPUSR.DAT parsing info
- [PkgToolBox](https://github.com/seregonwar/PkgToolBox) for PS4 ESFM decryption tool
- [SerialStation](https://www.serialstation.com) for PlayStation compatibility and accessibility support
- [wit](https://wit.wiimm.de/wit/) for Wii id6 extraction tool
- [WudCompress](https://github.com/cemu-project/WudCompress) and [wudecrypt](https://github.com/maki-chan/wudecrypt) for WiiU serial extraction references
- [NX_Game_Info](https://github.com/garoxas/NX_Game_Info) for Switch title id extraction tool
- [PlayniteAchievements](https://github.com/justin-delano/PlayniteAchievements) for RPCS3, Xenia and EA App references
- [XDBF-Manager](https://github.com/hetelek/XDBF-Manager), [XeXtractor](https://github.com/XboxChef/XeXtractor), [XexToolGUI](https://github.com/XboxChef/XexToolGUI), [XexTool](https://github.com/Team-Resurgent/XexTool) and [Free60.org Wiki](https://free60.org) for Xenia tools and references
- Original [Emuchievements](https://github.com/EmuDeck/Emuchievements) plugin creators
- Original [MetaDeck](https://github.com/EmuDeck/MetaDeck) plugin creators