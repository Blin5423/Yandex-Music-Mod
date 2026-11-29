// Визуальная и функциональная проверка мини-панели и всплывающего окна громкости.
// Запуск: cmd /c "set ELECTRON_RUN_AS_NODE=&& <electron.exe> scripts\panel-preview.cjs"
const { app, BrowserWindow, desktopCapturer, ipcMain, screen } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const runtimeDir = path.resolve(__dirname, "..", "src", "mod", "features", "taskbar-controls", "runtime");
const outDir = path.resolve(__dirname, "..", ".preview");

const PANEL_WIDTH = 134;
const PANEL_HEIGHT = 38;
const POPUP_WIDTH = 240;
const POPUP_HEIGHT = 46;

// Координаты, которые отдаёт трекер (физические пиксели): стрелка "^" и панель задач.
const ANCHOR = { x: 2066, y: 1380, h: 60, dpi: 120 };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function computeLayout() {
  const display = screen.getPrimaryDisplay();
  const scale = ANCHOR.dpi / 96;
  const x = Math.round(ANCHOR.x / scale - 5 - PANEL_WIDTH);
  const y = Math.round(ANCHOR.y / scale + (ANCHOR.h / scale - PANEL_HEIGHT) / 2);
  const buttonWidth = (PANEL_WIDTH - 2 - 6) / 4;
  const volumeCenterX = x + 1 + 3 + buttonWidth * 3.5;
  const popupX = Math.round(volumeCenterX - POPUP_WIDTH / 2);
  const popupY = y - 8 - POPUP_HEIGHT;
  return { display, scale, x, y, popupX, popupY, buttonWidth };
}

const receivedCommands = [];

async function captureScreen(fileName) {
  const display = screen.getPrimaryDisplay();
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: { width: display.bounds.width, height: display.bounds.height },
  });
  if (!sources.length) return;
  const image = sources[0].thumbnail;
  fs.writeFileSync(path.join(outDir, fileName), image.toPNG());
  console.log("saved", fileName, image.getSize());
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });

  ipcMain.on("yandexMusicMod.taskbarCommand", (_event, payload) => {
    receivedCommands.push(payload);
    console.log("IPC command from panel:", JSON.stringify(payload));
  });

  const layout = computeLayout();
  console.log("layout", { x: layout.x, y: layout.y, popupX: layout.popupX, popupY: layout.popupY });

  const panel = new BrowserWindow({
    x: layout.x,
    y: layout.y,
    width: PANEL_WIDTH,
    height: PANEL_HEIGHT,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    skipTaskbar: true,
    focusable: false,
    resizable: false,
    alwaysOnTop: true,
    webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false },
  });
  panel.setAlwaysOnTop(true, "screen-saver");
  await panel.loadFile(path.join(runtimeDir, "panel.html"));
  // тёмный фон панели задач — чтобы было видно рамку и цвет иконок
  await panel.webContents.insertCSS("html,body{background:#202020 !important}");

  const popup = new BrowserWindow({
    x: layout.popupX,
    y: layout.popupY,
    width: POPUP_WIDTH,
    height: POPUP_HEIGHT,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    skipTaskbar: true,
    focusable: false,
    resizable: false,
    alwaysOnTop: true,
    webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false },
  });
  popup.setAlwaysOnTop(true, "screen-saver");
  popup.setIgnoreMouseEvents(true);
  await popup.loadFile(path.join(runtimeDir, "popup.html"));
  await popup.webContents.insertCSS("html,body{background:#202020 !important}");

  const sendState = (state) => panel.webContents.send("yandexMusicMod.taskbarState", state);
  const sendVolume = (volume) =>
    popup.webContents.send("yandexMusicMod.taskbarVolume", { volume, muted: volume === 0 });

  const scenarios = [
    { name: "playing-88", state: { isPlaying: true, volume: 88, muted: false }, popup: 88 },
    { name: "paused-45", state: { isPlaying: false, volume: 45, muted: false }, popup: null },
    { name: "playing-12", state: { isPlaying: true, volume: 12, muted: false }, popup: 12 },
    { name: "playing-0", state: { isPlaying: true, volume: 0, muted: true }, popup: 0 },
  ];

  await sleep(500);

  for (const scenario of scenarios) {
    sendState(scenario.state);
    if (scenario.popup !== null) sendVolume(scenario.popup);
    await sleep(400);

    const panelImage = await panel.capturePage();
    fs.writeFileSync(path.join(outDir, `panel-${scenario.name}.png`), panelImage.toPNG());

    if (scenario.popup !== null) {
      const popupImage = await popup.capturePage();
      fs.writeFileSync(path.join(outDir, `popup-${scenario.name}.png`), popupImage.toPNG());
    }
    console.log("captured", scenario.name);
  }

  // Наведение на кнопку звука — проверяем hover-подсветку.
  const buttonY = PANEL_HEIGHT / 2;
  const volumeX = 1 + 3 + layout.buttonWidth * 3.5;
  panel.webContents.sendInputEvent({ type: "mouseMove", x: Math.round(volumeX), y: buttonY });
  await sleep(250);
  sendState({ isPlaying: true, volume: 88, muted: false });
  await sleep(250);
  fs.writeFileSync(path.join(outDir, "panel-hover-volume.png"), (await panel.capturePage()).toPNG());

  // --- функциональные клики по кнопкам панели ---
  receivedCommands.length = 0;

  const click = async (x, y) => {
    panel.webContents.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
    panel.webContents.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
    await sleep(120);
  };

  await click(19, buttonY); // prev
  await click(51, buttonY); // play/pause
  await click(83, buttonY); // next
  await click(Math.round(volumeX), buttonY); // mute
  await sleep(200);

  // колесо мыши по кнопке звука: вверх (+5%) и вниз (-5%)
  const wheel = async (deltaY) => {
    panel.webContents.sendInputEvent({ type: "mouseWheel", x: Math.round(volumeX), y: buttonY, deltaX: 0, deltaY, canScroll: true });
    await sleep(150);
  };
  await wheel(-120); // вверх → +5
  await wheel(-120); // вверх → +5
  await wheel(120); // вниз → -5
  await sleep(200);

  console.log("commands:", JSON.stringify(receivedCommands));

  // Полный скриншот: панель должна быть поверх панели задач.
  sendState({ isPlaying: true, volume: 88, muted: false });
  sendVolume(88);
  panel.setAlwaysOnTop(true, "screen-saver");
  popup.setAlwaysOnTop(true, "screen-saver");
  await sleep(500);
  await captureScreen("screen-full.png");

  fs.writeFileSync(path.join(outDir, "commands.json"), JSON.stringify(receivedCommands, null, 2));

  app.quit();
}

app.whenReady().then(main).catch((error) => {
  console.error(error);
  app.quit();
});
