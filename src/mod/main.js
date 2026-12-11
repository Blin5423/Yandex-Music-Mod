const electron = require("electron");
const fs = require("fs");
const path = require("path");
const process = require("process");
const sanitize = require("sanitize-filename");
const axios = require("axios");

// ffmpeg-static (либа которая бандлит бинарники ffmpeg)
const pathToFfmpeg = require("ffmpeg-static").replaceAll("app.asar", "app.asar.unpacked");
const { execFile } = require("child_process");
console.log("bundled ffmpeg binary path:", pathToFfmpeg);

const appFolder = electron.app.getPath("userData");
const settingsFilePath = path.join(appFolder, "mod_settings.json");
const defaultDownloadPath = path.join(appFolder, "Downloads");

// JSON-настройки могут прийти с BOM (например, после правки внешним редактором
// или PowerShell 5.1). JSON.parse его не переваривает, и раньше это приводило
// к пересозданию файла и потере пользовательских настроек.
const parseSettingsText = (text) => JSON.parse(String(text || "{}").replace(/^\uFEFF/, ""));

// Создание папки для хранения настроек пользователя
fs.mkdir(appFolder, { recursive: true }, (err) => {
  if (err) return console.error(err);
  console.log("mod_settings directory created successfully!");
});

// Создание папки для загрузки треков
fs.mkdir(defaultDownloadPath, { recursive: true }, (err) => {
  if (err) return console.error(err);
  console.log("Default download directory created successfully!");
});

if (!fs.existsSync(settingsFilePath)) {
  // Initialize settings with default download path on first run
  const initialSettings = {
    downloadFolderPath: defaultDownloadPath,
  };
  fs.writeFileSync(settingsFilePath, JSON.stringify(initialSettings, null, 2));
} else {
  try {
    const settings = parseSettingsText(fs.readFileSync(settingsFilePath, "utf8"));
    // Set default download path if not already set
    if (!settings.downloadFolderPath) {
      settings.downloadFolderPath = defaultDownloadPath;
      fs.writeFileSync(settingsFilePath, JSON.stringify(settings, null, 2));
    }
  } catch (e) {
    // If settings file is corrupted, recreate with defaults
    const initialSettings = {
      downloadFolderPath: defaultDownloadPath,
    };
    fs.writeFileSync(settingsFilePath, JSON.stringify(initialSettings, null, 2));
  }
}

// window API - запрос настроек пользователя
electron.ipcMain.handle("yandexMusicMod.getStorageValue", (_ev, key) => {
  const parsed = parseSettingsText(fs.readFileSync(settingsFilePath, "utf8"));
  return parsed[key] !== undefined ? parsed[key] : null;
});

// window API - установка настроек пользователя
electron.ipcMain.on("yandexMusicMod.setStorageValue", (_ev, key, value) => {
  const settings = parseSettingsText(fs.readFileSync(settingsFilePath, "utf8"));
  settings[key] = value;
  fs.writeFileSync(settingsFilePath, JSON.stringify(settings, null, 2));

  electron.BrowserWindow.getAllWindows().forEach((window) =>
    window.webContents.send("yandexMusicMod.storageValueUpdated", key, value),
  );

  // Мини-панель на панели задач включается/выключается на лету
  const taskbarControls = global.__yandexMusicModTaskbarControls;
  if (taskbarControls) taskbarControls.onSettingsChanged(key, value);

  // Плавающий мини-плеер (PiP) также реагирует на лету
  const pipPlayer = global.__yandexMusicModPipPlayer;
  if (pipPlayer) pipPlayer.onSettingsChanged(key, value);
});

// window API - выбор папки для загрузки треков
electron.ipcMain.handle("yandexMusicMod.selectDownloadFolder", async (_ev) => {
  const result = await electron.dialog.showOpenDialog({
    properties: ["openDirectory"],
    title: "Выберите папку для загрузки треков",
  });

  if (result.canceled || !result.filePaths.length) {
    return { success: false, path: null };
  }

  return { success: true, path: result.filePaths[0] };
});

// window API - открытие папки для загрузки треков
electron.ipcMain.handle("yandexMusicMod.openFolder", async (_ev, folderPath) => {
  try {
    require("child_process").exec(`start "" "${folderPath}"`);
    return { success: true };
  } catch (error) {
    console.error("Failed to open folder:", error);
    return { success: false, error: error.message };
  }
});

