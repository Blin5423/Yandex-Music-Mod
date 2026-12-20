"use strict";

/**
 * Мини-панель управления музыкой на панели задач Windows 11.
 *
 * main-процесс:
 *  - создаёт два прозрачных BrowserWindow (панель и всплывающее окно громкости);
 *  - держит один долгоживущий скрытый процесс powershell.exe, который через
 *    UI Automation находит кнопку раскрытия трея (^) и отдаёт её координаты;
 *  - пересылает команды панели в renderer Яндекс Музыки и обратно состояние плеера.
 *
 * Панель не попадает в панель задач и в Alt+Tab (skipTaskbar + WS_EX_TOOLWINDOW),
 * (skipTaskbar: true).
 */

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const PANEL_COLLAPSED_WIDTH = 170;
const PANEL_EXPANDED_WIDTH = 314;
const PANEL_HEIGHT = 38;
const PANEL_GAP = 5;

const POPUP_WIDTH = 240;
const POPUP_HEIGHT = 46;
const POPUP_GAP = 8;
const POPUP_VISIBLE_MS = 1500;
const HOVER_WATCH_INTERVAL_MS = 250;

const TRACKER_RESTART_DELAY_MS = 3000;
const TRACKER_FALLBACK_DELAY_MS = 5000;

// Родной канал управления плеером Яндекс Музыки (им же пользуется её трей).
// Работает даже при свёрнутом/узком окне, в отличие от кликов по DOM.
const NATIVE_PLAYER_ACTION_CHANNEL = "desktop:player:action";
const NATIVE_PLAYER_STATE_CHANNEL = "desktop:player:state";
const NATIVE_ACTIONS = {
  prev: "MOVE_BACKWARD",
  next: "MOVE_FORWARD",
};

// Если родной канал плеера молчит дольше этого времени, DOM-опрос renderer-а
// начинает перебивать lastState.isPlaying — самовосстановление после
// пропущенного родного события или действия, которое оказалось no-op.
const NATIVE_QUIET_MS = 1500;

