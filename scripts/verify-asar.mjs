// Проверка содержимого собранного app.asar (финальная сборка).
import asar from "asar";
import fs from "node:fs";
import path from "node:path";

const asarPath = path.resolve(".versions/5.129.0/mod/dist/win-unpacked/resources/app.asar");
const list = asar.listPackage(asarPath);

const read = (entry) => asar.extractFile(asarPath, entry).toString("utf8");

const index = read("index.js");
// asar-библиотека плохо читает файлы из корня архива, preload проверяем на диске
// (в asar попадает ровно эта же папка приложения).
const preload = fs.readFileSync(path.resolve(".versions/5.129.0/mod/preload.js"), "utf8");
const tracker = read(list.find((file) => file.endsWith("tracker.ps1")).replace(/^[\\/]+/, ""));
const taskbarMain = read(list.find((file) => file.endsWith("taskbar-main.js")).replace(/^[\\/]+/, ""));
const panelHtml = read(list.find((file) => file.endsWith("panel.html")).replace(/^[\\/]+/, ""));
const panelJs = read(list.find((file) => file.endsWith("panel.js")).replace(/^[\\/]+/, ""));
const popupHtml = read(list.find((file) => file.endsWith("popup.html")).replace(/^[\\/]+/, ""));
const pipMain = read(list.find((file) => file.endsWith("pip-main.js")).replace(/^[\\/]+/, ""));
const pipHtml = read(list.find((file) => file.endsWith("pip.html")).replace(/^[\\/]+/, ""));
const pipJs = read(list.find((file) => file.endsWith("pip.js")).replace(/^[\\/]+/, ""));
const rendererJs = read(list.find((file) => file.endsWith("yandexMusicMod/renderer.js") || file.endsWith("yandexMusicMod\\renderer.js")).replace(/^[\\/]+/, ""));

const checks = {
  "index.js: prelude настроек окна": index.includes("__yandexMusicModSystemToolbar"),
  "index.js: блокировщик аналитики": index.includes("блокировка рекламы и аналитики"),
  "index.js: main-код мода": index.includes("yandexMusicMod main.js"),
  "index.js: хук мини-панели": index.includes("__yandexMusicModTaskbarControls"),
  "index.js: вырезание заголовков убрано": !index.includes("onBeforeSendHeaders"),
  "index.js: эндпоинты Плюса не блокируются": !index.includes("acquisition-gwe.plus") && !index.includes("events.plus.yandex.net"),
  "index.js: автообновление отключено": !index.includes("updater.start();"),
  "index.js: нет рекламы GitHub автора в RPC": !index.includes("Stephanzion/YandexMusicBetaMod"),
  "renderer.js: нет рекламы Discord/GitHub и проверки чужих обновлений":
    !rendererJs.includes("discord.gg/4nK7nk2sY8") &&
    !rendererJs.includes("Stephanzion/YandexMusicBetaMod") &&
    !rendererJs.includes(".meta/meta.json"),
  "preload.js: шим electron_1": preload.includes("electron_1 = require"),
  "preload.js: updateTaskbarState": preload.includes("updateTaskbarState"),
  "preload.js: onTaskbarCommand": preload.includes("onTaskbarCommand"),
  "preload.js: обои Моей волны": preload.includes("selectVibeWallpaper") && preload.includes("getVibeWallpaperDataUrl"),
  "preload.js: автообновление 1-клик с GitHub":
    preload.includes("checkModUpdate") && preload.includes("installModUpdate") && preload.includes("onUpdateProgress"),
  "index.js: обработчики обоев Моей волны и скачивания":
    index.includes("yandexMusicMod.selectVibeWallpaper") && index.includes("attached_pic"),
  "index.js: 1-клик апдейтер Blin5423/Yandex-Music-Mod":
    index.includes("yandexMusicMod.checkModUpdate") &&
    index.includes("yandexMusicMod.installModUpdate") &&
    index.includes("fetchLatestReleaseViaWebFallback") &&
    index.includes("Blin5423/Yandex-Music-Mod"),
  "mod-build-info.json присутствует": list.some((file) => file.endsWith("mod-build-info.json")),
  "renderer.js: починенное скачивание 5.129.0, обои и 1-клик обновление":
    rendererJs.includes("api.music.yandex.ru") &&
    rendererJs.includes("vibeWallpaper/enabled") &&
    rendererJs.includes("data-ymm-vibe-wallpaper") &&
    rendererJs.includes("updater/autoCheck"),
  "taskbar-main.js: -ParentPid": taskbarMain.includes("-ParentPid"),
  "taskbar-main.js: раздвижная панель, openApp и очистка BOM":
    taskbarMain.includes("PANEL_EXPANDED_WIDTH") &&
    taskbarMain.includes("openMusicWindow") &&
    taskbarMain.includes("replace(/^\\uFEFF+/"),
  "tracker.ps1: watchdog ParentPid и быстрый C# guard":
    tracker.includes("ParentPid") && tracker.includes("StartFastGuard") && tracker.includes("SetWindowRgn"),
  "panel.html: без инъекции renderer.js": !panelHtml.includes("yandexMusicMod/renderer.js"),
  "panel.html: обложка и блок трека": panelHtml.includes("cover-img") && panelHtml.includes("track-title"),
  "panel.js: команды панели и раскрытие":
    panelJs.includes("yandexMusicMod.taskbarCommand") && panelJs.includes("openApp") && panelJs.includes("expanded"),
  "popup.html: окно громкости": popupHtml.includes("volume-popup"),
  "pip-main.js: 5 стилей, фиксация размера и скрытие в трей":
    pipMain.includes("glass:") &&
    pipMain.includes("poster:") &&
    pipMain.includes("island:") &&
    pipMain.includes("lyrics:") &&
    pipMain.includes("glow:") &&
    pipMain.includes("lockedWidth") &&
    pipMain.includes("enterPipMode") &&
    !pipMain.includes(".setPosition("),
  "pip.html: без инъекции renderer.js": !pipHtml.includes("yandexMusicMod/renderer.js"),
  "pip.js: отрисовка 5 стилей, масштабирование размеров и возврат окна кликом":
    pipJs.includes("pipDragMove") &&
    pipJs.includes("applyCustomDimensions") &&
    pipJs.includes("restoreMainApp") &&
    pipJs.includes('"glow"'),
  "preload.js: мост PiP мини-плеера":
    preload.includes("updatePipState") && preload.includes("onPipCommand") && preload.includes("enterPipMode"),
  "renderer.js: кнопка PiP в шапке окна и настройка размеров":
    rendererJs.includes("TitleBar_root__") && rendererJs.includes("pipPlayer/customSizes"),
  "plus-unlocker отсутствует": !list.some((file) => file.includes("plus-unlocker")),
};

let failed = 0;
for (const [name, ok] of Object.entries(checks)) {
  console.log(`${ok ? "✅" : "❌"} ${name}`);
  if (!ok) failed++;
}
console.log(`\nentries: ${list.length}, failed checks: ${failed}`);
process.exit(failed === 0 ? 0 : 1);