// window API - загрузка трека
electron.ipcMain.handle(
  "yandexMusicMod.downloadTrack",
  async (_ev, downloadInfo, trackMeta, customDownloadPath = null) => {
    const fileUrl = downloadInfo?.url || (Array.isArray(downloadInfo?.urls) ? downloadInfo.urls[0] : null);
    console.log("Backend get download request: ", fileUrl);

    if (!fileUrl) {
      return { ok: false, error: "URL аудиофайла отсутствует в ответе сервера" };
    }

    let saveFolder;
    if (customDownloadPath) {
      saveFolder = customDownloadPath;
    } else {
      try {
        const settings = parseSettingsText(fs.readFileSync(settingsFilePath, "utf8"));
        saveFolder = settings.downloadFolderPath || process.env.USERPROFILE + "\\YandexMod Download";
      } catch (e) {
        saveFolder = process.env.USERPROFILE + "\\YandexMod Download";
      }
    }
    if (!fs.existsSync(saveFolder)) {
      fs.mkdirSync(saveFolder, { recursive: true });
    }

    const codecStr = String(downloadInfo?.codec || "").toLowerCase();
    const isFlac = codecStr.includes("flac");
    const fileExtension = isFlac ? "flac" : "mp3";
    const artistsStr = Array.isArray(trackMeta?.artists) ? trackMeta.artists.map((a) => a.name).join(", ") : "Unknown";
    const trackFileName = sanitize(`${artistsStr} - ${trackMeta?.title || "Track"} ${trackMeta?.version || ""}`)
      .trim()
      .substring(0, 240);

    const trackFilePath = path.join(saveFolder, `${trackFileName}.${fileExtension}`);
    const randSuffix = Math.random().toString(36).substring(2, 9);
    const rawExt = codecStr.includes("mp4") ? "mp4" : isFlac ? "flac" : codecStr.includes("aac") ? "m4a" : "mp3";
    const trackRawTempPath = path.join(saveFolder, `.tmp_raw_${randSuffix}.${rawExt}`);
    const trackCoverTempPath = path.join(saveFolder, `.tmp_cover_${randSuffix}.jpg`);

    try {
      const response = await axios.get(fileUrl, {
        responseType: "arraybuffer",
        validateStatus: () => true,
      });

      if (response.status !== 200) {
        console.error(`Download failed with status: ${response.status}`);
        return { ok: false, error: `Ошибка скачивания (HTTP ${response.status})` };
      }

      // Расшифровка AES-CTR, если трек зашифрован (transport === "encraw" / есть ключ)
      const audioBytes = downloadInfo?.key
        ? Buffer.from(await decryptYandexAudio(response.data, downloadInfo.key))
        : Buffer.from(response.data);

      await fs.promises.writeFile(trackRawTempPath, audioBytes);

      const ffmpegArgs = ["-y", "-i", trackRawTempPath];
      let hasCover = false;

      // Скачиваем обложку во временный скрытый файл
      const rawCoverUri = trackMeta?.coverUri || trackMeta?.ogImage || trackMeta?.albums?.[0]?.coverUri;
      if (rawCoverUri) {
        try {
          const coverUrl = rawCoverUri.startsWith("http")
            ? rawCoverUri.replaceAll("%%", "1000x1000")
            : `https://${rawCoverUri.replaceAll("%%", "1000x1000")}`;
          const coverResponse = await axios.get(coverUrl, {
            responseType: "arraybuffer",
            validateStatus: () => true,
          });
          if (coverResponse.status === 200 && coverResponse.data?.byteLength > 0) {
            await fs.promises.writeFile(trackCoverTempPath, Buffer.from(coverResponse.data));
            hasCover = true;
          }
        } catch (err) {
          console.warn("Failed to download cover art:", err);
        }
      }

      if (hasCover) {
        ffmpegArgs.push("-i", trackCoverTempPath);
        ffmpegArgs.push("-map", "0:a:0", "-map", "1:v:0");
      } else {
        ffmpegArgs.push("-map", "0:a:0", "-vn");
      }

      // Кодек аудио: для чистого flac/mp3 копируем без потерь, для контейнеров flac-mp4 / aac-mp4 перепаковываем
      if (isFlac) {
        ffmpegArgs.push("-c:a", codecStr === "flac" ? "copy" : "flac");
      } else {
        if (codecStr === "mp3") {
          ffmpegArgs.push("-c:a", "copy");
        } else {
          ffmpegArgs.push("-c:a", "libmp3lame", "-b:a", "320k");
        }
        ffmpegArgs.push("-id3v2_version", "3");
      }

      if (hasCover) {
        ffmpegArgs.push("-c:v", "mjpeg", "-disposition:v:0", "attached_pic");
      }

      if (trackMeta?.title) {
        ffmpegArgs.push("-metadata", `title=${trackMeta.title}`);
      }
      if (trackMeta?.version) {
        ffmpegArgs.push("-metadata", `subtitle=${trackMeta.version}`);
      }
      if (Array.isArray(trackMeta?.artists) && trackMeta.artists.length > 0) {
        ffmpegArgs.push("-metadata", `artist=${trackMeta.artists.map((a) => a.name).join("/")}`);
      }
      if (trackMeta?.albums?.[0]?.title) {
        ffmpegArgs.push("-metadata", `album=${trackMeta.albums[0].title}`);
      }
      if (trackMeta?.albums?.[0]?.genre) {
        ffmpegArgs.push("-metadata", `genre=${trackMeta.albums[0].genre}`);
      }
      if (trackMeta?.albums?.[0]?.trackPosition?.index) {
        ffmpegArgs.push("-metadata", `track=${trackMeta.albums[0].trackPosition.index}`);
      }
      if (trackMeta?.albums?.[0]?.year) {
        ffmpegArgs.push("-metadata", `date=${trackMeta.albums[0].year}`);
      }
      ffmpegArgs.push("-metadata", "encoded_by=yandexMusicMod");
      ffmpegArgs.push(trackFilePath);

      await new Promise((resolve, reject) => {
        execFile(pathToFfmpeg, ffmpegArgs, { windowsHide: true }, (error, _stdout, stderr) => {
          if (error) {
            console.error("FFmpeg stderr:", stderr);
            reject(new Error(`FFmpeg error: ${error.message}`));
          } else {
            resolve();
          }
        });
      });
    } catch (err) {
      console.error("Download or decryption failed:", err);
      return { ok: false, error: "Download or decryption failed: " + (err?.message || err) };
    } finally {
      for (const tmp of [trackRawTempPath, trackCoverTempPath]) {
        try {
          if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
        } catch {}
      }
    }

    return { ok: true };
  },
);

// window API - обои главного экрана «Моей волны»
const WALLPAPER_MIME_BY_EXT = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
};