const IPC = {
  stateFromRenderer: "yandexMusicMod.taskbarState",
  commandFromPanel: "yandexMusicMod.taskbarCommand",
  commandToRenderer: "yandexMusicMod.taskbarCommand",
  stateToPanel: "yandexMusicMod.taskbarState",
  collapseToPanel: "yandexMusicMod.taskbarCollapse",
  volumeToPopup: "yandexMusicMod.taskbarVolume",
};

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function createTaskbarControls(options) {
  const electron = options.electron;
  const { app, BrowserWindow, ipcMain, screen } = electron;
  const assetsDir = options.assetsDir;
  const settingsFilePath = options.settingsFilePath;

  const log = (...args) => console.log("[TaskbarControls]", ...args);

  let enabled = true;
  let equalizerEnabled = readSettings()["taskbarControls/equalizerEnabled"] !== false;
  let started = false;

  let panelWindow = null;
  let popupWindow = null;
  let popupTimer = null;
  let panelExpanded = false;
  let hoverWatchTimer = null;
  let outsideHoverTicks = 0;

  let trackerProcess = null;
  let trackerBuffer = "";
  let trackerRestartTimer = null;
  let trackerFallbackTimer = null;

  let lastAnchor = null; // { x, y, h, dpi } в физических пикселях
  let lastState = { isPlaying: false, volume: 100, muted: false, track: null };
  let pendingVolumeFeedback = 0;
  let ipcHandlersBound = false;
  let displayListenersBound = false;

  // true, как только приложение само прислало состояние плеера по родному каналу
  let nativePlayerStateSeen = false;
  // Метка времени последнего события родного канала с булевым isPlaying
  // (включая «unchanged»-события): окно молчания для DOM-сверки.
  let lastNativeStateAt = 0;
  // true, если renderer сообщил, что window.musicDesktop.player доступен
  let rendererHasNativePlayerBridge = false;

  const ownWindows = new Set();

  // ---------------------------------------------------------------- settings

  function readSettings() {
    try {
      return JSON.parse(fs.readFileSync(settingsFilePath, "utf8"));
    } catch {
      return {};
    }
  }

  function isEnabledInSettings() {
    return readSettings()["taskbarControls/enabled"] !== false;
  }

  // ---------------------------------------------------------------- windows

  function getCurrentPanelWidth() {
    return PANEL_EXPANDED_WIDTH;
  }

  function createPanelWindow() {
    panelWindow = new BrowserWindow({
      width: PANEL_EXPANDED_WIDTH,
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
      // ВАЖНО: окно должно быть активируемым (focusable: true).
      // С WS_EX_NOACTIVATE (focusable: false) Windows 11 перестаёт доставлять
      // ЛКМ в страницу (при этом hover и колесо продолжают работать).
      // type: "toolbar" ставит WS_EX_TOOLWINDOW — окно не попадает в Alt+Tab.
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

    ownWindows.add(panelWindow);
    panelWindow.setMenuBarVisibility(false);
    panelWindow.setIgnoreMouseEvents(false);
    panelWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

    // Панель всегда должна оставаться над панелью задач, но переустанавливать
    // alwaysOnTop имеет смысл только по событиям, а не таймером каждые 2 секунды
    // (постоянный SetWindowPos мешает доставке ввода).
    panelWindow.on("blur", () => {
      applyTopmost();
    });
    panelWindow.on("focus", () => {
      applyTopmost();
    });

    panelWindow.webContents.on("did-finish-load", () => {
      sendStateToPanel();
    });

    panelWindow.on("closed", () => {
      ownWindows.delete(panelWindow);
      panelWindow = null;
    });

    panelWindow.loadFile(path.join(assetsDir, "panel.html")).catch((error) => {
      log("failed to load panel.html:", error);
    });
  }

  function createPopupWindow() {
    popupWindow = new BrowserWindow({
      width: POPUP_WIDTH,
      height: POPUP_HEIGHT,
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
      focusable: false,
      alwaysOnTop: true,
      title: "Yandex Music Mod — громкость",
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false,
        sandbox: false,
        backgroundThrottling: false,
        devTools: false,
        spellcheck: false,
      },
    });

    ownWindows.add(popupWindow);
    popupWindow.setAlwaysOnTop(true, "screen-saver");
    popupWindow.setMenuBarVisibility(false);
    // Окно громкости не должно перехватывать клики пользователя.
    popupWindow.setIgnoreMouseEvents(true);
    popupWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

    popupWindow.on("closed", () => {
      ownWindows.delete(popupWindow);
      popupWindow = null;
    });

    popupWindow.loadFile(path.join(assetsDir, "popup.html")).catch((error) => {
      log("failed to load popup.html:", error);
    });
  }

  function sendStateToPanel() {
    if (!panelWindow || panelWindow.isDestroyed()) return;
    try {
      panelWindow.webContents.send(IPC.stateToPanel, { ...lastState, equalizerEnabled });
    } catch {
      // окно могло быть уничтожено между проверкой и отправкой
    }
  }

  // ---------------------------------------------------------------- geometry

  function getDisplay() {
    return screen.getPrimaryDisplay();
  }

  function getScale(anchor) {
    const display = getDisplay();
    if (anchor && Number.isFinite(anchor.dpi) && anchor.dpi > 0) return anchor.dpi / 96;
    return display.scaleFactor || 1;
  }

  /**
   * Пересчитывает физические координаты WinAPI в логические DIP.
   * anchor: { x, y, h, dpi } — левая граница кнопки "^" и вертикальные границы
   * панели задач в физических пикселях.
   *
   * Правый край панели жёстко фиксируется в rightEdge, а расширение идёт влево —
   * благодаря этому 4 кнопки справа не смещаются при раздвижении панели.
   */
  function setPanelBoundsFromAnchor(anchor) {
    if (!panelWindow || panelWindow.isDestroyed()) return;

    const display = getDisplay();
    const scale = getScale(anchor);
    const width = getCurrentPanelWidth();

    const anchorX = anchor.x / scale;
    const taskbarTop = anchor.y / scale;
    const taskbarHeight = anchor.h / scale;

    const rightEdge = Math.round(anchorX - PANEL_GAP);
    let x = rightEdge - width;
    let y = Math.round(taskbarTop + (taskbarHeight - PANEL_HEIGHT) / 2);

    const bounds = display.bounds; // DIP
    x = clamp(x, bounds.x, bounds.x + bounds.width - width);
    y = clamp(y, bounds.y, bounds.y + bounds.height - PANEL_HEIGHT);

    const current = panelWindow.getBounds();
    if (current.x !== x || current.y !== y || current.width !== width || current.height !== PANEL_HEIGHT) {
      panelWindow.setBounds({ x, y, width, height: PANEL_HEIGHT });
    }

    if (!panelWindow.isVisible()) showPanelWindow();

    positionPopup();
  }

  /** Показывает панель, не забирая фокус у активного окна. */
  function showPanelWindow() {
    if (!panelWindow || panelWindow.isDestroyed()) return;
    // После hide()/показов окно обязано снова принимать мышь.
    panelWindow.setIgnoreMouseEvents(false);
    panelWindow.showInactive();
    // Поднимаем ПОСЛЕ показа: show() может переставить окно в низ полосы topmost.
    applyTopmost();
  }

  /** Поднимает панель над панелью задач (вызывается по событиям, не таймером). */
  function applyTopmost() {
    if (panelWindow && !panelWindow.isDestroyed()) {
      panelWindow.setAlwaysOnTop(true, "screen-saver");
    }
    if (popupWindow && !popupWindow.isDestroyed() && popupWindow.isVisible()) {
      popupWindow.setAlwaysOnTop(true, "screen-saver");
      popupWindow.setIgnoreMouseEvents(true);
    }
  }

  function stopHoverWatch() {
    outsideHoverTicks = 0;
    if (hoverWatchTimer) {
      clearInterval(hoverWatchTimer);
      hoverWatchTimer = null;
    }
  }

  function startHoverWatch() {
    stopHoverWatch();
    hoverWatchTimer = setInterval(() => {
      if (!panelExpanded || !panelWindow || panelWindow.isDestroyed() || !panelWindow.isVisible()) {
        stopHoverWatch();
        return;
      }

      const cursor = screen.getCursorScreenPoint();
      const bounds = panelWindow.getBounds();
      const inside =
        cursor.x >= bounds.x - 4 &&
        cursor.x <= bounds.x + bounds.width + 4 &&
        cursor.y >= bounds.y - 4 &&
        cursor.y <= bounds.y + bounds.height + 4;

      if (inside) {
        outsideHoverTicks = 0;
      } else {
        outsideHoverTicks += 1;
        if (outsideHoverTicks >= 2) {
          stopHoverWatch();
          try {
            panelWindow.webContents.send(IPC.collapseToPanel);
          } catch {
            setPanelExpanded(false);
          }
        }
      }
    }, HOVER_WATCH_INTERVAL_MS);
  }

  function setPanelExpanded(nextExpanded) {
    const normalized = nextExpanded === true;
    if (panelExpanded === normalized) return;
    panelExpanded = normalized;

    if (panelExpanded) startHoverWatch();
    else stopHoverWatch();

    if (!panelWindow || panelWindow.isDestroyed()) return;
    if (lastAnchor) setPanelBoundsFromAnchor(lastAnchor);
    else if (panelWindow.isVisible()) setPanelBoundsFallback();
  }

  /** Нативный Win32 HWND панели (нужен трекеру для проверки реального Z-order). */
  function getPanelHwnd() {
    if (!panelWindow || panelWindow.isDestroyed()) return 0;
    try {
      const buffer = panelWindow.getNativeWindowHandle();
      // x64: 8 байт, x86: 4 байта
      return buffer.length >= 8 ? Number(buffer.readBigUInt64LE(0)) : buffer.readUInt32LE(0);
    } catch (error) {
      log("failed to read panel hwnd:", error && error.message);
      return 0;
    }
  }

  /**
   * Резервная раскладка, если PowerShell-трекер недоступен: ставим панель у правого
   * края панели задач (над часами), чтобы функциональность осталась рабочей.
   */
  function setPanelBoundsFallback() {
    if (!panelWindow || panelWindow.isDestroyed()) return;

    const display = getDisplay();
    const workArea = display.workArea;
    const bounds = display.bounds;
    const width = getCurrentPanelWidth();
    const taskbarHeight = clamp(Math.round(bounds.height - workArea.height), 24, 96);

    const x = clamp(
      workArea.x + workArea.width - width - 8,
      bounds.x,
      bounds.x + bounds.width - width,
    );
    const y = clamp(
      workArea.y + workArea.height + Math.round((taskbarHeight - PANEL_HEIGHT) / 2),
      bounds.y,
      bounds.y + bounds.height - PANEL_HEIGHT,
    );

    panelWindow.setBounds({ x, y, width, height: PANEL_HEIGHT });
    if (!panelWindow.isVisible()) showPanelWindow();

    positionPopup();
  }

  function positionPopup() {
    if (!popupWindow || popupWindow.isDestroyed() || !panelWindow || panelWindow.isDestroyed()) return;

    const bounds = panelWindow.getBounds();
    const display = getDisplay();
    const screenBounds = display.bounds;

    // Кнопка звука всегда прижата к правому краю капсулы (1px рамка + 4px отступ + 15px центр кнопки = 20px).
    const volumeCenterX = bounds.x + bounds.width - 20;

    let x = Math.round(volumeCenterX - POPUP_WIDTH / 2);
    let y = bounds.y - POPUP_GAP - POPUP_HEIGHT;

    x = clamp(x, screenBounds.x, screenBounds.x + screenBounds.width - POPUP_WIDTH);
    if (y < screenBounds.y) {
      // Панель задач сверху экрана — показываем окно под панелью.
      y = bounds.y + PANEL_HEIGHT + POPUP_GAP;
    }

    const current = popupWindow.getBounds();
    if (current.x !== x || current.y !== y) {
      popupWindow.setBounds({ x, y, width: POPUP_WIDTH, height: POPUP_HEIGHT });
    }
  }

  function showVolumePopup(volume, muted) {
    if (!popupWindow || popupWindow.isDestroyed()) return;

    positionPopup();
    popupWindow.setAlwaysOnTop(true, "screen-saver");
    popupWindow.setIgnoreMouseEvents(true);
    try {
      popupWindow.webContents.send(IPC.volumeToPopup, { volume, muted });
    } catch {
      return;
    }
    popupWindow.showInactive();

    if (popupTimer) clearTimeout(popupTimer);
    popupTimer = setTimeout(() => {
      popupTimer = null;
      if (popupWindow && !popupWindow.isDestroyed()) popupWindow.hide();
    }, POPUP_VISIBLE_MS);
  }

  function hidePanel() {
    panelExpanded = false;
    stopHoverWatch();
    if (popupTimer) {
      clearTimeout(popupTimer);
      popupTimer = null;
    }
    if (popupWindow && !popupWindow.isDestroyed() && popupWindow.isVisible()) popupWindow.hide();
    if (panelWindow && !panelWindow.isDestroyed() && panelWindow.isVisible()) {
      try {
        panelWindow.webContents.send(IPC.collapseToPanel);
      } catch {}
      panelWindow.hide();
    }
  }

  // ---------------------------------------------------------------- tracker

  function getTrackerScriptPath() {
    const userDataPath = app.getPath("userData");
    const scriptPath = path.join(userDataPath, "yandex-music-mod-taskbar-tracker.ps1");
    try {
      // fs.readFileSync("utf8") в Node/Electron НЕ срезает BOM (\uFEFF), если он уже был в исходнике.
      // Срезаем любые ведущие BOM перед записью, иначе двойной \uFEFF\uFEFF ломает парсер PowerShell!
      const rawSource = fs.readFileSync(path.join(assetsDir, "tracker.ps1"), "utf8");
      const cleanSource = rawSource.replace(/^\uFEFF+/, "");
      let current = "";
      try {
        current = fs.readFileSync(scriptPath, "utf8");
      } catch {
        current = "";
      }
      if (current !== cleanSource) {
        fs.mkdirSync(userDataPath, { recursive: true });
        fs.writeFileSync(scriptPath, cleanSource, "utf8");
      }
      return scriptPath;
    } catch (error) {
      log("tracker script is not available:", error && error.message);
      return null;
    }
  }

  function handleTrackerMessage(message) {
    if (!message || typeof message !== "object") return;

    // Трекер сообщает, что панель задач реально перекрыла мини-панель в Z-order
    // (например, после открытия/закрытия трея "^" или клика по панели задач).
    if (message.action === "raise") {
      if (panelWindow && !panelWindow.isDestroyed() && panelWindow.isVisible()) {
        panelWindow.moveTop();
        applyTopmost();
      }
      return;
    }

    // Трекер сообщает, что курсор покинул развёрнутую панель — плавно складываем CSS-блок
    if (message.action === "collapse") {
      if (panelWindow && !panelWindow.isDestroyed()) {
        try {
          panelWindow.webContents.send(IPC.collapseToPanel);
        } catch {}
      }
      return;
    }

    if (message.visible !== true) {
      lastAnchor = null;
      hidePanel();
      return;
    }

    if (
      !Number.isFinite(message.x) ||
      !Number.isFinite(message.y) ||
      !Number.isFinite(message.h) ||
      message.h <= 0
    ) {
      return;
    }

    lastAnchor = {
      x: message.x,
      y: message.y,
      h: message.h,
      dpi: Number.isFinite(message.dpi) ? message.dpi : undefined,
    };

    if (trackerFallbackTimer) {
      clearTimeout(trackerFallbackTimer);
      trackerFallbackTimer = null;
    }

    setPanelBoundsFromAnchor(lastAnchor);
  }

  function handleTrackerOutput(chunk) {
    trackerBuffer += chunk.toString("utf8");
    let newlineIndex;
    while ((newlineIndex = trackerBuffer.indexOf("\n")) >= 0) {
      const line = trackerBuffer.slice(0, newlineIndex).trim();
      trackerBuffer = trackerBuffer.slice(newlineIndex + 1);
      if (!line) continue;
      try {
        handleTrackerMessage(JSON.parse(line));
      } catch {
        // не-JSON строки (например, сообщения PowerShell) просто игнорируем
      }
    }
    // защита от бесконечного роста буфера, если процесс пишет мусор
    if (trackerBuffer.length > 8192) trackerBuffer = "";
  }

  function scheduleTrackerRestart() {
    if (!enabled) return;
    if (trackerRestartTimer) return;
    trackerRestartTimer = setTimeout(() => {
      trackerRestartTimer = null;
      startTracker();
    }, TRACKER_RESTART_DELAY_MS);
  }

  function startTracker() {
    if (!enabled || trackerProcess) return;

    const scriptPath = getTrackerScriptPath();
    if (!scriptPath) {
      setPanelBoundsFallback();
      return;
    }

    try {
      trackerProcess = spawn(
        "powershell.exe",
        [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-WindowStyle",
          "Hidden",
          "-File",
          scriptPath,
          "-ParentPid",
          String(process.pid),
          "-PanelHwnd",
          String(getPanelHwnd() || 0),
          "-CollapsedDip",
          String(PANEL_COLLAPSED_WIDTH),
          "-ExpandedDip",
          String(PANEL_EXPANDED_WIDTH),
        ],
        { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
      );
    } catch (error) {
      log("failed to start powershell tracker:", error && error.message);
      trackerProcess = null;
      setPanelBoundsFallback();
      return;
    }

    trackerBuffer = "";

    if (trackerProcess.stdout) trackerProcess.stdout.on("data", handleTrackerOutput);
    if (trackerProcess.stderr) {
      trackerProcess.stderr.on("data", (chunk) => {
        const text = chunk.toString("utf8").trim();
        if (text) log("tracker stderr:", text.slice(0, 400));
      });
    }

    trackerProcess.on("error", (error) => {
      log("tracker process error:", error && error.message);
    });

    trackerProcess.on("exit", (code) => {
      trackerProcess = null;
      if (!enabled) return;
      if (code !== 0) log("tracker exited with code", code);
      scheduleTrackerRestart();
    });

    // Если PowerShell не успел отдать координаты — показываем панель в резервном месте
    // (не сбрасываем уже идущий таймер при перезапусках трекера).
    if (!lastAnchor && !trackerFallbackTimer) {
      trackerFallbackTimer = setTimeout(() => {
        trackerFallbackTimer = null;
        if (!lastAnchor && enabled) {
          log("tracker did not report geometry in time, using fallback placement");
          setPanelBoundsFallback();
        }
      }, TRACKER_FALLBACK_DELAY_MS);
    }
  }

  function stopTracker() {
    if (trackerRestartTimer) {
      clearTimeout(trackerRestartTimer);
      trackerRestartTimer = null;
    }
    if (trackerFallbackTimer) {
      clearTimeout(trackerFallbackTimer);
      trackerFallbackTimer = null;
    }
    if (trackerProcess) {
      const process = trackerProcess;
      trackerProcess = null;
      try {
        process.kill();
      } catch {
        // процесс мог уже завершиться
      }
    }
  }

  // ---------------------------------------------------------------- ipc

  function isOwnWindow(win) {
    return ownWindows.has(win);
  }

  function getMusicWindow() {
    const windows = BrowserWindow.getAllWindows().filter((win) => !isOwnWindow(win) && !win.isDestroyed());
    const appWindow = windows.find((win) => {
      try {
        return win.webContents.getURL().startsWith("music-application://");
      } catch {
        return false;
      }
    });
    return appWindow || windows[0] || null;
  }

  function sendCommand(type, value) {
    const musicWindow = getMusicWindow();
    if (!musicWindow) return false;
    try {
      musicWindow.webContents.send(IPC.commandToRenderer, type, value);
      return true;
    } catch (error) {
      log("failed to send command to renderer:", error && error.message);
      return false;
    }
  }

  /** Отправляет действие в родной канал плеера Яндекс Музыки. */
  function sendNativePlayerAction(action) {
    const musicWindow = getMusicWindow();
    if (!musicWindow) return false;
    try {
      musicWindow.webContents.send(NATIVE_PLAYER_ACTION_CHANNEL, action);
      log("native player action:", action);
      return true;
    } catch (error) {
      log("failed to send native player action:", error && error.message);
      return false;
    }
  }

  /** Доступен ли родной канал (иначе используем DOM-клик как резерв). */
  function useNativePlayerBridge() {
    return rendererHasNativePlayerBridge || nativePlayerStateSeen;
  }

  function openMusicWindow() {
    const musicWindow = getMusicWindow();
    if (!musicWindow || musicWindow.isDestroyed()) return;
    try {
      if (!musicWindow.isVisible()) musicWindow.show();
      if (musicWindow.isMinimized()) musicWindow.restore();
      musicWindow.focus();
    } catch (error) {
      log("failed to open music window:", error && error.message);
    }
  }

  function handlePanelCommand(payload) {
    if (!payload || typeof payload.type !== "string") return;

    const { type, value } = payload;

    if (type === "setExpanded") {
      setPanelExpanded(value === true);
      return;
    }

    log("panel command:", type, value === undefined ? "" : String(value));

    if (type === "openApp") {
      openMusicWindow();
      return;
    }

    // Пред/пауза/след — через родной IPC-канал Яндекс Музыки: он работает даже
    // когда окно свёрнуто, узкое (<768px) или открыт VIBE_PLAYERBAR.
    if (type === "prev" || type === "next" || type === "togglePlay") {
      const wasPlaying = lastState.isPlaying;
      const action =
        type === "togglePlay"
          ? wasPlaying
            ? "PAUSE"
            : "PLAY"
          : NATIVE_ACTIONS[type];

      if (useNativePlayerBridge() && sendNativePlayerAction(action)) {
        // Мгновенная обратная связь: иконка переключается сразу, не дожидаясь
        // эха. Быстрые последовательные клики при этом чередуют действия верно.
        // Если эхо не придёт (действие оказалось no-op) или противоречит клику,
        // состояние исправит родное событие либо DOM-сверка в stateFromRenderer.
        if (type === "togglePlay") {
          lastState = { ...lastState, isPlaying: !wasPlaying };
          sendStateToPanel();
        }
        // Родной канал сам пришлёт обновлённое состояние (desktop:player:state),
        // поэтому DOM-клик НЕ дублируем — иначе действие сработало бы дважды.
        return;
      }

      log("native player bridge is unavailable, falling back to DOM click:", type);
      sendCommand(type, value);
      return;
    }

    if (type === "setVolume" || type === "toggleMute") {
      pendingVolumeFeedback = Date.now();
    }

    sendCommand(type, value);
  }

  function bindIpcHandlers() {
    if (ipcHandlersBound) return;
    ipcHandlersBound = true;

    ipcMain.on(IPC.commandFromPanel, (event, payload) => {
      if (!panelWindow || event.sender !== panelWindow.webContents) return;
      handlePanelCommand(payload);
    });

    // Состояние плеера, которое приложение само присылает в main (для своего трея).
    // Это самый надёжный источник isPlaying: он не зависит от DOM и видимости окна.
    ipcMain.on(NATIVE_PLAYER_STATE_CHANNEL, (event, payload) => {
      const musicWindow = getMusicWindow();
      if (!musicWindow || event.sender !== musicWindow.webContents) return;
      if (!payload || typeof payload !== "object") return;
      // Частичные обновления содержат только возможности плеера. Они не означают
      // паузу и не должны менять состояние кнопки Play/Pause.
      if (typeof payload.isPlaying !== "boolean") return;

      nativePlayerStateSeen = true;
      // Даже «unchanged»-событие подтверждает, что родной канал жив, —
      // сбрасываем окно молчания для DOM-сверки.
      lastNativeStateAt = Date.now();
      const isPlaying = payload.isPlaying;
      if (lastState.isPlaying === isPlaying) return;

      lastState = { ...lastState, isPlaying };
      log("native player state:", isPlaying ? "playing" : "paused");
      sendStateToPanel();
    });

    ipcMain.on(IPC.stateFromRenderer, (event, payload) => {
      if (!payload || typeof payload !== "object") return;
      if (panelWindow && event.sender === panelWindow.webContents) return;

      const volume = clamp(Math.round(Number(payload.volume)), 0, 100);
      if (!Number.isFinite(volume)) return;

      if (typeof payload.hasNativePlayerBridge === "boolean") {
        rendererHasNativePlayerBridge = payload.hasNativePlayerBridge;
      }

      const track =
        payload.track && typeof payload.track === "object" && typeof payload.track.title === "string"
          ? {
              title: payload.track.title,
              artist: typeof payload.track.artist === "string" ? payload.track.artist : "",
              coverUrl: typeof payload.track.coverUrl === "string" ? payload.track.coverUrl : null,
              accentColor: typeof payload.track.accentColor === "string" ? payload.track.accentColor : null,
            }
          : null;

      // Родной канал — быстрый источник isPlaying, но событие может быть
      // пропущено (перезагрузка окна, разрыв подписки), а действие панели —
      // не изменить состояние (no-op: эха не будет). Если родной канал молчит
      // дольше NATIVE_QUIET_MS, доверяем текущему DOM-состоянию renderer-а:
      // панель самовосстанавливается без вмешательства пользователя.
      const nativeQuiet = !nativePlayerStateSeen || Date.now() - lastNativeStateAt >= NATIVE_QUIET_MS;
      const domIsPlaying = typeof payload.isPlaying === "boolean" ? payload.isPlaying : null;

      lastState = {
        isPlaying: domIsPlaying !== null && nativeQuiet ? domIsPlaying : lastState.isPlaying,
        volume,
        muted: volume === 0 || payload.muted === true,
        track,
      };

      sendStateToPanel();

      if (pendingVolumeFeedback && Date.now() - pendingVolumeFeedback < 1500) {
        pendingVolumeFeedback = 0;
        showVolumePopup(lastState.volume, lastState.muted);
      }
    });
  }

  // ---------------------------------------------------------------- lifecycle

  function attachDisplayListeners() {
    if (displayListenersBound) return;
    displayListenersBound = true;

    const reposition = () => {
      if (!enabled) return;
      if (lastAnchor) setPanelBoundsFromAnchor(lastAnchor);
      else if (panelWindow && panelWindow.isVisible()) setPanelBoundsFallback();
    };
    screen.on("display-metrics-changed", reposition);
    screen.on("display-added", reposition);
    screen.on("display-removed", reposition);
  }

  function start() {
    if (started) return;
    started = true;
    enabled = true;
    panelExpanded = false;

    bindIpcHandlers();
    attachDisplayListeners();

    createPanelWindow();
    createPopupWindow();
    startTracker();

    // Запрашиваем у renderer актуальное состояние плеера.
    setTimeout(() => sendCommand("requestState"), 1000);

    log("started");
  }

  function stop() {
    started = false;
    panelExpanded = false;
    stopHoverWatch();

    if (popupTimer) {
      clearTimeout(popupTimer);
      popupTimer = null;
    }

    stopTracker();

    if (popupWindow && !popupWindow.isDestroyed()) {
      ownWindows.delete(popupWindow);
      popupWindow.destroy();
    }
    popupWindow = null;

    if (panelWindow && !panelWindow.isDestroyed()) {
      ownWindows.delete(panelWindow);
      panelWindow.destroy();
    }
    panelWindow = null;

    lastAnchor = null;
  }

  function init() {
    enabled = isEnabledInSettings();
    if (enabled) start();
    else log("disabled in settings");
  }

  function onSettingsChanged(key, value) {
    if (key === "taskbarControls/equalizerEnabled") {
      equalizerEnabled = value !== false;
      sendStateToPanel();
      return;
    }
    if (key !== "taskbarControls/enabled") return;
    const nextEnabled = value !== false;
    if (nextEnabled === enabled) return;
    enabled = nextEnabled;
    if (enabled) start();
    else stop();
  }

  function dispose() {
    enabled = false;
    stop();
  }

  return {
    init,
    dispose,
    onSettingsChanged,
    isOwnWindow,
    getMusicWindow,
    sendCommand,
    // для отладки
    getState: () => lastState,
    isStarted: () => started,
  };
}

module.exports = { createTaskbarControls };
