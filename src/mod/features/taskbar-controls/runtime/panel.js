"use strict";

// Панель управления музыкой на панели задач Windows 11 (renderer мини-панели).
// Окно создаётся с nodeIntegration, поэтому ipcRenderer доступен напрямую.

const { ipcRenderer } = require("electron");

const IPC = {
  commandFromPanel: "yandexMusicMod.taskbarCommand",
  stateToPanel: "yandexMusicMod.taskbarState",
};

const playButton = document.getElementById("btn-play");
const prevButton = document.getElementById("btn-prev");
const nextButton = document.getElementById("btn-next");
const volumeButton = document.getElementById("btn-volume");

const VOLUME_CLASSES = ["vol-mute", "vol-1", "vol-2", "vol-3"];

const state = {
  isPlaying: false,
  volume: 100,
  muted: false,
};

function normalizeState(payload) {
  if (!payload || typeof payload !== "object") return null;
  const volume = Math.min(100, Math.max(0, Math.round(Number(payload.volume))));
  if (!Number.isFinite(volume)) return null;
  return {
    isPlaying: payload.isPlaying === true,
    volume,
    muted: volume === 0 || payload.muted === true,
  };
}

function getVolumeClass(volume, muted) {
  if (muted || volume <= 0) return "vol-mute";
  if (volume <= 33) return "vol-1";
  if (volume <= 66) return "vol-2";
  return "vol-3";
}

function render() {
  // title намеренно не выставляем: нативная серая подсказка Chromium
  // перекрывала бы соседние кнопки. Доступность — через aria-label.
  playButton.dataset.playing = state.isPlaying ? "true" : "false";
  playButton.setAttribute("aria-label", state.isPlaying ? "Пауза" : "Воспроизведение");

  volumeButton.classList.remove(...VOLUME_CLASSES);
  volumeButton.classList.add(getVolumeClass(state.volume, state.muted));
  volumeButton.setAttribute("aria-label", state.muted ? "Включить звук" : "Выключить звук");
}

function send(type, value) {
  ipcRenderer.send(IPC.commandFromPanel, { type, value });
}

/**
 * Срабатывание по нажатию ЛКМ (pointerdown), а не по click:
 * click не приходит, если окно перерисовалось/сдвинулось между down и up,
 * а пользователю нужна мгновенная реакция кнопки.
 */
function bindPress(element, handler) {
  element.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    handler(event);
  });
}

ipcRenderer.on(IPC.stateToPanel, (_event, payload) => {
  const next = normalizeState(payload);
  if (!next) return;
  state.isPlaying = next.isPlaying;
  state.volume = next.volume;
  state.muted = next.muted;
  render();
});

bindPress(prevButton, () => send("prev"));

bindPress(playButton, () => send("togglePlay"));

bindPress(nextButton, () => send("next"));

// ЛКМ по кнопке звука — Mute только самой Яндекс Музыки.
bindPress(volumeButton, () => send("toggleMute"));

// Колесо мыши — плавная регулировка громкости только Яндекс Музыки (шаг 5%).
volumeButton.addEventListener(
  "wheel",
  (event) => {
    event.preventDefault();
    const step = event.deltaY < 0 ? 5 : -5;
    const target = Math.min(100, Math.max(0, Math.round(state.volume) + step));
    if (target === state.volume) return;

    // Оптимистично обновляем иконку, чтобы не было задержки.
    state.volume = target;
    state.muted = target === 0;
    render();

    send("setVolume", target);
  },
  { passive: false },
);

window.addEventListener("contextmenu", (event) => event.preventDefault());
window.addEventListener("dragstart", (event) => event.preventDefault());

render();