electron.ipcMain.handle("yandexMusicMod.selectVibeWallpaper", async () => {
  const result = await electron.dialog.showOpenDialog({
    properties: ["openFile"],
    title: "Выберите картинку для фона Моей волны",
    filters: [
      {
        name: "Изображения",
        extensions: ["jpg", "jpeg", "png", "webp", "gif", "bmp", "avif"],
      },
    ],
  });

  if (result.canceled || !result.filePaths.length) {
    return { success: false };
  }

  try {
    const sourcePath = result.filePaths[0];
    const ext = (path.extname(sourcePath) || ".jpg").toLowerCase();
    const targetFileName = `vibe_wallpaper${ext}`;
    const targetPath = path.join(appFolder, targetFileName);

    // Удаляем старые файлы обоев с другими расширениями
    for (const oldExt of Object.keys(WALLPAPER_MIME_BY_EXT)) {
      const candidate = path.join(appFolder, `vibe_wallpaper${oldExt}`);
      if (candidate !== targetPath && fs.existsSync(candidate)) {
        try {
          fs.unlinkSync(candidate);
        } catch {}
      }
    }

    fs.copyFileSync(sourcePath, targetPath);

    const settings = parseSettingsText(fs.readFileSync(settingsFilePath, "utf8"));
    settings["vibeWallpaper/fileName"] = path.basename(sourcePath);
    settings["vibeWallpaper/storedFile"] = targetFileName;
    settings["vibeWallpaper/enabled"] = true;
    settings["vibeWallpaper/updatedAt"] = Date.now();
    fs.writeFileSync(settingsFilePath, JSON.stringify(settings, null, 2));

    electron.BrowserWindow.getAllWindows().forEach((window) => {
      window.webContents.send("yandexMusicMod.storageValueUpdated", "vibeWallpaper/enabled", true);
      window.webContents.send("yandexMusicMod.storageValueUpdated", "vibeWallpaper/fileName", settings["vibeWallpaper/fileName"]);
      window.webContents.send("yandexMusicMod.storageValueUpdated", "vibeWallpaper/updatedAt", settings["vibeWallpaper/updatedAt"]);
    });

    return {
      success: true,
      fileName: settings["vibeWallpaper/fileName"],
    };
  } catch (error) {
    console.error("Failed to save vibe wallpaper:", error);
    return { success: false, error: error.message };
  }
});

electron.ipcMain.handle("yandexMusicMod.getVibeWallpaperDataUrl", async () => {
  try {
    const settings = parseSettingsText(fs.readFileSync(settingsFilePath, "utf8"));
    const storedFile = settings["vibeWallpaper/storedFile"];
    if (!storedFile) return null;

    const fullPath = path.join(appFolder, storedFile);
    if (!fs.existsSync(fullPath)) return null;

    const ext = path.extname(fullPath).toLowerCase();
    const mime = WALLPAPER_MIME_BY_EXT[ext] || "image/jpeg";
    const bytes = await fs.promises.readFile(fullPath);
    return `data:${mime};base64,${bytes.toString("base64")}`;
  } catch (error) {
    console.error("Failed to read vibe wallpaper:", error);
    return null;
  }
});

