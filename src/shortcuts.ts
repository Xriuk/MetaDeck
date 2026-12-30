import {CustomStoreCategory, StoreCategory} from "./Interfaces";
import type { SteamAppDetails } from "./SteamTypes";

// The extension must end the path: "com.quiverlauncher.app/apps/..." (native PC ports) is not a 3DS ".app" ROM
export const romRegex = /(\/([^\/"])+)+(?!\.AppImage)(\.zip|\.7z|\.iso|\.bin|\.chd|\.cue|\.img|\.a26|\.lnx|\.ngp|\.ngc|\.3dsx|\.3ds|\.app|\.axf|\.cci|\.cxi|\.elf|\.n64|\.ndd|\.u1|\.v64|\.z64|\.nds|\.dmg|\.gbc|\.gba|\.gb|\.ciso|\.dol|\.gcm|\.gcz|\.nkit\.iso|\.rvz|\.wad|\.wia|\.wbfs|\.nes|\.fds|\.unif|\.unf|\.json|\.kp|\.nca|\.nro|\.nso|\.nsp|\.xci|\.rpx|\.wud|\.wux|\.wua|\.32x|\.cdi|\.gdi|\.m3u|\.gg|\.gen|\.md|\.smd|\.sms|\.ecm|\.mds|\.pbp|\.dump|\.gz|\.mdf|\.mrg|\.prx|\.bs|\.fig|\.sfc|\.smc|\.swx|\.pc2|\.wsc|\.ws|\.desktop)(?=["'\s]|$)/i;

export const scriptRegex = /(\/([^\/"])+)+(\.sh)/;

export const vita3KTitleIdRegex = /"([A-Z]{4}[0-9]{5})"/;

export const flatpakAppIdRegex = /"((?=.{1,255}$)[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*){1,}\.[A-Za-z_][A-Za-z0-9_-]*)"/;

export const originOfferIdRegex = /(?:(?:\?|&)offerIds=|origin:\/\/launchgame\/)([0-9]+)/;


export function getExe(details: SteamAppDetails){
	let replacedExe = details.strShortcutExe.replace(/['"]+/g, "");
	if (replacedExe.startsWith("/") || replacedExe.startsWith("~") || replacedExe.charAt(1) === ':')
		return details.strShortcutExe;
	else
		return `${details.strShortcutStartDir}/${details.strShortcutExe}`;
}

export function getLaunchCommand(details: SteamAppDetails){
	let exe = getExe(details);
	if (details.strShortcutLaunchOptions.includes("%command%"))
		return details.strShortcutLaunchOptions?.replace("%command%", exe);
	else
		return `${exe} ${details.strShortcutLaunchOptions}`;
}

export function getShortcutCategories(launchCommand: string){
	let cats: (StoreCategory | CustomStoreCategory)[] = [CustomStoreCategory.NonSteam];
	if (isEpicGame(launchCommand))
		cats.push(CustomStoreCategory.Epic);
	if (isGOGGame(launchCommand))
		cats.push(CustomStoreCategory.GOG);
	if (isEmulatedGame(launchCommand) || isEmulator(launchCommand))
		cats.push(CustomStoreCategory.EmuDeck);
	if (isJunkStoreGame(launchCommand))
		cats.push(CustomStoreCategory.JunkStore);
	if (isNSLGame(launchCommand))
		cats.push(CustomStoreCategory.NSL);
	if (isHeroicGame(launchCommand))
		cats.push(CustomStoreCategory.Heroic);
	if (isFlatpakApp(launchCommand))
		cats.push(CustomStoreCategory.Flatpak);
	return cats;
}

export function isEmulator(launchCommand: string){
	return isXemu(launchCommand) ||
		isXenia(launchCommand) ||

		isDuckstation(launchCommand) ||
		isPCSX2(launchCommand) ||
		isRPCS3(launchCommand) ||
		isShadPS4(launchCommand) ||
		isPPSSPP(launchCommand) ||
		isVita3K(launchCommand) ||

		isDolphin(launchCommand) ||
		isCemu(launchCommand) ||
		isMelonDS(launchCommand) ||
		isMGBA(launchCommand) ||
		isRosaliesMupenGUI(launchCommand) ||
		isRyujinx(launchCommand) ||

		isFlycast(launchCommand) ||
		
		isRetroArch(launchCommand) ||
		
		isScummVM(launchCommand);
}
export function isEmulatedGame(launchCommand: string){
	return romRegex.test(launchCommand) || isVita3KGame(launchCommand);
}

export function isEpicGame(launchCommand: string)
{
	// JunkStore, NSL, Heroic
	return launchCommand.includes("epic-launcher.sh") ||
		launchCommand.includes("com.epicgames.launcher://apps/") ||
		launchCommand.includes("heroic://launch/legendary/");
}

export function isGOGGame(launchCommand: string)
{
	// JunkStore, NSL, Heroic
	return launchCommand.includes("gog-launcher.sh") ||
		launchCommand.includes("/command=runGame /gameId=") ||
		launchCommand.includes("heroic://launch/gog/")
}

export function isUbisoftGame(launchCommand: string)
{
	return launchCommand.includes("uplay://");
}

export function isEAGame(launchCommand: string){
	return launchCommand.includes("origin://") || launchCommand.includes("origin2://");
}

export function isJunkStoreGame(launchCommand: string)
{
	return launchCommand.includes("epic-launcher.sh") ||
		launchCommand.includes("gog-launcher.sh")
}

const nslFolders = [
	"NonSteamLaunchers",
	"EpicGamesLauncher",
	"GogGalaxyLauncher",
	"UplayLauncher",
	"Battle.netLauncher",
	"TheEAappLauncher",
	"AmazonGamesLauncher",
	"itchioLauncher",
	"LegacyGamesLauncher",
	"HumbleGamesLauncher",
	"IndieGalaLauncher",
	"RockstarGamesLauncher",
	"GlyphLauncher",
	"PlaystationPlusLauncher",
	"VKPlayLauncher",
	"HoYoPlayLauncher",
	"NexonLauncher",
	"GameJoltLauncher",
	"ArtixGameLauncher",
	"ARCLauncher",
	"PokeTCGLauncher",
	"AntstreamLauncher",
	"PURPLELauncher",
	"PlariumLauncher",
	"VFUNLauncher",
	"TempoLauncher",
	"BigFishLauncher",
	"GryphlinkLauncher"
];
export function isNSLGame(launchCommand: string)
{
	return nslFolders.some(f => launchCommand.includes("/" + f + "/"));
}
export function isRockstarLauncherGame(launchCommand: string)
{
	return launchCommand.includes("/RockstarGamesLauncher/") && !launchCommand.includes("/Rockstar Games/Launcher/Launcher.exe");
}

export function isHeroicGame(launchCommand: string)
{
	return launchCommand.includes("heroic://")
}


export function isXemu(launchCommand: string){
	return launchCommand.includes("/xemu-emu.sh");
}
export function isXemuGame(launchCommand: string){
	return isEmulatedGame(launchCommand) && isXemu(launchCommand);
}

export function isXenia(launchCommand: string){
	return launchCommand.includes("/xenia.sh");
}
export function isXeniaGame(launchCommand: string){
	return isEmulatedGame(launchCommand) && isXenia(launchCommand);
}

export function isDuckstation(launchCommand: string){
	return launchCommand.includes("/duckstation.sh");
}
export function isDuckstationGame(launchCommand: string){
	return isEmulatedGame(launchCommand) && isDuckstation(launchCommand);
}

export function isPCSX2(launchCommand: string){
	return launchCommand.includes("/pcsx2-qt.sh") || launchCommand.includes("/pcsx2.sh");
}
export function isPCSX2Game(launchCommand: string){
	return isEmulatedGame(launchCommand) && isPCSX2(launchCommand);
}

export function isRPCS3(launchCommand: string){
	return launchCommand.includes("/rpcs3.sh");
}
export function isRPCS3Game(launchCommand: string){
	return isEmulatedGame(launchCommand) && isRPCS3(launchCommand);
}

export function isShadPS4(launchCommand: string){
	return launchCommand.includes("/shadps4.sh");
}
export function isShadPS4Game(launchCommand: string){
	return isEmulatedGame(launchCommand) && isShadPS4(launchCommand);
}

export function isPPSSPP(launchCommand: string){
	return launchCommand.includes("/ppsspp.sh");
}
export function isPPSSPPGame(launchCommand: string){
	return isEmulatedGame(launchCommand) && isPPSSPP(launchCommand);
}

export function isVita3K(launchCommand: string){
	return launchCommand.includes("/vita3k.sh") || launchCommand.includes("/Vita3K");
}
export function isVita3KGame(launchCommand: string){
	return vita3KTitleIdRegex.test(launchCommand) && isVita3K(launchCommand);
}

export function isDolphin(launchCommand: string){
	return launchCommand.includes("/dolphin-emu.sh");
}
export function isDolphinGame(launchCommand: string){
	return isEmulatedGame(launchCommand) && isDolphin(launchCommand);
}
// https://wiki.dolphin-emu.org/index.php?title=GameIDs#System_Code
export function isGameCubeId6(id6: string): boolean{
	switch(id6[0]){
	case 'D':
	case 'G':
	case 'P':
		return true;
	}

	return false;
}

export function isCemu(launchCommand: string){
	return launchCommand.includes("/cemu.sh");
}
export function isCemuGame(launchCommand: string){
	return isEmulatedGame(launchCommand) && isCemu(launchCommand);
}

export function isMelonDS(launchCommand: string){
	return launchCommand.includes("/melonds.sh");
}
export function isMelonDSGame(launchCommand: string){
	return isEmulatedGame(launchCommand) && isMelonDS(launchCommand);
}

export function isMGBA(launchCommand: string){
	return launchCommand.includes("/mgba.sh");
}
export function isMGBAGame(launchCommand: string){
	return isEmulatedGame(launchCommand) && isMGBA(launchCommand);
}

export function isRosaliesMupenGUI(launchCommand: string){
	return launchCommand.includes("/rosaliesmupengui.sh");
}
export function isRosaliesMupenGUIGame(launchCommand: string){
	return isEmulatedGame(launchCommand) && isRosaliesMupenGUI(launchCommand);
}

export function isRyujinx(launchCommand: string){
	return launchCommand.includes("/ryujinx.sh");
}
export function isRyujinxGame(launchCommand: string){
	return isEmulatedGame(launchCommand) && isRyujinx(launchCommand);
}

export function isFlycast(launchCommand: string){
	return launchCommand.includes("/flycast.sh");
}
export function isFlycastGame(launchCommand: string){
	return isEmulatedGame(launchCommand) && isFlycast(launchCommand);
}

export function isRetroArch(launchCommand: string){
	return launchCommand.includes("/retroarch.sh");
}

export function isScummVM(launchCommand: string){
	return launchCommand.includes("/scummvm.sh");
}

export function isFlatpakApp(launchCommand: string){
	return launchCommand.includes("/flatpak") && launchCommand.includes("\"run\"");
}