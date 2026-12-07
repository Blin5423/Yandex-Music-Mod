"use strict";

// Opt-in, local-only observation. Does not change playback, IPC payloads or settings.
const fs = require("node:fs");
const path = require("node:path");
const NATIVE_STATE = "desktop:player:state";
const NATIVE_ACTION = "desktop:player:action";
const MOD_STATE = "yandexMusicMod.taskbarState";
const MOD_COMMAND = "yandexMusicMod.taskbarCommand";
const DIAGNOSTIC_CHANNEL = "yandexMusicMod.taskbarDiagnosticObservation";
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_PENDING = 512;

function booleanOrNull(value) {
  return typeof value === "boolean" ? value : null;
}

function summarizeNative(payload) {
  return {
    isObject: !!payload && typeof payload === "object",
    hasIsPlaying: !!payload && Object.prototype.hasOwnProperty.call(payload, "isPlaying"),
    isPlaying: booleanOrNull(payload?.isPlaying),
    canMoveBackward: booleanOrNull(payload?.canMoveBackward),
    canMoveForward: booleanOrNull(payload?.canMoveForward),
  };
}

// No titles, artist names, URLs, tokens, account IDs or arbitrary payload strings.
function summarizeState(payload) {
  return {
    isPlaying: booleanOrNull(payload?.isPlaying),
    hasNativePlayerBridge: booleanOrNull(payload?.hasNativePlayerBridge),
  };
}