electron.ipcMain.handle("yandexMusicMod.clearVibeWallpaper", async () => {
  try {
    for (const ext of Object.keys(WALLPAPER_MIME_BY_EXT)) {
      const candidate = path.join(appFolder, `vibe_wallpaper${ext}`);
      if (fs.existsSync(candidate)) {
        try {
          fs.unlinkSync(candidate);
        } catch {}
      }
    }

    const settings = parseSettingsText(fs.readFileSync(settingsFilePath, "utf8"));
    delete settings["vibeWallpaper/fileName"];
    delete settings["vibeWallpaper/storedFile"];
    settings["vibeWallpaper/updatedAt"] = Date.now();
    fs.writeFileSync(settingsFilePath, JSON.stringify(settings, null, 2));

    electron.BrowserWindow.getAllWindows().forEach((window) => {
      window.webContents.send("yandexMusicMod.storageValueUpdated", "vibeWallpaper/fileName", null);
      window.webContents.send("yandexMusicMod.storageValueUpdated", "vibeWallpaper/updatedAt", settings["vibeWallpaper/updatedAt"]);
    });

    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// ============================================================================
// Обновление мода в 1 клик через GitHub Releases (Blin5423/Yandex-Music-Mod)
// ============================================================================
const nodeCrypto = require("crypto");
const { spawn: spawnChild } = require("child_process");
const originalFs = (() => {
  try {
    return require("original-fs");
  } catch {
    return fs;
  }
})();

function resolveModResourcesDir() {
  const candidates = [
    path.join(__dirname, "app", "yandexMusicMod"),
    path.join(__dirname, "..", "yandexMusicMod"),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(path.join(candidate, "renderer.js"))) return candidate;
    } catch {}
  }
  return candidates[0];
}

function getModBuildInfo() {
  const fallback = {
    modVersion: "v5",
    releaseTag: "v5-auto-updater",
    repo: "Blin5423/Yandex-Music-Mod",
    appVersion: electron.app.getVersion(),
    builtAt: "2026-11-29T10:30:00.000Z",
  };
  try {
    const infoPath = path.join(resolveModResourcesDir(), "mod-build-info.json");
    if (fs.existsSync(infoPath)) {
      const parsed = JSON.parse(fs.readFileSync(infoPath, "utf8"));
      return { ...fallback, ...parsed };
    }
  } catch (error) {
    console.warn("[ModUpdater] failed to read mod-build-info.json:", error);
  }
  return fallback;
}

function getPhysicalAsarSignature() {
  try {
    const asarFile = path.join(process.resourcesPath || "", "app.asar");
    if (originalFs.existsSync(asarFile)) {
      const stat = originalFs.statSync(asarFile);
      return `${stat.size}:${Math.floor(stat.mtimeMs)}`;
    }
  } catch {}
  return "dev";
}

function readModSettingsSafe() {
  try {
    return parseSettingsText(fs.readFileSync(settingsFilePath, "utf8"));
  } catch {
    return {};
  }
}

function writeModSettingsSafe(settings) {
  try {
    fs.writeFileSync(settingsFilePath, JSON.stringify(settings, null, 2));
  } catch (error) {
    console.error("[ModUpdater] failed to save settings:", error);
  }
}

// Результат тихой установки проверяем по факту, а не по факту запуска установщика.
// pendingRelease пишется ДО запуска setup; при следующем старте сверяем сигнатуру
// app.asar (размер+время) и версию приложения с ожидаемыми. Если архив не заменился —
// установка не удалась: не выдаём её за успех, снимаем пометку и уведомляем, чтобы
// апдейтер снова предлагал обновление (раньше неудачная установка «залипала» навсегда).
(() => {
  const settings = readModSettingsSafe();
  const pending = settings["updater/pendingRelease"];
  if (!pending) return;
  delete settings["updater/pendingRelease"];

  const signatureBefore = typeof pending.asarSignatureBefore === "string" ? pending.asarSignatureBefore : null;
  const signatureAfter = getPhysicalAsarSignature();
  const expectedVersion = typeof pending.expectedAppVersion === "string" ? pending.expectedAppVersion.trim() : "";
  const currentVersion = electron.app.getVersion();
  const changed = signatureBefore ? signatureAfter !== signatureBefore : true;
  const versionOk = expectedVersion ? currentVersion === expectedVersion : changed;
  const success = changed && versionOk;

  if (success) {
    settings["updater/installedRelease"] = {
      releaseId: pending.releaseId,
      tag: pending.tag,
      name: pending.name,
      assetDigest: pending.assetDigest || null,
      asarSignature: signatureAfter,
      installedAt: Date.now(),
    };
    delete settings["updater/lastInstallError"];
  } else {
    // Если раньше тот же релиз уже был ошибочно записан как установленный — убираем
    // эту запись, иначе checkModUpdate мог бы снова решить, что обновление не нужно.
    const previousInstalled = settings["updater/installedRelease"];
    if (
      previousInstalled &&
      ((pending.releaseId && previousInstalled.releaseId === pending.releaseId) ||
        (pending.tag && previousInstalled.tag === pending.tag))
    ) {
      delete settings["updater/installedRelease"];
    }
    settings["updater/lastInstallError"] = {
      releaseId: pending.releaseId || null,
      tag: pending.tag || null,
      at: Date.now(),
      expectedVersion: expectedVersion || null,
      currentVersion,
      reason: !changed ? "app.asar не изменился после тихой установки" : `версия осталась ${currentVersion}`,
    };
    try {
      if (electron.Notification.isSupported()) {
        new electron.Notification({
          title: "Яндекс Музыка Mod — обновление не установлено",
          body: `Тихая установка ${pending.tag || "новой версии"} не завершилась. Откройте меню мода → «Обновление» и обновитесь вручную.`,
        }).show();
      }
    } catch {}
    console.warn("[ModUpdater] тихая установка не подтвердилась:", settings["updater/lastInstallError"].reason);
  }
  writeModSettingsSafe(settings);
})();

function getActiveInstalledRelease() {
  const settings = readModSettingsSafe();
  const rec = settings["updater/installedRelease"];
  if (!rec) return null;
  if (rec.asarSignature && rec.asarSignature !== getPhysicalAsarSignature()) {
    return null;
  }
  return rec;
}

function getCurrentVersionLabel() {
  const buildInfo = getModBuildInfo();
  const activeInstalled = getActiveInstalledRelease();
  if (activeInstalled?.name || activeInstalled?.tag) {
    return activeInstalled.name || activeInstalled.tag;
  }
  return buildInfo.modVersion || buildInfo.releaseTag;
}

function broadcastUpdateProgress(payload) {
  electron.BrowserWindow.getAllWindows().forEach((win) => {
    try {
      if (!win.isDestroyed()) {
        win.webContents.send("yandexMusicMod.updateProgress", payload);
      }
    } catch {}
  });
}

electron.ipcMain.handle("yandexMusicMod.openExternalUrl", async (_ev, url) => {
  if (typeof url === "string" && (url.startsWith("https://") || url.startsWith("http://"))) {
    await electron.shell.openExternal(url);
    return { ok: true };
  }
  return { ok: false };
});

electron.ipcMain.handle("yandexMusicMod.getModVersionInfo", async () => {
  const buildInfo = getModBuildInfo();
  return {
    modVersion: getCurrentVersionLabel(),
    releaseTag: buildInfo.releaseTag,
    appVersion: buildInfo.appVersion || electron.app.getVersion(),
    repo: buildInfo.repo,
  };
});

async function fetchLatestReleaseViaWebFallback(repo) {
  const latestResp = await axios.get(`https://github.com/${repo}/releases/latest`, {
    headers: {
      Accept: "application/json",
      "User-Agent": "YandexMusicMod-Desktop",
    },
    maxRedirects: 5,
    timeout: 15000,
    validateStatus: () => true,
  });

  if (latestResp.status !== 200 || !latestResp.data?.tag_name) {
    return null;
  }

  const releaseId = Number(latestResp.data.id || 0);
  const tag = String(latestResp.data.tag_name).trim();

  // Читаем список файлов релиза напрямую со страницы expanded_assets (без лимитов API)
  const assetsResp = await axios.get(
    `https://github.com/${repo}/releases/expanded_assets/${encodeURIComponent(tag)}`,
    {
      headers: {
        "User-Agent": "YandexMusicMod-Desktop",
      },
      timeout: 15000,
      validateStatus: () => true,
    },
  );

  if (assetsResp.status !== 200 || typeof assetsResp.data !== "string") {
    return null;
  }

  const exeMatches = Array.from(assetsResp.data.matchAll(/href="([^"]+\.exe)"/gi))
    .map((m) => m[1])
    .filter((href) => href && !href.toLowerCase().includes("uninstaller"));

  if (exeMatches.length === 0) return null;

  const rawHref = exeMatches[0];
  const downloadUrl = rawHref.startsWith("http") ? rawHref : `https://github.com${rawHref}`;
  const assetName = decodeURIComponent(downloadUrl.split("/").pop() || "YandexMusicMod-Setup.exe");

  // Пытаемся подтянуть заголовок, дату и описание релиза из Atom-ленты (тоже без лимитов API)
  let name = tag;
  let body = "";
  let publishedAt = null;
  try {
    const atomResp = await axios.get(`https://github.com/${repo}/releases.atom`, {
      headers: { "User-Agent": "YandexMusicMod-Desktop" },
      timeout: 10000,
      validateStatus: () => true,
    });
    if (atomResp.status === 200 && typeof atomResp.data === "string") {
      const entries = atomResp.data.split("<entry>").slice(1);
      const matchedEntry = entries.find((entry) => entry.includes(`/releases/tag/${tag}"`));
      if (matchedEntry) {
        const titleMatch = matchedEntry.match(/<title>([\s\S]*?)<\/title>/i);
        const updatedMatch = matchedEntry.match(/<updated>([\s\S]*?)<\/updated>/i);
        const contentMatch = matchedEntry.match(/<content[^>]*>([\s\S]*?)<\/content>/i);
        if (titleMatch?.[1]) name = titleMatch[1].trim();
        if (updatedMatch?.[1]) publishedAt = updatedMatch[1].trim();
        if (contentMatch?.[1]) {
          body = contentMatch[1]
            .replaceAll("&lt;", "<")
            .replaceAll("&gt;", ">")
            .replaceAll("&amp;", "&")
            .replaceAll("&quot;", '"')
            .replace(/<br\s*\/?>/gi, "\n")
            .replace(/<\/p>|<\/li>|<\/h[1-6]>/gi, "\n")
            .replace(/<li[^>]*>/gi, "• ")
            .replace(/<[^>]+>/g, "")
            .replace(/\n{3,}/g, "\n\n")
            .trim();
        }
      }
    }
  } catch {}

  return {
    id: releaseId,
    tag_name: tag,
    name,
    body,
    draft: false,
    prerelease: false,
    published_at: publishedAt,
    html_url: `https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`,
    assets: [
      {
        name: assetName,
        size: 0,
        browser_download_url: downloadUrl,
        digest: null,
        updated_at: publishedAt,
      },
    ],
  };
}

electron.ipcMain.handle("yandexMusicMod.checkModUpdate", async () => {
  const buildInfo = getModBuildInfo();
  const currentVersion = getCurrentVersionLabel();
  const apiUrl = `https://api.github.com/repos/${buildInfo.repo}/releases/latest`;

  try {
    let release = null;
    let lastHttpStatus = 0;

    try {
      const response = await axios.get(apiUrl, {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "YandexMusicMod-Desktop",
        },
        timeout: 12000,
        validateStatus: () => true,
      });
      lastHttpStatus = response.status;
      if (response.status === 404) {
        return { ok: true, hasUpdate: false, currentVersion };
      }
      if (response.status === 200 && response.data) {
        release = response.data;
      }
    } catch {}

    // Если api.github.com ответил 403 (лимит 60 запросов/час на общий IP) или недоступен,
    // автоматически переключаемся на прямой канал github.com без лимитов!
    if (!release) {
      release = await fetchLatestReleaseViaWebFallback(buildInfo.repo);
    }

    if (!release) {
      return {
        ok: false,
        hasUpdate: false,
        currentVersion,
        error: lastHttpStatus
          ? `Не удалось проверить обновления (HTTP ${lastHttpStatus})`
          : "Не удалось подключиться к GitHub для проверки обновлений",
      };
    }

    if (release.draft || release.prerelease) {
      return { ok: true, hasUpdate: false, currentVersion };
    }

    const asset = Array.isArray(release.assets)
      ? release.assets.find(
          (item) =>
            typeof item?.name === "string" &&
            item.name.toLowerCase().endsWith(".exe") &&
            !item.name.toLowerCase().includes("uninstaller") &&
            item.browser_download_url,
        )
      : null;

    if (!asset) {
      return { ok: true, hasUpdate: false, currentVersion };
    }

    const releaseTag = String(release.tag_name || "").trim();
    const activeInstalled = getActiveInstalledRelease();

    let hasUpdate = true;

    // 1. Точное совпадение тега со встроенной сборкой
    if (releaseTag && (releaseTag === buildInfo.releaseTag || releaseTag === buildInfo.modVersion)) {
      hasUpdate = false;
    }

    // 2. Этот конкретный релиз уже установлен через 1-клик обновление
    if (
      activeInstalled &&
      (activeInstalled.releaseId === release.id ||
        (asset.digest && activeInstalled.assetDigest && activeInstalled.assetDigest === asset.digest))
    ) {
      hasUpdate = false;
    }

    // 3. Защита от ложного срабатывания на старый релиз, если текущая сборка скомпилирована позже него
    const releaseTimestamp = Date.parse(asset.updated_at || release.published_at || release.created_at || "");
    const builtTimestamp = Date.parse(buildInfo.builtAt || "");
    if (Number.isFinite(releaseTimestamp) && Number.isFinite(builtTimestamp) && releaseTimestamp <= builtTimestamp) {
      hasUpdate = false;
    }

    // 4. Если предыдущая тихая установка этого релиза не подтвердилась — предлагаем
    // обновление снова, даже если раньше оно ошибочно считалось установленным.
    const lastInstallError = readModSettingsSafe()["updater/lastInstallError"];
    if (
      lastInstallError &&
      ((lastInstallError.releaseId && lastInstallError.releaseId === release.id) ||
        (lastInstallError.tag && lastInstallError.tag === releaseTag))
    ) {
      hasUpdate = true;
    }

    return {
      ok: true,
      hasUpdate,
      currentVersion,
      release: {
        id: release.id,
        tag: releaseTag,
        name: String(release.name || releaseTag || "Новое обновление").trim(),
        body: String(release.body || "").trim(),
        publishedAt: release.published_at || null,
        htmlUrl: release.html_url || `https://github.com/${buildInfo.repo}/releases`,
        assetName: asset.name,
        assetSize: Number(asset.size || 0),
        downloadUrl: asset.browser_download_url,
        assetDigest: asset.digest || null,
      },
    };
  } catch (error) {
    console.warn("[ModUpdater] update check failed:", error);
    return {
      ok: false,
      hasUpdate: false,
      currentVersion,
      error: "Не удалось подключиться к GitHub для проверки обновлений",
    };
  }
});

