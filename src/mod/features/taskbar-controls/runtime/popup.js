"use strict";

// Всплывающее окно громкости в стиле Windows 11 (только отображение).

const { ipcRenderer } = require("electron");

const IPC = {
  volumeToPopup: "yandexMusicMod.taskbarVolume",
};

const FADE_OUT_DELAY_MS = 1150;

const popup = document.getElementById("volume-popup");
const text = document.getElementById("volume-text");

let fadeTimer = null;

function buildText(volume, muted) {
  if (muted || volume <= 0) return "Яндекс Музыка: без звука (0%)";
  return `Яндекс Музыка: ${volume}%`;
}

ipcRenderer.on(IPC.volumeToPopup, (_event, payload) => {
  if (!payload) return;

  const volume = Math.min(100, Math.max(0, Math.round(Number(payload.volume) || 0)));
  const muted = payload.muted === true || volume === 0;

  text.textContent = buildText(volume, muted);

  popup.classList.add("visible");

  if (fadeTimer) clearTimeout(fadeTimer);
  fadeTimer = setTimeout(() => {
    fadeTimer = null;
    popup.classList.remove("visible");
  }, FADE_OUT_DELAY_MS);
});

window.addEventListener("contextmenu", (event) => event.preventDefault());
window.addEventListener("dragstart", (event) => event.preventDefault());
