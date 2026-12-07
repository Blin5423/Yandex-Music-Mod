import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "url";
import asar from "asar";
import { prettifyDirectory } from "./prettier";
const _7z = require("7zip-min");
import { $ } from "bun";

import { downloadBuild } from "./api";
import anchorsRegistry from "./anchors.json";
import type { AppBuild } from "~/types/AppBuild";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const __projectRoot = path.resolve(__dirname, "..", "..");

/**
 * Реклама и аналитика, которую блокируем в main-процессе.
 *
 * ВАЖНО: в этом списке намеренно НЕТ эндпоинтов Яндекс Плюса
 * (dynamic-pages/trigger, api.acquisition-gwe.plus.yandex.net,
 * api.events.plus.yandex.net, events.plus.yandex.net, plus.yandex.net).
 * Их блокировка ломала официальную подписку, авторизацию и динамические
 * промо-блоки, из-за чего антифрод Яндекса мог помечать аккаунт.
 */
const blockedAnalyticsUrls = [
  "https://yandex.ru/clck/*",
  "https://mc.yandex.ru/*",
  "https://log.strm.yandex.ru/*",
  "https://yandex.ru/ads/*",
  "https://strm.yandex.ru/ping",
];

function buildAnalyticsBlockerSource(): string {
  return `
// yandexMusicMod: блокировка рекламы и аналитики (без вмешательства в API Яндекса)
(() => {
  const electronMod = require("electron");
  const install = () => {
    try {
      electronMod.session.defaultSession.webRequest.onBeforeRequest(
        { urls: ${JSON.stringify(blockedAnalyticsUrls)} },
        (details, callback) => callback({ cancel: true }),
      );
    } catch (error) {
      console.error("[YandexMusicMod] failed to install analytics blocker", error);
    }
  };
  if (electronMod.app.isReady()) install();
  else electronMod.app.whenReady().then(install);
})();
`;
}

/**
 * Прелюдия для новых сборок (единый бандл index.js): читаем настройку
 * "devtools/systemToolbar" из mod_settings.json ДО создания окна.
 */
function buildSettingsPreludeSource(): string {
  return `
// yandexMusicMod: читаем настройки мода до создания окна
(() => {
  globalThis.__yandexMusicModSystemToolbar = false;
  try {
    const fsMod = require("fs");
    const pathMod = require("path");
    const electronMod = require("electron");
    const settingsPath = pathMod.join(electronMod.app.getPath("userData"), "mod_settings.json");
    const settings = JSON.parse(fsMod.readFileSync(settingsPath, "utf8"));
    globalThis.__yandexMusicModSystemToolbar = settings["devtools/systemToolbar"] === true;
  } catch (error) {
    globalThis.__yandexMusicModSystemToolbar = false;
  }
})();
`;
}

/** Заменяет строку и сообщает, было ли совпадение. */
function replaceOnce(source: string, search: string, replacement: string): { result: string; replaced: boolean } {
  if (!source.includes(search)) return { result: source, replaced: false };
  return { result: source.split(search).join(replacement), replaced: true };
}

/**
 * Именованный реестр якорей бандла (id → назначение → строка поиска → строка замены).
 * Единый источник данных: патчер ниже, аудит scripts/audit-anchors.mjs и подсказки
 * scripts/diff-bundle.mjs читают тот же src/patcher/anchors.json.
 */
type BundleAnchor = {
  id: string;
  purpose: string;
  search: string;
  replacement: string;
  /** null — применяется всегда; иначе — только при выполнении условия. */
  conditional: string | null;
  /** Короткое имя для логов; null — использовать search. */
  label: string | null;
};

const allBundleAnchors: BundleAnchor[] = anchorsRegistry.anchors;
/** Якоря, применяемые всегда (условный A07 обрабатывается отдельно по id). */
const unconditionalAnchors: BundleAnchor[] = allBundleAnchors.filter((anchor) => anchor.conditional === null);
const anchorsById = new Map<string, BundleAnchor>(allBundleAnchors.map((anchor) => [anchor.id, anchor]));