let isModUpdateRunning = false;

electron.ipcMain.handle("yandexMusicMod.installModUpdate", async (_ev, releaseInfo) => {
  if (isModUpdateRunning) {
    return { ok: false, error: "Обновление уже скачивается" };
  }
  if (!releaseInfo?.downloadUrl) {
    return { ok: false, error: "Ссылка на установщик обновления не найдена" };
  }

  isModUpdateRunning = true;
  const tempUpdateDir = path.join(electron.app.getPath("temp"), "YandexMusicMod-Update");
  const safeExeName = sanitize(releaseInfo.assetName || "YandexMusicMod-Setup.exe") || "YandexMusicMod-Setup.exe";
  const tempSetupPath = path.join(tempUpdateDir, safeExeName);
  const helperScriptPath = path.join(tempUpdateDir, "apply-update.ps1");

  try {
    fs.mkdirSync(tempUpdateDir, { recursive: true });
    if (fs.existsSync(tempSetupPath)) {
      try {
        fs.unlinkSync(tempSetupPath);
      } catch {}
    }

    broadcastUpdateProgress({
      phase: "downloading",
      percent: 0,
      downloadedBytes: 0,
      totalBytes: Number(releaseInfo.assetSize || 0),
    });

    const response = await axios({
      method: "GET",
      url: releaseInfo.downloadUrl,
      responseType: "stream",
      maxRedirects: 10,
      timeout: 60000,
      headers: {
        "User-Agent": "YandexMusicMod-Desktop",
      },
    });

    const totalBytes = Number(response.headers["content-length"] || releaseInfo.assetSize || 0);
    let downloadedBytes = 0;
    let lastEmitAt = 0;
    const sha256 = nodeCrypto.createHash("sha256");

    await new Promise((resolve, reject) => {
      const fileStream = originalFs.createWriteStream(tempSetupPath);

      response.data.on("data", (chunk) => {
        downloadedBytes += chunk.length;
        sha256.update(chunk);

        const now = Date.now();
        if (now - lastEmitAt >= 100 || (totalBytes > 0 && downloadedBytes >= totalBytes)) {
          lastEmitAt = now;
          const percent = totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : 50;
          broadcastUpdateProgress({
            phase: "downloading",
            percent,
            downloadedBytes,
            totalBytes,
          });
        }
      });

      response.data.on("error", (err) => {
        fileStream.destroy();
        reject(err);
      });

      fileStream.on("error", (err) => {
        reject(err);
      });

      fileStream.on("finish", () => {
        resolve();
      });

      response.data.pipe(fileStream);
    });

    // Проверяем SHA-256 файла, если GitHub прислал digest ассета
    if (typeof releaseInfo.assetDigest === "string" && releaseInfo.assetDigest.toLowerCase().startsWith("sha256:")) {
      const actualDigest = `sha256:${sha256.digest("hex")}`.toLowerCase();
      const expectedDigest = releaseInfo.assetDigest.toLowerCase();
      if (actualDigest !== expectedDigest) {
        try {
          originalFs.unlinkSync(tempSetupPath);
        } catch {}
        isModUpdateRunning = false;
        broadcastUpdateProgress({
          phase: "error",
          percent: 0,
          error: "Скачанный файл повреждён (не совпала контрольная сумма). Попробуйте ещё раз.",
        });
        return { ok: false, error: "Контрольная сумма файла не совпала" };
      }
    }

    broadcastUpdateProgress({
      phase: "installing",
      percent: 100,
      downloadedBytes,
      totalBytes: totalBytes || downloadedBytes,
    });

    // Сохраняем отметку об устанавливаемом релизе до закрытия приложения.
    // asarSignatureBefore и expectedAppVersion нужны, чтобы при следующем старте
    // отличить реальную установку от неудачной тихой (см. проверку pendingRelease).
    const expectedAppVersion = (() => {
      const match = /(\d+\.\d+\.\d+)/.exec(String(releaseInfo.assetName || ""));
      return match ? match[1] : "";
    })();
    const settings = readModSettingsSafe();
    settings["updater/pendingRelease"] = {
      releaseId: releaseInfo.id,
      tag: releaseInfo.tag,
      name: releaseInfo.name,
      assetDigest: releaseInfo.assetDigest || null,
      asarSignatureBefore: getPhysicalAsarSignature(),
      expectedAppVersion,
    };
    writeModSettingsSafe(settings);

    // Чистый ASCII PowerShell-скрипт (пути передаются в Base64 UTF-8, чтобы кириллица в пути
    // "Яндекс Музыка Mod.exe" и имени пользователя Windows никогда не искажалась кодировкой).
    const psScript = [
      "param(",
      "  [int]$WaitPid = 0,",
      "  [string]$SetupB64 = '',",
      "  [string]$AppExeB64 = ''",
      ")",
      "$ErrorActionPreference = 'SilentlyContinue'",
      "$setupPath = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($SetupB64))",
      "$appExePath = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($AppExeB64))",
      "$appDir = Split-Path -Parent $appExePath",
      "$asarPath = Join-Path $appDir 'resources\\app.asar'",
      "$resultPath = Join-Path $env:TEMP 'YandexMusicMod-Update\\install-result.txt'",
      "$ok = $false",
      "$reason = 'unknown'",
      "if ($WaitPid -gt 0) { Wait-Process -Id $WaitPid -Timeout 15 -ErrorAction SilentlyContinue }",
      "Start-Sleep -Milliseconds 600",
      "for ($i = 0; $i -lt 40; $i++) {",
      "  $running = @(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.ExecutablePath -eq $appExePath })",
      "  if ($running.Count -eq 0) { break }",
      "  $running | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
      "  Start-Sleep -Milliseconds 500",
      "}",
      "Start-Sleep -Milliseconds 500",
      "$beforeLen = 0; $beforeTime = 0",
      "try { $item = Get-Item -LiteralPath $asarPath; $beforeLen = $item.Length; $beforeTime = $item.LastWriteTimeUtc.Ticks } catch { $reason = 'asar-not-found' }",
      "if (Test-Path -LiteralPath $setupPath) {",
      "  try {",
      "    $proc = Start-Process -FilePath $setupPath -ArgumentList '/S' -PassThru",
      "    if ($proc) { $null = $proc.WaitForExit(180000) }",
      "  } catch { $reason = 'setup-start-failed' }",
      "} else { $reason = 'setup-missing' }",
      "for ($i = 0; $i -lt 120; $i++) {",
      "  Start-Sleep -Milliseconds 1000",
      "  try {",
      "    $item = Get-Item -LiteralPath $asarPath",
      "    if ($item.Length -ne $beforeLen -or $item.LastWriteTimeUtc.Ticks -ne $beforeTime) { $ok = $true; break }",
      "  } catch {}",
      "}",
      "if ($ok) { $reason = 'ok' } elseif ($reason -eq 'unknown') { $reason = 'asar-unchanged' }",
      "try {",
      "  $dir = Split-Path -Parent $resultPath",
      "  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }",
      "  Set-Content -LiteralPath $resultPath -Value ('{0} {1}' -f $reason, (Get-Date).ToString('o')) -Encoding ASCII",
      "} catch {}",
      "if (Test-Path -LiteralPath $appExePath) { Start-Process -FilePath $appExePath -WorkingDirectory $appDir }",
      "Start-Sleep -Seconds 2",
      "if (Test-Path -LiteralPath $setupPath) { Remove-Item -LiteralPath $setupPath -Force -ErrorAction SilentlyContinue }",
      "",
    ].join("\r\n");

    fs.writeFileSync(helperScriptPath, psScript, "ascii");

    const setupB64 = Buffer.from(tempSetupPath, "utf8").toString("base64");
    const appExeB64 = Buffer.from(process.execPath, "utf8").toString("base64");

    const child = spawnChild(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        helperScriptPath,
        "-WaitPid",
        String(process.pid),
        "-SetupB64",
        setupB64,
        "-AppExeB64",
        appExeB64,
      ],
      {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      },
    );
    child.unref();

    setTimeout(() => {
      try {
        const taskbarControls = global.__yandexMusicModTaskbarControls;
        if (taskbarControls) taskbarControls.dispose();
        const pipPlayer = global.__yandexMusicModPipPlayer;
        if (pipPlayer) pipPlayer.dispose();
      } catch {}
      electron.app.exit(0);
    }, 450);

    return { ok: true };
  } catch (error) {
    console.error("[ModUpdater] install failed:", error);
    isModUpdateRunning = false;
    const message = error?.message || "Не удалось скачать обновление";
    broadcastUpdateProgress({
      phase: "error",
      percent: 0,
      error: message,
    });
    return { ok: false, error: message };
  }
});

