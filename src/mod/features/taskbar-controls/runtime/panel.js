"use strict";

// Панель управления музыкой на панели задач Windows 11 (renderer мини-панели).
// Вариант 3: компактная капсула с обложкой, плавно раздвигающаяся влево при наведении.

const { ipcRenderer } = require("electron");

const IPC = {
  commandFromPanel: "yandexMusicMod.taskbarCommand",
  stateToPanel: "yandexMusicMod.taskbarState",
  collapsePanel: "yandexMusicMod.taskbarCollapse",
};

const COLLAPSE_WINDOW_DELAY_MS = 220;

const panelEl = document.getElementById("panel");
const trackButton = document.getElementById("btn-track");
const coverBox = document.getElementById("cover-box");
const coverImg = document.getElementById("cover-img");
const trackTitleEl = document.getElementById("track-title");
const trackArtistEl = document.getElementById("track-artist");

const playButton = document.getElementById("btn-play");
const prevButton = document.getElementById("btn-prev");
const nextButton = document.getElementById("btn-next");
const volumeButton = document.getElementById("btn-volume");

const VOLUME_CLASSES = ["vol-mute", "vol-1", "vol-2", "vol-3"];

const state = {
  isPlaying: false,
  volume: 100,
  muted: false,
  track: null,
};

let currentCoverUrl = "";
let collapseTimer = null;
let expandRaf = null;
let isExpanded = false;

function normalizeTrack(track) {
  if (!track || typeof track !== "object") return null;
  const title = typeof track.title === "string" ? track.title.trim() : "";
  if (!title) return null;
  const artist = typeof track.artist === "string" ? track.artist.trim() : "";
  const coverUrl = typeof track.coverUrl === "string" && track.coverUrl.trim() ? track.coverUrl.trim() : null;
  return { title, artist, coverUrl };
}

function normalizeState(payload) {
  if (!payload || typeof payload !== "object") return null;
  const volume = Math.min(100, Math.max(0, Math.round(Number(payload.volume))));
  if (!Number.isFinite(volume)) return null;
  return {
    isPlaying: payload.isPlaying === true,
    volume,
    muted: volume === 0 || payload.muted === true,
    track: normalizeTrack(payload.track),
  };
}

function getVolumeClass(volume, muted) {
  if (muted || volume <= 0) return "vol-mute";
  if (volume <= 33) return "vol-1";
  if (volume <= 66) return "vol-2";
  return "vol-3";
}

function applyCover(coverUrl) {
  const nextUrl = coverUrl || "";
  if (nextUrl === currentCoverUrl) return;
  currentCoverUrl = nextUrl;

  if (!nextUrl) {
    coverBox.classList.remove("has-cover");
    coverImg.removeAttribute("src");
    return;
  }

  coverImg.src = nextUrl;
}

coverImg.addEventListener("load", () => {
  if (currentCoverUrl) {
    coverBox.classList.add("has-cover");
  }
});

coverImg.addEventListener("error", () => {
  coverBox.classList.remove("has-cover");
});

function render() {
  playButton.dataset.playing = state.isPlaying ? "true" : "false";
  playButton.setAttribute("aria-label", state.isPlaying ? "Пауза" : "Воспроизведение");

  volumeButton.classList.remove(...VOLUME_CLASSES);
  volumeButton.classList.add(getVolumeClass(state.volume, state.muted));
  volumeButton.setAttribute("aria-label", state.muted ? "Включить звук" : "Выключить звук");

  if (state.track) {
    trackTitleEl.textContent = state.track.title;
    trackArtistEl.textContent = state.track.artist || "Яндекс Музыка";
    applyCover(state.track.coverUrl);
  } else {
    trackTitleEl.textContent = "Яндекс Музыка";
    trackArtistEl.textContent = "Не воспроизводится";
    applyCover(null);
  }
}

function send(type, value) {
  ipcRenderer.send(IPC.commandFromPanel, { type, value });
}

function expandPanel() {
  if (collapseTimer) {
    clearTimeout(collapseTimer);
    collapseTimer = null;
  }
  if (isExpanded) return;
  isExpanded = true;

  // Сначала расширяем окно в main-процессе влево, затем плавно выдвигаем текст
  send("setExpanded", true);
  if (expandRaf) cancelAnimationFrame(expandRaf);
  expandRaf = requestAnimationFrame(() => {
    expandRaf = requestAnimationFrame(() => {
      expandRaf = null;
      if (isExpanded) panelEl.classList.add("expanded");
    });
  });
}

function collapsePanel() {
  if (!isExpanded) return;
  isExpanded = false;

  if (expandRaf) {
    cancelAnimationFrame(expandRaf);
    expandRaf = null;
  }

  // Сначала плавно складываем текст вправо, и только после анимации сужаем окно
  panelEl.classList.remove("expanded");

  if (collapseTimer) clearTimeout(collapseTimer);
  collapseTimer = setTimeout(() => {
    collapseTimer = null;
    if (!isExpanded) send("setExpanded", false);
  }, COLLAPSE_WINDOW_DELAY_MS);
}

panelEl.addEventListener("mouseenter", expandPanel);
panelEl.addEventListener("mouseleave", collapsePanel);

// Страховка от main-процесса, если курсор резко ушёл с окна без mouseleave
ipcRenderer.on(IPC.collapsePanel, () => {
  collapsePanel();
});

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
  state.track = next.track;
  render();
});

bindPress(trackButton, () => send("openApp"));
bindPress(prevButton, () => send("prev"));
bindPress(playButton, () => send("togglePlay"));
bindPress(nextButton, () => send("next"));
bindPress(volumeButton, () => send("toggleMute"));

volumeButton.addEventListener(
  "wheel",
  (event) => {
    event.preventDefault();
    const step = event.deltaY < 0 ? 5 : -5;
    const target = Math.min(100, Math.max(0, Math.round(state.volume) + step));
    if (target === state.volume) return;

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