/**
 * Строгий аудит якорей по бандлу до применения патчей: у каждого якоря должно быть
 * ровно одно вхождение. «Anchor not found» на новой версии клиента означает, что
 * якорь нужно перепривязать в src/patcher/anchors.json (подсказки: scripts/diff-bundle.mjs),
 * поэтому по умолчанию проверка роняет сборку, а не остаётся предупреждением.
 * Аварийный режим (старое поведение — только предупреждение): YMM_ANCHOR_STRICT=false.
 */
function auditBundleAnchors(source: string): { id: string; name: string; count: number }[] {
  const problems: { id: string; name: string; count: number }[] = [];
  for (const anchor of allBundleAnchors) {
    // Условный якорь проверяется только тогда, когда он действительно будет применён.
    if (anchor.conditional !== null && process.env.AUTO_OPEN_DEVTOOLS?.toLowerCase() !== "true") continue;
    const count = source.split(anchor.search).length - 1;
    if (count !== 1) problems.push({ id: anchor.id, name: anchor.label ?? anchor.search, count });
  }
  return problems;
}

/**
 * Рекурсивно копирует содержимое каталога, не перезаписывая уже существующие файлы.
 * Нужно, чтобы домешать зависимости мода в node_modules приложения, не ломая
 * уже распакованные (и не устанавливаемые из npm) зависимости Яндекса.
 */
function mergeCopyDirectory(source: string, target: string): void {
  if (!fs.existsSync(source)) return;

  fs.mkdirSync(target, { recursive: true });

  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    // .bin и прочие служебные каталоги в собранном приложении не нужны
    if (entry.name.startsWith(".")) continue;
    if (entry.isSymbolicLink()) continue;

    const sourcePath = path.join(source, entry.name);
    const targetPath = path.join(target, entry.name);

    if (entry.isDirectory()) {
      mergeCopyDirectory(sourcePath, targetPath);
    } else if (!fs.existsSync(targetPath)) {
      fs.copyFileSync(sourcePath, targetPath);
    }
  }
}