// window API - открытие папки для загрузки треков
electron.ipcMain.on("yandexMusicMod.openDownloadDirectory", (_ev) => {
  let saveFolder;
  try {
    const settings = parseSettingsText(fs.readFileSync(settingsFilePath, "utf8"));
    saveFolder = settings.downloadFolderPath || process.env.USERPROFILE + "\\YandexMod Download";
  } catch (e) {
    saveFolder = process.env.USERPROFILE + "\\YandexMod Download";
  }
  require("child_process").exec('start "" "' + saveFolder + '"');
});

// Функция для расшифровки зашифрованного трека
async function decryptYandexAudio(encryptedData, secretKey) {
  const hexToUint8Array = (hexString) => new Uint8Array(hexString.match(/.{1,2}/g).map((byte) => parseInt(byte, 16)));
  const cryptoKey = await crypto.subtle.importKey("raw", hexToUint8Array(secretKey), { name: "AES-CTR" }, false, [
    "encrypt",
    "decrypt",
  ]);

  let counter = new Uint8Array(16);
  return crypto.subtle.decrypt({ name: "AES-CTR", counter, length: 128 }, cryptoKey, encryptedData);
}

// Discord RPC (из-за того, что main.js не бандлится а просто добавляется в оригинальный index.js, все импорты приходится делать вручную. Строчка ниже просто заменится на содержимое файла src\mod\features\utils\discordRPC.js)
mod_require("discordRPC");

