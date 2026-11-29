"use strict";

/**
 * Плавающий мини-плеер поверх всех окон (Picture-in-Picture) с 5 стилями:
 *  1. glass  — Стеклянная карточка (356 x 116)
 *  2. poster — Обложка-квадрат (224 x 224)
 *  3. island — Островок-капсула (360 x 136 холст; в покое клики мимо капсулы проходят насквозь)
 *  4. lyrics — С текстом песни и адаптивным свечением (376 x 160)
 *  5. glow   — Как 4-я версия (адаптивное свечение), но без блока текста (376 x 102)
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

const NATIVE_PLAYER_ACTION_CHANNEL = "desktop:player:action";
const NATIVE_ACTIONS = {
  prev: "MOVE_BACKWARD",
  next: "MOVE_FORWARD",
};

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
  let lastPlayerState = null;

  let dragAnchor = null; // { startScreenX, startScreenY, startWinX, startWinY }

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
  }

  function getDimensionsForStyle(style) {
    return STYLE_DIMENSIONS[style] || STYLE_DIMENSIONS.glass;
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

  function sendConfigToPip() {
    if (!pipWindow || pipWindow.isDestroyed()) return;
    pipWindow.webContents.send("yandexMusicMod.pipConfig", {
      style: currentStyle,
      opacity: currentOpacity,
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
        pipWindow.setBounds({ x: b.x, y: b.y, width: dims.width, height: dims.height }, false);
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
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: false,
      movable: true,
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
      pipWindow.setBounds({ x, y, width: dims.width, height: dims.height }, false);
    }
  }

  function dispatchNativeOrRenderer(command, value) {
    if (command === "openApp") {
      openMusicWindow();
      return;
    }

    if (command === "closePip") {
      enabled = false;
      hidePipWindow();
      writeSettingPatch({ "pipPlayer/enabled": false });
      return;
    }

    // Для prev / next используем также родной канал Яндекс Музыки, чтобы работало мгновенно даже в трее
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
      if (currentStyle !== "island") {
        pipWindow.setIgnoreMouseEvents(false);
        return;
      }
      if (passthrough) {
        pipWindow.setIgnoreMouseEvents(true, { forward: true });
      } else {
        pipWindow.setIgnoreMouseEvents(false);
      }
    });

    ipcMain.on("yandexMusicMod.pipDragStart", (_ev, point) => {
      if (!pipWindow || pipWindow.isDestroyed()) return;
      const b = pipWindow.getBounds();
      dragAnchor = {
        startScreenX: Number(point?.screenX || 0),
        startScreenY: Number(point?.screenY || 0),
        startWinX: b.x,
        startWinY: b.y,
      };
    });

    ipcMain.on("yandexMusicMod.pipDragMove", (_ev, point) => {
      if (!dragAnchor || !pipWindow || pipWindow.isDestroyed()) return;
      const dx = Number(point?.screenX || 0) - dragAnchor.startScreenX;
      const dy = Number(point?.screenY || 0) - dragAnchor.startScreenY;
      const nextX = Math.round(dragAnchor.startWinX + dx);
      const nextY = Math.round(dragAnchor.startWinY + dy);
      pipWindow.setPosition(nextX, nextY, false);
    });

    ipcMain.on("yandexMusicMod.pipDragEnd", () => {
      if (!dragAnchor || !pipWindow || pipWindow.isDestroyed()) {
        dragAnchor = null;
        return;
      }
      dragAnchor = null;
      const b = pipWindow.getBounds();
      writeSettingPatch({ "pipPlayer/position": { x: b.x, y: b.y } });
    });

    ipcMain.handle("yandexMusicMod.pipResetPosition", () => {
      resetPosition();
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
