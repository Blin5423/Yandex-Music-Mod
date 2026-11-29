"use strict";

/**
 * Плавающий мини-плеер поверх всех окон (Picture-in-Picture) с 5 стилями
 * и поддержкой пользовательских размеров окна (ширина x высота).
 */

const fs = require("fs");
const path = require("path");

const STYLE_DIMENSIONS = {
  glass: { width: 364, height: 122 },
  poster: { width: 228, height: 228 },
  island: { width: 368, height: 140 },
  lyrics: { width: 380, height: 164 },
  glow: { width: 380, height: 106 },
};

const MIN_WIDTH = 180;
const MAX_WIDTH = 720;
const MIN_HEIGHT = 72;
const MAX_HEIGHT = 560;

const NATIVE_PLAYER_ACTION_CHANNEL = "desktop:player:action";
const NATIVE_ACTIONS = {
  prev: "MOVE_BACKWARD",
  next: "MOVE_FORWARD",
};

function clampInt(val, min, max, fallback) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function createPipPlayer(options) {
  const electron = options.electron;
  const { BrowserWindow, ipcMain, screen } = electron;
  const assetsDir = options.assetsDir;
  const settingsFilePath = options.settingsFilePath;

  let pipWindow = null;
  let ipcBound = false;
  let enabled = false;
  let currentStyle = "glass";
  let currentOpacity = 94;
  let customSizes = {}; // { [style]: { width, height } }
  let lastPlayerState = null;

  // Фиксация координат и точного размера на время перетаскивания
  // (защита от бага Electron setPosition на Windows с масштабированием 125%/150%)
  let dragAnchor = null;

  function readSettings() {
    try {
      return JSON.parse(fs.readFileSync(settingsFilePath, "utf8") || "{}");
    } catch {
      return {};
    }
  }

  function writeSettingPatch(patch) {
    try {
      const settings = readSettings();
      Object.assign(settings, patch);
      fs.writeFileSync(settingsFilePath, JSON.stringify(settings, null, 2));
      for (const [key, value] of Object.entries(patch)) {
        BrowserWindow.getAllWindows().forEach((win) => {
          try {
            if (!win.isDestroyed() && win !== pipWindow) {
              win.webContents.send("yandexMusicMod.storageValueUpdated", key, value);
            }
          } catch {}
        });
      }
    } catch (error) {
      console.error("[PipPlayer] Failed to write settings:", error);
    }
  }

  function loadConfigFromSettings() {
    const s = readSettings();
    enabled = s["pipPlayer/enabled"] === true;
    const st = s["pipPlayer/style"];
    currentStyle = STYLE_DIMENSIONS[st] ? st : "glass";
    const op = Number(s["pipPlayer/opacity"]);
    currentOpacity = Number.isFinite(op) ? Math.min(100, Math.max(50, Math.round(op))) : 94;
    customSizes = s["pipPlayer/customSizes"] && typeof s["pipPlayer/customSizes"] === "object" ? s["pipPlayer/customSizes"] : {};
  }

  function getBaseDimensions(style) {
    return STYLE_DIMENSIONS[style] || STYLE_DIMENSIONS.glass;
  }

  function getDimensionsForStyle(style) {
    const base = getBaseDimensions(style);
    const custom = customSizes?.[style];
    if (custom && typeof custom === "object") {
      return {
        width: clampInt(custom.width, MIN_WIDTH, MAX_WIDTH, base.width),
        height: clampInt(custom.height, MIN_HEIGHT, MAX_HEIGHT, base.height),
      };
    }
    return { width: base.width, height: base.height };
  }

  function applyFixedWindowSize(win, x, y, width, height) {
    if (!win || win.isDestroyed()) return;
    try {
      win.setMinimumSize(width, height);
      win.setMaximumSize(width, height);
    } catch {}
    win.setBounds({ x: Math.round(x), y: Math.round(y), width, height }, false);
  }

  function getInitialBounds(style) {
    const dims = getDimensionsForStyle(style);
    const s = readSettings();
    const savedPos = s["pipPlayer/position"];
    const primary = screen.getPrimaryDisplay().workArea;

    let x = primary.x + primary.width - dims.width - 28;
    let y = primary.y + primary.height - dims.height - 28;

    if (savedPos && Number.isFinite(savedPos.x) && Number.isFinite(savedPos.y)) {
      const displays = screen.getAllDisplays();
      const onAnyDisplay = displays.some((d) => {
        const wa = d.workArea;
        return (
          savedPos.x + 60 > wa.x &&
          savedPos.x < wa.x + wa.width - 40 &&
          savedPos.y + 40 > wa.y &&
          savedPos.y < wa.y + wa.height - 30
        );
      });
      if (onAnyDisplay) {
        x = Math.round(savedPos.x);
        y = Math.round(savedPos.y);
      }
    }

    return { x, y, width: dims.width, height: dims.height };
  }

  function getMusicWindows() {
    return BrowserWindow.getAllWindows().filter((win) => {
      if (!win || win === pipWindow || win.isDestroyed()) return false;
      try {
        return win.webContents.getURL().startsWith("music-application://");
      } catch {
        return false;
      }
    });
  }

  function openMusicWindow() {
    const wins = getMusicWindows();
    const mainWin = wins[0];
    if (!mainWin) return;
    try {
      if (mainWin.isMinimized()) mainWin.restore();
      if (!mainWin.isVisible()) mainWin.show();
      mainWin.focus();
    } catch {}
  }

  function hideMusicWindowsToTray() {
    for (const win of getMusicWindows()) {
      try {
        if (!win.isDestroyed()) {
          win.hide();
        }
      } catch {}
    }
  }

  function sendConfigToPip() {
    if (!pipWindow || pipWindow.isDestroyed()) return;
    const dims = getDimensionsForStyle(currentStyle);
    const baseDims = getBaseDimensions(currentStyle);
    pipWindow.webContents.send("yandexMusicMod.pipConfig", {
      style: currentStyle,
      opacity: currentOpacity,
      width: dims.width,
      height: dims.height,
      baseWidth: baseDims.width,
      baseHeight: baseDims.height,
    });
  }

  function sendStateToPip() {
    if (!pipWindow || pipWindow.isDestroyed() || !lastPlayerState) return;
    pipWindow.webContents.send("yandexMusicMod.pipState", lastPlayerState);
  }

  function requestFreshStateFromRenderer() {
    for (const win of getMusicWindows()) {
      try {
        win.webContents.send("yandexMusicMod.pipCommand", "requestState");
      } catch {}
    }
  }

  function applyTopmost() {
    if (!pipWindow || pipWindow.isDestroyed()) return;
    try {
      pipWindow.setAlwaysOnTop(true, "screen-saver");
    } catch {}
  }

  function ensurePipWindow() {
    if (pipWindow && !pipWindow.isDestroyed()) {
      const dims = getDimensionsForStyle(currentStyle);
      const b = pipWindow.getBounds();
      if (b.width !== dims.width || b.height !== dims.height) {
        applyFixedWindowSize(pipWindow, b.x, b.y, dims.width, dims.height);
      }
      if (currentStyle !== "island") {
        pipWindow.setIgnoreMouseEvents(false);
      }
      sendConfigToPip();
      sendStateToPip();
      if (!pipWindow.isVisible()) {
        pipWindow.showInactive();
      }
      applyTopmost();
      requestFreshStateFromRenderer();
      return;
    }

    const bounds = getInitialBounds(currentStyle);

    pipWindow = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      minWidth: bounds.width,
      maxWidth: bounds.width,
      minHeight: bounds.height,
      maxHeight: bounds.height,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: true,
      type: "toolbar",
      alwaysOnTop: true,
      title: "Yandex Music Mod — Мини-плеер",
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false,
        sandbox: false,
        backgroundThrottling: false,
        devTools: false,
        spellcheck: false,
      },
    });

    pipWindow.setMenuBarVisibility(false);
    pipWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

    pipWindow.on("blur", applyTopmost);
    pipWindow.on("focus", applyTopmost);

    pipWindow.webContents.on("did-finish-load", () => {
      if (!pipWindow || pipWindow.isDestroyed()) return;
      if (!enabled) return;

      if (currentStyle === "island") {
        pipWindow.setIgnoreMouseEvents(true, { forward: true });
      } else {
        pipWindow.setIgnoreMouseEvents(false);
      }

      sendConfigToPip();
      sendStateToPip();
      pipWindow.showInactive();
      applyTopmost();
      requestFreshStateFromRenderer();
    });

    pipWindow.on("closed", () => {
      pipWindow = null;
    });

    pipWindow.loadFile(path.join(assetsDir, "pip.html")).catch((err) => {
      console.error("[PipPlayer] Failed to load pip.html:", err);
    });
  }

  function hidePipWindow() {
    dragAnchor = null;
    if (!pipWindow || pipWindow.isDestroyed()) return;
    try {
      pipWindow.hide();
    } catch {}
  }

  function resetPosition() {
    const dims = getDimensionsForStyle(currentStyle);
    const primary = screen.getPrimaryDisplay().workArea;
    const x = primary.x + primary.width - dims.width - 28;
    const y = primary.y + primary.height - dims.height - 28;
    writeSettingPatch({ "pipPlayer/position": { x, y } });
    if (pipWindow && !pipWindow.isDestroyed()) {
      applyFixedWindowSize(pipWindow, x, y, dims.width, dims.height);
    }
  }

  function dispatchNativeOrRenderer(command, value) {
    if (command === "openApp" || command === "restoreMainApp") {
      enabled = false;
      hidePipWindow();
      writeSettingPatch({ "pipPlayer/enabled": false });
      openMusicWindow();
      return;
    }

    if (command === "closePip") {
      enabled = false;
      hidePipWindow();
      writeSettingPatch({ "pipPlayer/enabled": false });
      return;
    }

    if (NATIVE_ACTIONS[command]) {
      const musicWins = getMusicWindows();
      if (musicWins[0]) {
        try {
          musicWins[0].webContents.send(NATIVE_PLAYER_ACTION_CHANNEL, NATIVE_ACTIONS[command]);
          setTimeout(requestFreshStateFromRenderer, 150);
          return;
        } catch {}
      }
    }

    for (const win of getMusicWindows()) {
      try {
        win.webContents.send("yandexMusicMod.pipCommand", command, value);
      } catch {}
    }
  }

  function bindIpc() {
    if (ipcBound) return;
    ipcBound = true;

    ipcMain.on("yandexMusicMod.pipState", (_ev, state) => {
      lastPlayerState = state;
      sendStateToPip();
    });

    ipcMain.on("yandexMusicMod.pipCommand", (_ev, command, value) => {
      dispatchNativeOrRenderer(command, value);
    });

    ipcMain.on("yandexMusicMod.pipMousePassthrough", (_ev, passthrough) => {
      if (!pipWindow || pipWindow.isDestroyed()) return;
      if (currentStyle !== "island" || dragAnchor) {
        pipWindow.setIgnoreMouseEvents(false);
        return;
      }
      if (passthrough) {
        pipWindow.setIgnoreMouseEvents(true, { forward: true });
      } else {
        pipWindow.setIgnoreMouseEvents(false);
      }
    });

    ipcMain.on("yandexMusicMod.pipDragStart", () => {
      if (!pipWindow || pipWindow.isDestroyed()) return;
      const cursor = screen.getCursorScreenPoint();
      const b = pipWindow.getBounds();
      const dims = getDimensionsForStyle(currentStyle);
      dragAnchor = {
        startCursorX: cursor.x,
        startCursorY: cursor.y,
        startWinX: b.x,
        startWinY: b.y,
        lockedWidth: dims.width,
        lockedHeight: dims.height,
      };
    });

    ipcMain.on("yandexMusicMod.pipDragMove", () => {
      if (!dragAnchor || !pipWindow || pipWindow.isDestroyed()) return;
      const cursor = screen.getCursorScreenPoint();
      const nextX = Math.round(dragAnchor.startWinX + (cursor.x - dragAnchor.startCursorX));
      const nextY = Math.round(dragAnchor.startWinY + (cursor.y - dragAnchor.startCursorY));
      // ВАЖНО: используем setBounds с жёстко зафиксированными lockedWidth/lockedHeight,
      // а НЕ setPosition — в Windows при масштабировании >100% setPosition в Electron
      // округляет физические пиксели вверх и раздувает окно на +1px каждый кадр!
      pipWindow.setBounds(
        {
          x: nextX,
          y: nextY,
          width: dragAnchor.lockedWidth,
          height: dragAnchor.lockedHeight,
        },
        false,
      );
    });

    ipcMain.on("yandexMusicMod.pipDragEnd", () => {
      if (!dragAnchor || !pipWindow || pipWindow.isDestroyed()) {
        dragAnchor = null;
        return;
      }
      const { lockedWidth, lockedHeight } = dragAnchor;
      dragAnchor = null;
      const b = pipWindow.getBounds();
      applyFixedWindowSize(pipWindow, b.x, b.y, lockedWidth, lockedHeight);
      writeSettingPatch({ "pipPlayer/position": { x: b.x, y: b.y } });
    });

    ipcMain.handle("yandexMusicMod.pipResetPosition", () => {
      resetPosition();
      return { ok: true };
    });

    // Вход в режим мини-плеера по кнопке в шапке окна:
    // сразу показывает мини-плеер и прячет основное окно Яндекс Музыки в трей.
    ipcMain.handle("yandexMusicMod.enterPipMode", () => {
      loadConfigFromSettings();
      enabled = true;
      writeSettingPatch({ "pipPlayer/enabled": true });
      ensurePipWindow();
      hideMusicWindowsToTray();
      return { ok: true };
    });
  }

  function syncWithSettings() {
    loadConfigFromSettings();
    if (enabled) {
      ensurePipWindow();
    } else {
      hidePipWindow();
    }
  }

  function onSettingsChanged(key) {
    if (typeof key === "string" && key.startsWith("pipPlayer/")) {
      if (key === "pipPlayer/position") return;
      syncWithSettings();
    }
  }

  function init() {
    bindIpc();
    syncWithSettings();
  }

  function dispose() {
    dragAnchor = null;
    if (pipWindow && !pipWindow.isDestroyed()) {
      try {
        pipWindow.destroy();
      } catch {}
    }
    pipWindow = null;
  }

  return {
    init,
    dispose,
    onSettingsChanged,
  };
}

module.exports = { createPipPlayer };