// Режим разработчика: F12 открывает/закрывает DevTools окна Яндекс Музыки,
// если в настройках мода включён "devtools/enabled".
electron.app.on("browser-window-created", (_event, createdWindow) => {
  createdWindow.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.key !== "F12") return;

    let url = "";
    try {
      url = createdWindow.webContents.getURL();
    } catch (e) {}
    if (!url.startsWith("music-application://")) return;

    let devtoolsEnabled = true;
    try {
      const settings = parseSettingsText(fs.readFileSync(settingsFilePath, "utf8"));
      devtoolsEnabled = settings["devtools/enabled"] !== false;
    } catch (e) {}
    if (!devtoolsEnabled) return;

    event.preventDefault();
    createdWindow.webContents.toggleDevTools();
  });
});

// ============================================================================
// Мини-панель управления музыкой на панели задач Windows 11
// ============================================================================
(async () => {
  if (process.platform !== "win32") {
    console.log("[TaskbarControls] доступно только на Windows");
    return;
  }

  // Папка с ресурсами мода. Структура приложения отличается от версии к версии:
  // в новых сборках index.js лежит в корне app.asar, в старых — в app/main/.
  const modDir = (() => {
    const candidates = [
      path.join(__dirname, "app", "yandexMusicMod"),
      path.join(__dirname, "..", "yandexMusicMod"),
    ];
    for (const candidate of candidates) {
      try {
        if (fs.existsSync(path.join(candidate, "renderer.js"))) return candidate;
      } catch (e) {}
    }
    return candidates[0];
  })();

  const taskbarRuntimeDir = path.join(modDir, "taskbar");
  const taskbarModulePath = path.join(taskbarRuntimeDir, "taskbar-main.js");

  // Temporary local diagnostics, off by default; never changes playback behavior.
  if (process.env.YMM_TASKBAR_DIAGNOSTICS === "1") {
    try {
      require(path.join(taskbarRuntimeDir, "diagnostics.cjs")).install({ electron });
    } catch {
      console.warn("[TaskbarDiagnostics] Could not start local diagnostics");
    }
  }

  try {
    if (!fs.existsSync(taskbarModulePath)) {
      console.error("[TaskbarControls] не найден модуль панели:", taskbarModulePath);
      return;
    }

    const { createTaskbarControls } = require(taskbarModulePath);

    await electron.app.whenReady();

    // Ждём главное окно Яндекс Музыки, чтобы наши окна не оказались первыми
    // в BrowserWindow.getAllWindows() (это ломает single-instance/Discord RPC).
    const musicWindow = await new Promise((resolve) => {
      const isMusicWindow = (win) => {
        try {
          return !win.isDestroyed() && win.webContents.getURL().startsWith("music-application://");
        } catch (e) {
          return false;
        }
      };

      const existing = electron.BrowserWindow.getAllWindows().find(isMusicWindow);
      if (existing) return resolve(existing);

      const startedAt = Date.now();
      const timer = setInterval(() => {
        const found = electron.BrowserWindow.getAllWindows().find(isMusicWindow);
        if (found) {
          clearInterval(timer);
          resolve(found);
        } else if (Date.now() - startedAt > 30000) {
          clearInterval(timer);
          resolve(null);
        }
      }, 300);
    });

    if (!musicWindow) console.warn("[TaskbarControls] главное окно не найдено, всё равно запускаемся");

    const taskbarControls = createTaskbarControls({
      electron,
      settingsFilePath,
      assetsDir: taskbarRuntimeDir,
    });

    global.__yandexMusicModTaskbarControls = taskbarControls;

    // Инициализация плавающего мини-плеера поверх окон (Picture-in-Picture)
    const pipRuntimeDir = path.join(modDir, "pip");
    const pipModulePath = path.join(pipRuntimeDir, "pip-main.js");
    let pipPlayer = null;
    if (fs.existsSync(pipModulePath)) {
      try {
        const { createPipPlayer } = require(pipModulePath);
        pipPlayer = createPipPlayer({
          electron,
          settingsFilePath,
          assetsDir: pipRuntimeDir,
        });
        global.__yandexMusicModPipPlayer = pipPlayer;
      } catch (pipErr) {
        console.error("[PipPlayer] ошибка создания:", pipErr);
      }
    }

    electron.app.on("before-quit", () => {
      try {
        taskbarControls.dispose();
      } catch (e) {
        console.error("[TaskbarControls] dispose error", e);
      }
      try {
        if (pipPlayer) pipPlayer.dispose();
      } catch {}
    });

    // Если главное окно закрыли (выход из приложения) — панель тоже убираем.
    if (musicWindow) {
      musicWindow.on("closed", () => {
        try {
          taskbarControls.dispose();
        } catch (e) {}
        try {
          if (pipPlayer) pipPlayer.dispose();
        } catch {}
      });
    }

    taskbarControls.init();
    if (pipPlayer) pipPlayer.init();
  } catch (error) {
    console.error("[TaskbarControls] ошибка инициализации", error);
  }
})();

