"use strict";

// Панель управления музыкой на панели задач Windows 11 (renderer мини-панели).
// Вариант 3: окно имеет постоянный размер (314×38) и никогда не двигается при наведении,
// а пустая левая область в сложенном виде обрезается нативной Win32-маской (SetWindowRgn) в трекере.

const { ipcRenderer } = require("electron");

const IPC = {
  commandFromPanel: "yandexMusicMod.taskbarCommand",
  stateToPanel: "yandexMusicMod.taskbarState",
  collapsePanel: "yandexMusicMod.taskbarCollapse",
};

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
  equalizerEnabled: true,
  isPlaying: false,
  volume: 100,
  muted: false,
  track: null,
};

let currentCoverUrl = "";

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
    equalizerEnabled: payload.equalizerEnabled !== false,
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
  panelEl.dataset.audible = state.equalizerEnabled && state.isPlaying && !state.muted && state.volume > 0 ? "true" : "false";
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

panelEl.addEventListener("mouseenter", () => {
  panelEl.classList.add("expanded");
});

panelEl.addEventListener("mouseleave", () => {
  panelEl.classList.remove("expanded");
});

// Страховка от нативного трекера, если курсор резко ушёл с окна без mouseleave
ipcRenderer.on(IPC.collapsePanel, () => {
  panelEl.classList.remove("expanded");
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
  state.equalizerEnabled = next.equalizerEnabled;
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