export async function processBuild(build: AppBuild) {
  const buildDir = path.resolve(path.join(__projectRoot, ".versions", build.version));
  const tempDir = path.join(buildDir, "temp");
  const buildBinaryPath = path.join(tempDir, "build.bin");
  const extractDir = path.join(tempDir, "extracted");
  const buildSourceDir = path.join(buildDir, "src");
  const buildModdedDir = path.join(buildDir, "mod");
  const modSorcesDir = path.join(__projectRoot, "src/mod");
  const modCompiledDir = path.join(__projectRoot, "src/mod/dist");
  const progressArray: string[] = [];

  const logProgress = (message: string) => {
    progressArray.push(message);
    console.log(progressArray.at(-1));
  };

  if (fs.existsSync(buildDir)) {
    fs.rmSync(buildDir, { recursive: true, force: true });
  }

  fs.mkdirSync(buildDir, { recursive: true });
  fs.mkdirSync(extractDir, { recursive: true });
  fs.mkdirSync(buildSourceDir, { recursive: true });
  fs.mkdirSync(buildModdedDir, { recursive: true });

  logProgress(`[1] Downloading build ${build.version}`);

  const downloadResult = await downloadBuild(build, buildBinaryPath);

  if (downloadResult.isErr()) {
    logProgress(`❌ Failed to download build ${build.version}: ${downloadResult.error}`);
    return;
  } else {
    logProgress(`✔️   Done`);
  }

  logProgress(`[2] Extracting build ${build.version} to ${extractDir}`);

  try {
    await _7z.unpack(buildBinaryPath, extractDir);
    logProgress(`✔️   Done`);
  } catch (error) {
    logProgress(`❌ Failed to extract build ${build.version}: ${error}`);
    return;
  }

  logProgress(`[3] Find and extract app.asar`);

  const appAsarPath = path.resolve(path.join(extractDir, "resources", "app.asar"));
  const appIconPath = path.resolve(path.join(extractDir, "resources", "assets", "icon.ico"));
  const appAssetsDir = path.resolve(path.join(extractDir, "resources", "assets"));

  if (fs.existsSync(appAsarPath)) {
    logProgress(`✔️   Found app.asar`);
  } else {
    logProgress(`❌ app.asar was not found inside the extracted installer for ${build.version}`);
    return;
  }

  if (fs.existsSync(appIconPath)) {
    logProgress(`✔️   Found app icon`);
  } else {
    // Иконка не критична для патчинга — продолжаем сборку.
    logProgress(`⚠️   app icon was not found inside the extracted installer for ${build.version}`);
  }

  try {
    asar.extractAll(appAsarPath, buildSourceDir);
    logProgress(`✔️   Extracted app.asar`);
  } catch (error) {
    logProgress(`❌ Failed to extract app.asar: ${error}`);
    return;
  }

  try {
    fs.mkdirSync(path.join(buildDir, "src", "assets"), { recursive: true });
    if (fs.existsSync(appIconPath)) {
      fs.copyFileSync(appIconPath, path.join(buildDir, "src", "assets", "icon.ico"));
    }
    fs.copyFileSync(path.join(__projectRoot, "yaicon.png"), path.join(buildDir, "src", "assets", "icon.png"));
    logProgress(`✔️   Extracted app icons`);
  } catch (error) {
    logProgress(`⚠️   Failed to extract app icons: ${error}`);
  }

  logProgress(`[4] Cleaning up temporary files`);

  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
    logProgress(`✔️   Done`);
  } catch (error) {
    logProgress(`❌ Failed to clean up temporary files: ${error}`);
    return;
  }

  logProgress(`[5] Copy sources before modding`);

  try {
    fs.cpSync(buildSourceDir, buildModdedDir, { recursive: true });
    logProgress(`✔️   Done`);
  } catch (error) {
    logProgress(`❌ Failed to copy sources before modding: ${error}`);
    return;
  }

  // resources/assets (иконка приложения и иконки трея) должна оказаться в
  // <mod>/assets — именно оттуда приложение берёт icon.ico и icons/icon_*.png.
  const buildAssetsDir = path.join(buildModdedDir, "assets");
  try {
    if (fs.existsSync(appAssetsDir)) {
      fs.cpSync(appAssetsDir, buildAssetsDir, { recursive: true });
    } else if (fs.existsSync(appIconPath)) {
      fs.mkdirSync(buildAssetsDir, { recursive: true });
      fs.copyFileSync(appIconPath, path.join(buildAssetsDir, "icon.ico"));
    }
    logProgress(`✔️   Copied app resources`);
  } catch (error) {
    logProgress(`⚠️   Failed to copy app resources: ${error}`);
  }

  logProgress(`[6] Patching app.asar`);

  const packageJsonPath = path.join(buildModdedDir, "package.json");
  const packageJsonContents = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));

  const mainEntryRelative: string = packageJsonContents.main ?? "./index.js";
  const mainJsPath = path.resolve(buildModdedDir, mainEntryRelative);
  const mainEntryDir = path.dirname(mainJsPath);

  // Новые сборки (5.12x+) — единый бандл index.js в корне app.asar.
  // Старые сборки — main/index.js + main/lib/*.js.
  const isBundleLayout = !fs.existsSync(path.join(buildModdedDir, "main", "index.js"));

  const preloadCandidates = [
    path.join(mainEntryDir, "preload.js"),
    path.join(buildModdedDir, "preload.js"),
    path.join(buildModdedDir, "main", "lib", "preload.js"),
  ];

  const preloadJsPath = preloadCandidates.find((candidate) => fs.existsSync(candidate));

  logProgress(`🛠️  Layout: ${isBundleLayout ? "single bundle (index.js)" : "legacy (main/index.js)"}`);

  if (!fs.existsSync(mainJsPath)) {
    logProgress(`❌ main entry ${mainEntryRelative} was not found inside the sources for ${build.version}`);
    return;
  }
  logProgress(`✔️   Found main entry ${path.relative(buildModdedDir, mainJsPath)}`);

  if (!preloadJsPath) {
    logProgress(`❌ preload.js was not found inside the sources for ${build.version}`);
    return;
  }
  logProgress(`✔️   Found preload ${path.relative(buildModdedDir, preloadJsPath)}`);

  logProgress(`🛠️  Patch package.json`);

  const bannedDependencies = ["@yandex-chats/signer"];
  if (packageJsonContents.dependencies) {
    packageJsonContents.dependencies = Object.fromEntries(
      Object.entries(packageJsonContents.dependencies).filter(([key]) => !bannedDependencies.includes(key)),
    );
  }
  if (packageJsonContents.devDependencies) {
    packageJsonContents.devDependencies = Object.fromEntries(
      Object.entries(packageJsonContents.devDependencies).filter(([key]) => !bannedDependencies.includes(key)),
    );
  }

  // В старых сборках эти поля были в package.json, в новых — уже вшиты в бандл.
  if (packageJsonContents.common) {
    packageJsonContents.common.REFRESH_EVENT_TRIGGER_TIME_MS = 999_999_999;
    packageJsonContents.common.UPDATE_POLL_INTERVAL_MS = 999_999_999;
    packageJsonContents.common.SUPPORT_URL = "<empty>";
  }

  packageJsonContents.name = "YandexMusicMod";
  packageJsonContents.author = "Stephanzion [github.com/Stephanzion]";
  packageJsonContents.description = "Яндекс Музыка с модом Yandex Music Mod";

  if (packageJsonContents.meta) {
    packageJsonContents.meta.PRODUCT_NAME = "Yandex Music Mod";
    packageJsonContents.meta.PRODUCT_NAME_LOCALIZED = "Яндекс Музыка";
    packageJsonContents.meta.APP_ID = "ru.yandex.desktop.music.mod";
    packageJsonContents.meta.COPYRIGHT = "Stephanzion [github.com/Stephanzion]";
    packageJsonContents.meta.TRADEMARK = "Stephanzion [github.com/Stephanzion]";
  }

  if (packageJsonContents.appConfig) {
    packageJsonContents.appConfig.enableDevTools = true;
    packageJsonContents.appConfig.enableAutoUpdate = false;
    packageJsonContents.appConfig.enableUpdateByProbability = false;
    packageJsonContents.appConfig.systemDefaultLanguage = "ru";
  }

  packageJsonContents.build = {
    appId: "ru.yandex.desktop.music.mod",
    // Отдельное имя продукта: установщик мода не должен перезаписывать
    // официальную Яндекс Музыку и должен жить в своей папке userData.
    productName: "Яндекс Музыка Mod",
    win: {
      icon: "assets/icon.ico",
      target: ["nsis"],
    },
    nsis: {
      oneClick: true,
      perMachine: false,
      allowToChangeInstallationDirectory: false,
      shortcutName: "Яндекс Музыка Mod",
      artifactName: "YandexMusicMod-${version}-Setup.exe",
    },
    mac: {
      icon: "assets/icon.ico",
    },
    linux: {
      icon: "assets/icon.png",
    },
    extraResources: [
      {
        from: "assets/",
        to: "assets/",
        filter: ["**/*"],
      },
    ],
  };

  logProgress(`🛠️  Merge dependencies`);

  const rootPackageJsonContents = JSON.parse(fs.readFileSync(path.join(__projectRoot, "package.json"), "utf8"));

  if (!packageJsonContents.dependencies) packageJsonContents.dependencies = {};
  for (const key of Object.keys(rootPackageJsonContents.dependencies)) {
    packageJsonContents.dependencies[key] = rootPackageJsonContents.dependencies[key];
  }

  if (!packageJsonContents.devDependencies) packageJsonContents.devDependencies = {};
  for (const key of Object.keys(rootPackageJsonContents.devDependencies)) {
    packageJsonContents.devDependencies[key] = rootPackageJsonContents.devDependencies[key];
  }

  // electron-builder требует точную версию Electron (диапазон "^37.3.1" его не устраивает).
  let electronVersion = "";
  try {
    electronVersion = JSON.parse(fs.readFileSync(path.join(__projectRoot, "node_modules", "electron", "package.json"), "utf8"))
      .version;
  } catch {
    electronVersion = "";
  }
  if (electronVersion) {
    packageJsonContents.devDependencies.electron = electronVersion;
    packageJsonContents.build.electronVersion = electronVersion;
  }

  fs.writeFileSync(packageJsonPath, JSON.stringify(packageJsonContents, null, 2));

  logProgress(`✔️   Done`);

  logProgress(`🛠️  Patch main process`);

  let mainJsContents = fs.readFileSync(mainJsPath, "utf8");

  if (isBundleLayout) {
    // Строгий аудит якорей ДО применения патчей: при любом mismatch/ambiguous сборка
    // падает здесь, а не продолжает работу с предупреждением «Anchor not found».
    // На новой версии клиента якоря перепривязываются в src/patcher/anchors.json
    // (аудит: node scripts/audit-anchors.mjs <бандл|версия> --strict;
    // подсказки эквивалентов: node scripts/diff-bundle.mjs <старый> <новый>).
    // Аварийный режим со старым поведением (только предупреждение): YMM_ANCHOR_STRICT=false.
    const anchorProblems = auditBundleAnchors(mainJsContents);
    if (anchorProblems.length > 0) {
      const details = anchorProblems.map((problem) => `${problem.id} («${problem.name}»): ${problem.count} вхожд. вместо 1`).join("; ");
      if (process.env.YMM_ANCHOR_STRICT?.toLowerCase() === "false") {
        logProgress(`⚠️   Аудит якорей провален (строгий режим отключён): ${details}`);
      } else {
        logProgress(`❌ Аудит якорей провален: ${details}`);
        throw new Error(
          `Аудит якорей бандла провален: ${details}. ` +
            `Перепривяжите якоря в src/patcher/anchors.json. ` +
            `Аварийный обход (только предупреждение): YMM_ANCHOR_STRICT=false.`,
        );
      }
    }

    // Настройки мода читаются до создания окна. Вставляем прелюдию сразу после
    // директивы "use strict", чтобы не сломать strict-режим всего бандла.
    const strictDirective = "'use strict';";
    if (mainJsContents.startsWith(strictDirective)) {
      mainJsContents = strictDirective + buildSettingsPreludeSource() + mainJsContents.slice(strictDirective.length);
    } else {
      mainJsContents = buildSettingsPreludeSource() + "\n" + mainJsContents;
    }

    // Отключаем автообновление и фоновые опросы обновлений.
    // Строки поиска/замены — в именованном реестре src/patcher/anchors.json (A01–A06);
    // его же читают scripts/audit-anchors.mjs и scripts/diff-bundle.mjs.
    for (const anchor of unconditionalAnchors) {
      const { result, replaced } = replaceOnce(mainJsContents, anchor.search, anchor.replacement);
      mainJsContents = result;
      if (!replaced) logProgress(`⚠️   Anchor not found: ${anchor.label ?? anchor.search}`);
    }

    // Условный якорь A07: openDevTools только при AUTO_OPEN_DEVTOOLS=true.
    const devtoolsAnchor = anchorsById.get("A07");
    if (devtoolsAnchor && process.env.AUTO_OPEN_DEVTOOLS?.toLowerCase() === "true") {
      const { result, replaced } = replaceOnce(mainJsContents, devtoolsAnchor.search, devtoolsAnchor.replacement);
      mainJsContents = result;
      if (!replaced) logProgress(`⚠️   Anchor not found: ${devtoolsAnchor.label ?? devtoolsAnchor.search}`);
    }
  } else {
    logProgress(`🛠️  Legacy layout: patching config/updater/window/menu scripts`);

    const legacyFiles = {
      configJs: path.join(buildModdedDir, "main", "config.js"),
      createWindowJs: path.join(buildModdedDir, "main", "lib", "createWindow.js"),
      updaterJs: path.join(buildModdedDir, "main", "lib", "updater.js"),
      systemMenuJs: path.join(buildModdedDir, "main", "lib", "systemMenu.js"),
    };

    for (const file of Object.keys(legacyFiles) as (keyof typeof legacyFiles)[]) {
      if (fs.existsSync(legacyFiles[file])) logProgress(`✔️   Found ${file}`);
      else logProgress(`⚠️   ${file} was not found inside the sources for ${build.version}`);
    }

    if (fs.existsSync(legacyFiles.configJs)) {
      const configJsContents = fs
        .readFileSync(legacyFiles.configJs, "utf8")
        .replaceAll("enableDevTools: false", "enableDevTools: true")
        .replaceAll("enableDevTools:false", "enableDevTools: true")
        .replaceAll("enableAutoUpdate: true", "enableAutoUpdate: false")
        .replaceAll("enableAutoUpdate:true", "enableAutoUpdate: false")
        .replaceAll("updatePollIntervalMs: 1800000", "updatePollIntervalMs: 999999999");
      fs.writeFileSync(legacyFiles.configJs, configJsContents);
    }

    if (fs.existsSync(legacyFiles.systemMenuJs)) {
      const systemMenuJsContents =
        `
    const fs = require("fs");
    const path = require("path");
    const electron = require("electron");
    const appFolder = electron.app.getPath("userData");
    const settingsFilePath = path.join(appFolder, "mod_settings.json");
    let enableSystemToolbar = false;
    try {
      enableSystemToolbar = JSON.parse(fs.readFileSync(settingsFilePath, "utf8"))["devtools/systemToolbar"];
    } catch (e) {}\n` +
        fs
          .readFileSync(legacyFiles.systemMenuJs, "utf8")
          .replaceAll("deviceInfo_js_1.devicePlatform === platform_js_1.Platform.MACOS", "enableSystemToolbar");
      fs.writeFileSync(legacyFiles.systemMenuJs, systemMenuJsContents);
    }

    if (fs.existsSync(legacyFiles.createWindowJs)) {
      let createWindowJsContents =
        `
    const fs = require("fs");
    const path = require("path");
    const electron = require("electron");
    const appFolder = electron.app.getPath("userData");
    const settingsFilePath = path.join(appFolder, "mod_settings.json");
    let enableSystemToolbar = false;
    try {
      enableSystemToolbar = JSON.parse(fs.readFileSync(settingsFilePath, "utf8"))["devtools/systemToolbar"];
    } catch (e) {}\n` +
        fs
          .readFileSync(legacyFiles.createWindowJs, "utf8")
          .replaceAll("config_js_1.config.app.enableDevTools", "true")
          .replaceAll("titleBarStyle: 'hidden'", "titleBarStyle: !enableSystemToolbar && 'hidden'")
          .replaceAll("titleBarStyle:'hidden'", "titleBarStyle: !enableSystemToolbar && 'hidden'")
          .replaceAll("minWidth: 768", "minWidth: 360")
          .replaceAll("minHeight: 650", "minHeight: 550")
          .replaceAll("show: false", "show: true");

      if (process.env.AUTO_OPEN_DEVTOOLS?.toLowerCase() === "true") {
        createWindowJsContents = createWindowJsContents.replaceAll(
          "return window",
          "window.webContents.openDevTools();\n" + "return window",
        );
      }

      fs.writeFileSync(legacyFiles.createWindowJs, createWindowJsContents);
    }

    if (fs.existsSync(legacyFiles.updaterJs)) {
      // Опрос обновлений отключён в config.js, дополнительно нейтрализуем старт.
      const updaterContents = fs
        .readFileSync(legacyFiles.updaterJs, "utf8")
        .replaceAll("autoUpdater.checkForUpdates()", "Promise.resolve()");
      fs.writeFileSync(legacyFiles.updaterJs, updaterContents);
    }

    logProgress(`✔️   Done`);
  }

  logProgress(`🛠️  Disable metrics/analytics`);

  mainJsContents += buildAnalyticsBlockerSource();

  logProgress(`✔️   Done`);

  logProgress(`🛠️  Remove startup video intro`);

  const splashScreenPath = path.join(buildModdedDir, "app", "media", "splash_screen");
  if (fs.existsSync(splashScreenPath)) {
    fs.rmSync(splashScreenPath, { recursive: true, force: true });
    logProgress(`✔️   Done`);
  } else {
    logProgress(`⚠️   Splash screen was not found inside the sources for ${build.version}`);
  }

  logProgress(`🛠️  Copy mods to build`);

  const modPreloadScript = path.join(modSorcesDir, "preload.ts");
  const modMainScript = path.join(modSorcesDir, "main.js");
  const modTaskbarRuntimeDir = path.join(modSorcesDir, "features", "taskbar-controls", "runtime");
  const modPipRuntimeDir = path.join(modSorcesDir, "features", "pip-player", "runtime");

  console.log(`\n---- 🚧 Building renderer.js ----`);

  await $`bun run ui:build`;

  console.log(`\n---- 🚧 Building preload.js ----`);

  await Bun.build({
    target: "browser",
    format: "cjs",
    sourcemap: "linked",
    minify: false,
    entrypoints: [modPreloadScript],
    outdir: modCompiledDir,
  });

  // В preload нового приложения переменная называется electron, в старом — electron_1.
  // Объявляем electron_1 внутри IIFE всегда: это безопасно (shadowing) и работает в обоих случаях.
  const preloadJsContents =
    fs.readFileSync(preloadJsPath, "utf8") +
    `\n\n// yandexMusicMod preload.js\n(async () => {
        const electron_1 = require("electron");
        ${fs.readFileSync(path.join(modCompiledDir, "preload.js"), "utf8")}
      })();`;

  let modMainContents = fs.readFileSync(modMainScript, "utf8");

  mainJsContents += `\n\n// yandexMusicMod main.js\n(async () => { 
        ${modMainContents}
      })();`;

  logProgress(`🛠️  Copy discordRPC script to index.js`);

  mainJsContents = mainJsContents.replaceAll(
    'mod_require("discordRPC");',
    `\n\n// yandexMusicMod discordRPC.js\n(async () => {
        ${fs.readFileSync(path.join(__projectRoot, "src/mod/features/utils/discordRPC.js"), "utf8")} 
      })();`,
  );

  logProgress(`✔️   Done`);

  fs.cpSync(modCompiledDir, path.join(buildModdedDir, "app", "yandexMusicMod"), {
    recursive: true,
  });

  // Ресурсы мини-панели на панели задач: html/css/js + powershell-трекер.
  fs.cpSync(modTaskbarRuntimeDir, path.join(buildModdedDir, "app", "yandexMusicMod", "taskbar"), {
    recursive: true,
  });

  // Ресурсы плавающего мини-плеера поверх всех окон (Picture-in-Picture): 5 стилей.
  fs.cpSync(modPipRuntimeDir, path.join(buildModdedDir, "app", "yandexMusicMod", "pip"), {
    recursive: true,
  });

  // Метаданные текущей сборки мода для встроенной проверки обновлений с GitHub Releases.
  const modVersionFilePath = path.join(modSorcesDir, "version.json");
  const modVersionData = fs.existsSync(modVersionFilePath)
    ? JSON.parse(fs.readFileSync(modVersionFilePath, "utf8"))
    : { modVersion: "v5", releaseTag: "v5-auto-updater", repo: "Blin5423/Yandex-Music-Mod" };
  fs.writeFileSync(
    path.join(buildModdedDir, "app", "yandexMusicMod", "mod-build-info.json"),
    JSON.stringify(
      {
        modVersion: modVersionData.modVersion || "v5",
        releaseTag: modVersionData.releaseTag || modVersionData.modVersion || "v5-auto-updater",
        repo: modVersionData.repo || "Blin5423/Yandex-Music-Mod",
        appVersion: build.version,
        builtAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );

  const modRendererPath = path.join(buildModdedDir, "app", "yandexMusicMod", "renderer.js");
  const modRendererContents = `(function () {\n${fs.readFileSync(modRendererPath, "utf8")}\n})()`;
  fs.writeFileSync(modRendererPath, modRendererContents);

  const appPath = path.join(buildModdedDir, "app");
  const htmlFiles = (fs.readdirSync(appPath, { recursive: true }) as string[]).filter(
    (file) => file.endsWith(".html") && !file.includes("yandexMusicMod"),
  );

  for (const htmlFile of htmlFiles) {
    const fullHtmlPath = path.join(appPath, htmlFile);
    console.log("patching html file", fullHtmlPath);
    const htmlFileContents = fs.readFileSync(fullHtmlPath, "utf8");
    if (htmlFileContents.includes("/yandexMusicMod/renderer.js")) continue;
    fs.writeFileSync(
      fullHtmlPath,
      htmlFileContents.replace(
        "<head>",
        `<head><script src="/yandexMusicMod/renderer.js"></script>
        <link rel="stylesheet" href="/yandexMusicMod/renderer.css">`,
      ),
    );
  }

  fs.writeFileSync(mainJsPath, mainJsContents);
  fs.writeFileSync(preloadJsPath, preloadJsContents);

  // Source maps мода не нужны в готовом приложении — они только раздувают установщик.
  for (const mapFile of ["renderer.js.map", "preload.js.map", "renderer.css.map"]) {
    const mapPath = path.join(buildModdedDir, "app", "yandexMusicMod", mapFile);
    if (fs.existsSync(mapPath)) fs.rmSync(mapPath, { force: true });
  }

  logProgress(`✔️   Done`);

  logProgress(`🛠️  Prettify all files in ${buildModdedDir}`);

  await prettifyDirectory(buildModdedDir);

  logProgress(`✔️   Done`);

  logProgress(`🛠️  Install mod dependencies`);

  // ВАЖНО: `bun install` прямо в папке приложения падает, потому что Яндекс
  // использует приватный пакет @yandex-music-int/electron-certificate-verification,
  // которого нет в публичном npm (404). Он уже распакован из app.asar вместе с
  // остальными зависимостями приложения, поэтому ставим только зависимости мода
  // в отдельной папке и аккуратно домешиваем их в node_modules приложения.
  const dependenciesDir = path.join(buildDir, "mod-deps");
  const dependenciesNodeModules = path.join(dependenciesDir, "node_modules");
  const moddedNodeModules = path.join(buildModdedDir, "node_modules");

  fs.mkdirSync(dependenciesDir, { recursive: true });
  fs.writeFileSync(
    path.join(dependenciesDir, "package.json"),
    JSON.stringify(
      {
        name: "yandex-music-mod-dependencies",
        private: true,
        dependencies: rootPackageJsonContents.dependencies ?? {},
      },
      null,
      2,
    ),
  );

  await $`bun install`.cwd(dependenciesDir);

  logProgress(`🛠️  Merge mod dependencies into app node_modules`);

  mergeCopyDirectory(dependenciesNodeModules, moddedNodeModules);

  // ffmpeg-static скачивает бинарник через postinstall, а bun по умолчанию
  // блокирует install-скрипты зависимостей. Берём уже готовую папку из корня проекта.
  for (const packageWithScripts of ["ffmpeg-static"]) {
    const sourcePackage = path.join(__projectRoot, "node_modules", packageWithScripts);
    const targetPackage = path.join(moddedNodeModules, packageWithScripts);
    if (!fs.existsSync(sourcePackage)) continue;
    fs.rmSync(targetPackage, { recursive: true, force: true });
    fs.cpSync(sourcePackage, targetPackage, { recursive: true });
  }

  // На случай, если папки node_modules в app.asar не было — создаём минимальную.
  if (!fs.existsSync(moddedNodeModules)) fs.mkdirSync(moddedNodeModules, { recursive: true });

  logProgress(`✔️   Done`);

  logProgress(`🛠️  Build modded app`);

  await $`bunx electron-builder`.cwd(buildModdedDir);

  logProgress(`✔️   Done`);

  const distDir = path.join(buildModdedDir, "dist");
  if (fs.existsSync(distDir)) {
    const artifacts = fs
      .readdirSync(distDir)
      .filter((file) => file.toLowerCase().endsWith(".exe"))
      .map((file) => path.join(distDir, file));
    for (const artifact of artifacts) logProgress(`📦 ${artifact}`);
  }

  return progressArray;
}
