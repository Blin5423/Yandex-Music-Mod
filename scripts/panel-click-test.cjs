// Тестовый стенд мини-панели: создаёт окно с ТОЙ ЖЕ конфигурацией, что и
// taskbar-main.js, загружает настоящие panel.html/panel.js и логирует команды.
// Управление — через файл .preview/clicktest-control.json ({"cmd":"hide"|"show"|"focus"|"quit"}).
// Запуск: cmd /c "set ELECTRON_RUN_AS_NODE=&& <electron.exe> scripts\panel-click-test.cjs"
const { app, BrowserWindow, ipcMain, screen, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const runtimeDir = path.resolve(__dirname, "..", "src", "mod", "features", "taskbar-controls", "runtime");
const previewDir = path.resolve(__dirname, "..", ".preview");
const controlFile = path.join(previewDir, "clicktest-control.json");

const PANEL_WIDTH = 134;
const PANEL_HEIGHT = 38;
const POPUP_WIDTH = 240;
const POPUP_HEIGHT = 46;

const log = (...args) => console.log("[PANELTEST]", ...args);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let panel = null;
let popup = null;
let popupTimer = null;
let helper = null;
let pendingFeedback = 0;
let lastVolume = 88;

function applyTopmost() {
  if (panel && !panel.isDestroyed()) panel.setAlwaysOnTop(true, "screen-saver");
  if (popup && !popup.isDestroyed() && popup.isVisible()) {
    popup.setAlwaysOnTop(true, "screen-saver");
    popup.setIgnoreMouseEvents(true);
  }
}

function nativeHandle(win) {
  try {
    return Number(win.getNativeWindowHandle().readBigUInt64LE(0));
  } catch {
    return 0;
  }
}

function showPanel() {
  if (!panel || panel.isDestroyed()) return;
  panel.setIgnoreMouseEvents(false);
  applyTopmost();
  panel.showInactive();
  log("SHOWN");
}

function hidePanel() {
  if (popup && !popup.isDestroyed() && popup.isVisible()) popup.hide();
  if (panel && !panel.isDestroyed() && panel.isVisible()) panel.hide();
  log("HIDDEN");
}

function showPopup(volume, muted) {
  if (!popup || popup.isDestroyed()) return;
  if (panel && !panel.isDestroyed()) {
    const b = panel.getBounds();
    const buttonWidth = (PANEL_WIDTH - 2 - 6) / 4;
    const centerX = b.x + 1 + 3 + buttonWidth * 3.5;
    const x = Math.round(centerX - POPUP_WIDTH / 2);
    const y = b.y - 8 - POPUP_HEIGHT;
    popup.setBounds({ x, y, width: POPUP_WIDTH, height: POPUP_HEIGHT });
  }
  popup.setAlwaysOnTop(true, "screen-saver");
  popup.setIgnoreMouseEvents(true);
  popup.webContents.send("yandexMusicMod.taskbarVolume", { volume, muted });
  popup.showInactive();

  if (popupTimer) clearTimeout(popupTimer);
  popupTimer = setTimeout(() => {
    popupTimer = null;
    if (popup && !popup.isDestroyed()) popup.hide();
  }, 1500);
}

async function main() {
  await app.whenReady();

  const display = screen.getPrimaryDisplay();
  const scale = display.scaleFactor;
  // Ставим панель на реальное место на панели задач (как это делает трекер).
  const x = Math.round(display.bounds.x + display.bounds.width - 134 - 420);
  const y = Math.round(display.workArea.y + display.workArea.height + 5);

  panel = new BrowserWindow({
    x,
    y,
    width: PANEL_WIDTH,
    height: PANEL_HEIGHT,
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
    title: "Yandex Music Mod — панель управления",
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      sandbox: false,
      backgroundThrottling: false,
      devTools: false,
      spellcheck: false,
    },
  });
  panel.setMenuBarVisibility(false);
  panel.setIgnoreMouseEvents(false);
  panel.on("blur", applyTopmost);
  await panel.loadFile(path.join(runtimeDir, "panel.html"));
  panel.webContents.send("yandexMusicMod.taskbarState", { isPlaying: true, volume: 88, muted: false });

  popup = new BrowserWindow({
    width: POPUP_WIDTH,
    height: POPUP_HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    resizable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    title: "Yandex Music Mod — громкость",
    webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false, backgroundThrottling: false },
  });
  popup.setIgnoreMouseEvents(true);
  await popup.loadFile(path.join(runtimeDir, "popup.html"));

  ipcMain.on("yandexMusicMod.taskbarCommand", (_event, payload) => {
    log("CMD", JSON.stringify(payload));
    if (payload && (payload.type === "setVolume" || payload.type === "toggleMute")) {
      pendingFeedback = Date.now();
      if (payload.type === "setVolume") lastVolume = Number(payload.value);
    }
  });

  // имитация ответа renderer-а: обновляем состояние и всплывающее окно
  setInterval(() => {
    if (!panel || panel.isDestroyed()) return;
    if (pendingFeedback && Date.now() - pendingFeedback < 1500) {
      pendingFeedback = 0;
      panel.webContents.send("yandexMusicMod.taskbarState", {
        isPlaying: true,
        volume: lastVolume,
        muted: lastVolume === 0,
      });
      showPopup(lastVolume, lastVolume === 0);
    }
  }, 40);

  showPanel();
  log("HWND_PANEL", nativeHandle(panel));
  log("HWND_POPUP", nativeHandle(popup));
  log("READY", JSON.stringify({ x, y, width: PANEL_WIDTH, height: PANEL_HEIGHT, scale }));

  // Управление из теста
  let focusInFlight = false;
  setInterval(async () => {
    let command = "";
    try {
      command = JSON.parse(fs.readFileSync(controlFile, "utf8")).cmd || "";
    } catch {
      return;
    }
    if (command === "hide") {
      fs.writeFileSync(controlFile, JSON.stringify({ cmd: "none" }));
      hidePanel();
    } else if (command === "raise") {
      fs.writeFileSync(controlFile, JSON.stringify({ cmd: "none" }));
      applyTopmost();
      log("RAISED");
    } else if (command === "show") {
      fs.writeFileSync(controlFile, JSON.stringify({ cmd: "none" }));
      showPanel();
    } else if (command === "focus" && !focusInFlight) {
      focusInFlight = true;
      fs.writeFileSync(controlFile, JSON.stringify({ cmd: "none" }));
      // Настоящее другое окно, которое забирает фокус
      helper = new BrowserWindow({
        x: 20,
        y: 20,
        width: 260,
        height: 140,
        frame: false,
        alwaysOnTop: true,
        skipTaskbar: false,
        title: "focus-helper",
        backgroundColor: "#101010",
      });
      await helper.loadURL("data:text/html,<body style='background:%23101010'></body>");
      helper.show();
      helper.focus();
      log("FOCUS_STOLEN");
      await sleep(2000);
      if (helper && !helper.isDestroyed()) helper.destroy();
      helper = null;
      focusInFlight = false;
      log("FOCUS_RETURNED");
    } else if (command === "quit") {
      fs.writeFileSync(controlFile, JSON.stringify({ cmd: "none" }));
      log("QUIT");
      app.quit();
    }
  }, 120);

  setTimeout(() => app.quit(), 180000);
}

app.whenReady().then(main).catch((error) => {
  console.error(error);
  app.quit();
});