function install({ electron, logDir }) {
  const { app, BrowserWindow, ipcMain } = electron;
  const filePath = path.join(logDir || path.join(app.getPath("userData"), "logs"), "taskbar-diagnostics.jsonl");
  const session = `${Date.now()}-${process.pid}`;
  const started = Date.now();
  let sequence = 0;
  let stopped = false;
  let writing = false;
  let dropped = 0;
  let timer = null;
  let sampleBusy = false;
  let lastSample = "";
  let lastSampleAt = 0;
  let nativeIsPlaying = null;
  let nativeSequence = 0;
  const pending = [];
  const cleanups = [];
  const wrappedContents = new Set();

  async function drain() {
    if (writing || stopped) return;
    writing = true;
    try {
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
      while (pending.length && !stopped) {
        const text = pending.splice(0, 32).join("");
        let size = 0;
        try { size = (await fs.promises.stat(filePath)).size; } catch (error) { if (error.code !== "ENOENT") throw error; }
        if (size + Buffer.byteLength(text) > MAX_BYTES) {
          await fs.promises.rm(`${filePath}.2`, { force: true });
          try { await fs.promises.rename(`${filePath}.1`, `${filePath}.2`); } catch (error) { if (error.code !== "ENOENT") throw error; }
          try { await fs.promises.rename(filePath, `${filePath}.1`); } catch (error) { if (error.code !== "ENOENT") throw error; }
        }
        await fs.promises.appendFile(filePath, text, "utf8");
      }
    } catch {
      // Fail closed: a disk error must never crash the music client.
      stopped = true;
      pending.length = 0;
      console.warn("[TaskbarDiagnostics] Logging stopped after a file error");
    } finally {
      writing = false;
    }
  }

  function record(kind, data = {}) {
    if (stopped) return;
    if (pending.length >= MAX_PENDING) { dropped++; return; }
    pending.push(JSON.stringify({ at: new Date().toISOString(), elapsedMs: Date.now() - started, session, seq: ++sequence, kind, dropped, ...data }) + "\n");
    void drain();
  }

  function role(contents) {
    try {
      const url = contents.getURL();
      if (url.startsWith("music-application://")) return "music";
      if (/[/\\]taskbar[/\\]panel\.html(?:[?#]|$)/i.test(url)) return "panel";
    } catch {}
    return "other";
  }

  function mainState() {
    try { return summarizeState(global.__yandexMusicModTaskbarControls?.getState?.()); } catch { return { isPlaying: null }; }
  }

  function listen(emitter, name, handler) {
    emitter.on(name, handler);
    cleanups.push(() => emitter.removeListener(name, handler));
  }

  function observeContents(contents) {
    if (!contents || contents.isDestroyed() || wrappedContents.has(contents)) return;
    wrappedContents.add(contents);
    const original = contents.send;
    const hadOwn = Object.prototype.hasOwnProperty.call(contents, "send");
    function observedSend(channel, ...args) {
      try {
        const target = role(this);
        if (target === "music" && (channel === NATIVE_ACTION || channel === MOD_COMMAND)) {
          const action = ["PLAY", "PAUSE", "MOVE_BACKWARD", "MOVE_FORWARD", "togglePlay", "prev", "next", "requestState"].includes(args[0]) ? args[0] : "other";
          record("command.sent", { target, route: channel === NATIVE_ACTION ? "native" : "dom", action, main: mainState() });
        } else if (target === "panel" && channel === MOD_STATE) {
          record("panel.state.sent", { state: summarizeState(args[0]), nativeIsPlaying });
        }
      } catch {}
      // Preserve this, arguments, result and errors of the real send method.
      return original.call(this, channel, ...args);
    }
    contents.send = observedSend;
    cleanups.push(() => {
      if (!contents.isDestroyed() && contents.send === observedSend) {
        if (hadOwn) contents.send = original;
        else delete contents.send;
      }
    });
    listen(contents, "did-finish-load", () => {
      record("window.loaded", { role: role(contents) });
      if (role(contents) === "panel") void instrumentPanel(contents);
    });
    listen(contents, "render-process-gone", (_event, details) => record("window.renderer.gone", { role: role(contents), reason: ["clean-exit", "abnormal-exit", "killed", "crashed", "oom", "launch-failed", "integrity-failure"].includes(details?.reason) ? details.reason : "other" }));
  }

  listen(ipcMain, NATIVE_STATE, (event, payload) => {
    if (role(event.sender) !== "music") return;
    const update = summarizeNative(payload);
    if (typeof payload?.isPlaying === "boolean") nativeIsPlaying = payload.isPlaying;
    const nativeObservation = ++nativeSequence;
    record("native.state.received", { nativeObservation, update, nativeIsPlaying, mainAtListener: mainState() });
    setImmediate(() => record("native.state.afterDispatch", { nativeObservation, main: mainState() }));
  });
  listen(ipcMain, MOD_STATE, (event, payload) => {
    if (role(event.sender) !== "music") return;
    record("renderer.state.received", { state: summarizeState(payload), nativeIsPlaying, main: mainState() });
  });
  listen(ipcMain, MOD_COMMAND, (event, payload) => {
    if (role(event.sender) !== "panel") return;
    const command = ["togglePlay", "prev", "next", "setVolume", "toggleMute", "openApp", "setExpanded"].includes(payload?.type) ? payload.type : "other";
    record("panel.command.received", { command, main: mainState(), nativeIsPlaying });
  });

  listen(ipcMain, DIAGNOSTIC_CHANNEL, (event, payload) => {
    if (role(event.sender) !== "panel" || !payload || typeof payload !== "object") return;
    if (!["panel.rendered", "panel.pointerdown"].includes(payload.kind)) return;
    record(payload.kind, {
      windowId: event.sender.id,
      click: Number.isSafeInteger(payload.click) ? payload.click : null,
      dataPlaying: booleanOrNull(payload.dataPlaying),
      playIconShown: booleanOrNull(payload.playIconShown),
      pauseIconShown: booleanOrNull(payload.pauseIconShown),
    });
  });

  async function instrumentPanel(contents) {
    try {
      await contents.executeJavaScript(`(() => {
        if (window.__ymmTaskbarDiagnosticCleanup) return;
        const button = document.getElementById('btn-play');
        if (!button) return;
        const ipc = require('electron').ipcRenderer;
        let click = 0;
        const emit = kind => {
          const shown = sel => { const el = button.querySelector(sel); return !!el && getComputedStyle(el).display !== 'none'; };
          ipc.send('${DIAGNOSTIC_CHANNEL}', { kind, click, dataPlaying: button.dataset.playing === 'true', playIconShown: shown('.icon-play'), pauseIconShown: shown('.icon-pause') });
        };
        const pointer = event => { if (event.button === 0) { click++; emit('panel.pointerdown'); } };
        const observer = new MutationObserver(() => emit('panel.rendered'));
        observer.observe(button, { attributes: true, attributeFilter: ['data-playing'] });
        button.addEventListener('pointerdown', pointer, true);
        window.__ymmTaskbarDiagnosticCleanup = () => {
          observer.disconnect();
          button.removeEventListener('pointerdown', pointer, true);
          delete window.__ymmTaskbarDiagnosticCleanup;
        };
        emit('panel.rendered');
      })()`);
      record("panel.observer.attached");
    } catch { record("panel.observer.unavailable"); }
  }

  // Pure DOM observation; executes only on the app's music page / our panel.
  const musicProbe = `(() => {
    const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const bars = Array.from(document.querySelectorAll('section[data-test-id="PLAYERBAR_DESKTOP"],section[data-test-id="VIBE_PLAYERBAR"]'));
    let play = 0, pause = 0;
    for (const bar of bars) {
      play += Array.from(bar.querySelectorAll('button[data-test-id="PLAY_BUTTON"]')).filter(visible).length;
      pause += Array.from(bar.querySelectorAll('button[data-test-id="PAUSE_BUTTON"]')).filter(visible).length;
    }
    return { visibility: document.visibilityState, bars: bars.length, visiblePlay: play, visiblePause: pause,
      domIsPlaying: pause ? true : play ? false : null,
      mediaSessionState: ['playing','paused','none'].includes(navigator.mediaSession?.playbackState) ? navigator.mediaSession.playbackState : null };
  })()`;
  const panelProbe = `(() => {
    const button = document.getElementById('btn-play');
    if (!button) return { hasButton: false };
    const shown = sel => { const el = button.querySelector(sel); return !!el && getComputedStyle(el).display !== 'none'; };
    return { hasButton: true, dataPlaying: button.dataset.playing === 'true', playIconShown: shown('.icon-play'), pauseIconShown: shown('.icon-pause') };
  })()`;

  async function sample() {
    if (stopped || sampleBusy) return;
    sampleBusy = true;
    try {
      const windows = BrowserWindow.getAllWindows().filter(win => !win.isDestroyed());
      const observations = await Promise.all(windows.map(async win => {
        const target = role(win.webContents);
        if (target === "other") return null;
        try {
          return { role: target, minimized: win.isMinimized(), visible: win.isVisible(), ...(await win.webContents.executeJavaScript(target === "music" ? musicProbe : panelProbe)) };
        } catch { return { role: target, unavailable: true }; }
      }));
      const snapshot = { main: mainState(), nativeIsPlaying, windows: observations.filter(Boolean) };
      const key = JSON.stringify(snapshot);
      if (key !== lastSample || Date.now() - lastSampleAt >= 5000) {
        lastSample = key;
        lastSampleAt = Date.now();
        record("snapshot", snapshot);
      }
    } catch {
      record("snapshot.unavailable");
    } finally { sampleBusy = false; }
  }

  listen(app, "web-contents-created", (_event, contents) => observeContents(contents));
  for (const win of BrowserWindow.getAllWindows()) {
    observeContents(win.webContents);
    if (role(win.webContents) === "panel") void instrumentPanel(win.webContents);
  }
  record("session.started", { schema: 1, appVersion: app.getVersion(), intervalMs: 1000 });
  timer = setInterval(() => void sample(), 1000);
  timer.unref?.();
  const dispose = () => {
    if (timer) clearInterval(timer);
    timer = null;
    for (const contents of wrappedContents) {
      if (!contents.isDestroyed() && role(contents) === "panel") {
        void contents.executeJavaScript("window.__ymmTaskbarDiagnosticCleanup?.()").catch(() => {});
      }
    }
    for (const cleanup of cleanups.splice(0)) { try { cleanup(); } catch {} }
    // Don't cancel a pending async write during normal shutdown.
  };
  listen(app, "before-quit", dispose);
  void sample();
  return { dispose, filePath };
}

module.exports = { install, summarizeNative, summarizeState };
