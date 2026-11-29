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
    const settings = JSON.parse(fs.readFileSync(settingsFilePath, "utf8"));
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
  const settings = fs.readFileSync(settingsFilePath, "utf8") || "{}";
  const parsed = JSON.parse(settings);
  return parsed[key] !== undefined ? parsed[key] : null;
});

// window API - установка настроек пользователя
electron.ipcMain.on("yandexMusicMod.setStorageValue", (_ev, key, value) => {
  const settings = JSON.parse(fs.readFileSync(settingsFilePath, "utf8"));
  settings[key] = value;
  fs.writeFileSync(settingsFilePath, JSON.stringify(settings, null, 2));

  electron.BrowserWindow.getAllWindows().forEach((window) =>
    window.webContents.send("yandexMusicMod.storageValueUpdated", key, value),
  );

  // Мини-панель на панели задач включается/выключается на лету
  const taskbarControls = global.__yandexMusicModTaskbarControls;
  if (taskbarControls) taskbarControls.onSettingsChanged(key, value);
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
        const settings = JSON.parse(fs.readFileSync(settingsFilePath, "utf8"));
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

    const settings = JSON.parse(fs.readFileSync(settingsFilePath, "utf8") || "{}");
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
    const settings = JSON.parse(fs.readFileSync(settingsFilePath, "utf8") || "{}");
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

    const settings = JSON.parse(fs.readFileSync(settingsFilePath, "utf8") || "{}");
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

// window API - открытие папки для загрузки треков
electron.ipcMain.on("yandexMusicMod.openDownloadDirectory", (_ev) => {
  let saveFolder;
  try {
    const settings = JSON.parse(fs.readFileSync(settingsFilePath, "utf8"));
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
      const settings = JSON.parse(fs.readFileSync(settingsFilePath, "utf8"));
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

    electron.app.on("before-quit", () => {
      try {
        taskbarControls.dispose();
      } catch (e) {
        console.error("[TaskbarControls] dispose error", e);
      }
    });

    // Если главное окно закрыли (выход из приложения) — панель тоже убираем.
    if (musicWindow) {
      musicWindow.on("closed", () => {
        try {
          taskbarControls.dispose();
        } catch (e) {}
      });
    }

    taskbarControls.init();
  } catch (error) {
    console.error("[TaskbarControls] ошибка инициализации", error);
  }
})();