// ─────────────────────────────────────────────────────────────────────────
// Лёгкая проверка новой версии ОФИЦИАЛЬНОГО клиента (только уведомление).
//
// Официальный автоапдейтер отключён якорями A01–A03: он тихо качал обновление
// и при депрекации версии мог принудительно переустановить клиент, затёрев мод.
// Здесь — безопасная альтернатива: ОДИН раз за запуск читаем stable/latest.yml,
// сравниваем версию с установленной и, если вышла новая, показываем нативное
// уведомление. НИЧЕГО не скачиваем и не устанавливаем — мод остаётся нетронутым.
// ─────────────────────────────────────────────────────────────────────────
(() => {
  const CLIENT_UPDATE_NOTICE_FILE = path.join(appFolder, "mod_client_update_notice.json");
  const CLIENT_LATEST_YML_URL = "https://music-desktop-application.s3.yandex.net/stable/latest.yml";

  const parseManifestVersion = (text) => {
    const match = String(text).match(/^version:\s*"?([0-9]+(?:\.[0-9]+)*)"?/m);
    return match ? match[1] : null;
  };

  const compareVersions = (a, b) => {
    const pa = String(a).split(".").map(Number);
    const pb = String(b).split(".").map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const diff = (pa[i] || 0) - (pb[i] || 0);
      if (diff) return diff;
    }
    return 0;
  };

  const readNotifiedVersion = () => {
    try {
      return JSON.parse(fs.readFileSync(CLIENT_UPDATE_NOTICE_FILE, "utf8")).notifiedVersion || null;
    } catch {
      return null;
    }
  };

  const writeNotifiedVersion = (version) => {
    try {
      fs.writeFileSync(
        CLIENT_UPDATE_NOTICE_FILE,
        JSON.stringify({ notifiedVersion: version, checkedAt: new Date().toISOString() }, null, 2),
      );
    } catch (error) {
      console.error("[ClientUpdateCheck] не удалось сохранить отметку уведомления:", error);
    }
  };

  (async () => {
    try {
      await electron.app.whenReady();

      const currentVersion = electron.app.getVersion(); // напр. "5.130.1"
      const response = await axios.get(CLIENT_LATEST_YML_URL, { timeout: 15000 });
      const latestVersion = parseManifestVersion(response.data);

      if (!latestVersion) {
        console.warn("[ClientUpdateCheck] не удалось прочитать версию из latest.yml");
        return;
      }

      if (compareVersions(latestVersion, currentVersion) <= 0) {
        console.log(`[ClientUpdateCheck] клиент актуален (${currentVersion})`);
        return;
      }

      // Не спамим: одно уведомление на каждую новую версию.
      if (readNotifiedVersion() === latestVersion) return;

      const notification = new electron.Notification({
        title: "Яндекс Музыка Mod — вышло обновление клиента",
        body:
          `Доступна версия ${latestVersion} (у вас ${currentVersion}). ` +
          `Автоустановка отключена, поэтому обновитесь вручную по чек-листу миграции.`,
      });
      notification.show();

      writeNotifiedVersion(latestVersion);
      console.log(
        `[ClientUpdateCheck] показано уведомление о версии ${latestVersion} (текущая ${currentVersion})`,
      );
    } catch (error) {
      // Сеть / парсинг / показ уведомления не должны влиять на работу клиента.
      console.error("[ClientUpdateCheck] ошибка проверки (игнорируется):", error && error.message);
    }
  })();
})();
