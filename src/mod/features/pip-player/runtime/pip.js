"use strict";

const { ipcRenderer } = require("electron");

const ICONS = {
  prev: `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6 8.5 6V6z"/></svg>`,
  next: `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M16 6h2v12h-2zm-10 12 8.5-6L6 6z"/></svg>`,
  play: `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>`,
  pause: `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>`,
  heartFilled: `<svg width="15" height="15" viewBox="0 0 24 24" fill="#fed42b"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>`,
  heartOutline: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 21s-7-4.5-9.2-8.5C1.2 9.4 2.8 5.5 6.5 5.5c2.1 0 3.6 1.1 5.5 3.1 1.9-2 3.4-3.1 5.5-3.1 3.7 0 5.3 3.9 3.7 7-2.2 4-9.2 8.5-9.2 8.5z"/></svg>`,
  note: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`,
  openApp: `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M7 17L17 7"/><path d="M8 7h9v9"/></svg>`,
  close: `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3"><path d="M18 6L6 18"/><path d="M6 6l12 12"/></svg>`,
};

let currentStyle = "glass";
let currentOpacity = 94;
let currentWinWidth = 364;
let currentWinHeight = 122;
let currentBaseWidth = 364;
let currentBaseHeight = 122;
let builtStyle = null;
let isWindowDragging = false;

let state = {
  isPlaying: false,
  volume: 100,
  position: 0,
  duration: 0,
  receivedAt: Date.now(),
  track: null, // { id, title, artist, coverUrl, accentColor, isLiked }
  lyrics: null, // { prevLine, currentLine, available }
};

let extractedColorCache = new Map();
let fallbackAccent = "#a855f7";

function formatTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${rem < 10 ? "0" : ""}${rem}`;
}

function getLivePosition() {
  if (!state.duration || state.duration <= 0) return 0;
  if (!state.isPlaying) return Math.min(state.duration, Math.max(0, state.position || 0));
  const elapsed = (Date.now() - state.receivedAt) / 1000;
  return Math.min(state.duration, Math.max(0, (state.position || 0) + elapsed));
}

function sendCommand(cmd, value) {
  ipcRenderer.send("yandexMusicMod.pipCommand", cmd, value);
}

function extractColorFromCover(url) {
  if (!url || extractedColorCache.has(url)) return;
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = 12;
      canvas.height = 12;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, 12, 12);
      const data = ctx.getImageData(0, 0, 12, 12).data;
      let r = 0, g = 0, b = 0, count = 0;
      for (let i = 0; i < data.length; i += 4) {
        const br = data[i] + data[i + 1] + data[i + 2];
        if (br > 45 && br < 700) {
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
          count++;
        }
      }
      if (count > 0) {
        const hex =
          "#" +
          [Math.round(r / count), Math.round(g / count), Math.round(b / count)]
            .map((v) => Math.min(255, Math.max(0, v)).toString(16).padStart(2, "0"))
            .join("");
        extractedColorCache.set(url, hex);
        updateView();
      }
    } catch {}
  };
  img.src = url;
}

function getEffectiveAccent() {
  if (state.track?.accentColor) return state.track.accentColor;
  if (state.track?.coverUrl && extractedColorCache.has(state.track.coverUrl)) {
    return extractedColorCache.get(state.track.coverUrl);
  }
  if (state.track?.coverUrl) {
    extractColorFromCover(state.track.coverUrl);
  }
  return fallbackAccent;
}

function winToolsHtml() {
  return `
    <div class="win-tools">
      <button class="win-tool-btn" data-cmd="openApp" title="Развернуть Яндекс Музыку">${ICONS.openApp}</button>
      <button class="win-tool-btn" data-cmd="closePip" title="Скрыть мини-плеер">${ICONS.close}</button>
    </div>
  `;
}

function buildTemplate(style) {
  const root = document.getElementById("cardRoot");
  builtStyle = style;

  if (style === "glass") {
    root.innerHTML = `
      <div id="pipCard" class="pip-card style-glass">
        ${winToolsHtml()}
        <div class="glass-top">
          <div class="cover-box glass-cover" data-dbl-open="1">
            <img class="js-cover-img" style="display:none" alt="" />
            <div class="cover-fallback js-cover-fallback">${ICONS.note}</div>
          </div>
          <div class="glass-info">
            <div class="glass-header-row">
              <div style="min-width:0; flex:1;">
                <div class="glass-title truncate js-title">Нет активного трека</div>
                <div class="glass-artist truncate js-artist">Яндекс Музыка</div>
              </div>
              <button class="icon-btn js-like-btn">${ICONS.heartOutline}</button>
            </div>
            <div class="glass-controls-row">
              <div class="glass-btns">
                <button class="icon-btn" data-cmd="prev">${ICONS.prev}</button>
                <button class="play-btn js-play-btn" data-cmd="togglePlay">${ICONS.play}</button>
                <button class="icon-btn" data-cmd="next">${ICONS.next}</button>
              </div>
              <span class="time-label js-time">0:00 / 0:00</span>
            </div>
          </div>
        </div>
        <div class="seek-wrap js-seek">
          <div class="seek-track"><div class="seek-fill js-seek-fill"></div></div>
        </div>
      </div>
    `;
  } else if (style === "poster") {
    root.innerHTML = `
      <div id="pipCard" class="pip-card style-poster">
        ${winToolsHtml()}
        <div class="cover-box poster-bg" data-dbl-open="1">
          <img class="js-cover-img" style="display:none" alt="" />
          <div class="cover-fallback js-cover-fallback">${ICONS.note}</div>
        </div>
        <div class="poster-badge">
          <div class="eq-bars js-eq"><span class="eq-bar"></span><span class="eq-bar"></span><span class="eq-bar"></span></div>
        </div>
        <div class="poster-overlay">
          <div class="poster-meta-row">
            <div style="min-width:0; flex:1;">
              <div class="glass-title truncate js-title">Нет активного трека</div>
              <div class="glass-artist truncate js-artist">Яндекс Музыка</div>
            </div>
            <button class="icon-btn js-like-btn">${ICONS.heartOutline}</button>
          </div>
          <div class="poster-controls">
            <button class="icon-btn" data-cmd="prev">${ICONS.prev}</button>
            <button class="play-btn poster-play-btn js-play-btn" data-cmd="togglePlay">${ICONS.play}</button>
            <button class="icon-btn" data-cmd="next">${ICONS.next}</button>
          </div>
        </div>
        <div class="poster-bottom-bar js-seek">
          <div class="seek-fill js-seek-fill"></div>
        </div>
      </div>
    `;
  } else if (style === "island") {
    root.innerHTML = `
      <div id="pipCard" class="pip-card style-island">
        ${winToolsHtml()}
        <div class="island-compact">
          <div class="island-compact-left">
            <div class="cover-box island-mini-cover">
              <img class="js-cover-img" style="display:none" alt="" />
              <div class="cover-fallback js-cover-fallback">${ICONS.note}</div>
            </div>
            <div class="island-mini-title truncate js-title">Нет активного трека</div>
          </div>
          <div class="island-compact-right">
            <div class="eq-bars js-eq"><span class="eq-bar"></span><span class="eq-bar"></span><span class="eq-bar"></span></div>
          </div>
        </div>
        <div class="island-expanded">
          <div class="island-exp-top">
            <div class="cover-box island-exp-cover" data-dbl-open="1">
              <img class="js-cover-img-2" style="display:none" alt="" />
              <div class="cover-fallback js-cover-fallback-2">${ICONS.note}</div>
            </div>
            <div style="min-width:0; flex:1;">
              <div class="glass-title truncate js-title-2">Нет активного трека</div>
              <div class="glass-artist truncate js-artist">Яндекс Музыка</div>
            </div>
            <button class="icon-btn js-like-btn">${ICONS.heartOutline}</button>
          </div>
          <div class="island-exp-bottom">
            <div class="seek-wrap js-seek">
              <div class="seek-track"><div class="seek-fill js-seek-fill"></div></div>
            </div>
            <div class="island-exp-controls">
              <span class="time-label js-pos">0:00</span>
              <div class="glass-btns">
                <button class="icon-btn" data-cmd="prev">${ICONS.prev}</button>
                <button class="play-btn js-play-btn" data-cmd="togglePlay">${ICONS.play}</button>
                <button class="icon-btn" data-cmd="next">${ICONS.next}</button>
              </div>
              <span class="time-label js-dur">0:00</span>
            </div>
          </div>
        </div>
      </div>
    `;
  } else if (style === "lyrics" || style === "glow") {
    const withLyrics = style === "lyrics";
    root.innerHTML = `
      <div id="pipCard" class="pip-card style-glow-card">
        ${winToolsHtml()}
        <div class="glow-orb js-orb-1"></div>
        <div class="glow-orb-left js-orb-2"></div>

        <div class="glow-header">
          <div class="glow-track-left">
            <div class="cover-box glow-cover" data-dbl-open="1">
              <img class="js-cover-img" style="display:none" alt="" />
              <div class="cover-fallback js-cover-fallback">${ICONS.note}</div>
            </div>
            <div style="min-width:0; flex:1;">
              <div class="glass-title truncate js-title">Нет активного трека</div>
              <div class="glass-artist truncate js-artist">Яндекс Музыка</div>
            </div>
          </div>
          <div class="glow-controls-right">
            <button class="icon-btn js-like-btn">${ICONS.heartOutline}</button>
            <button class="icon-btn" data-cmd="prev">${ICONS.prev}</button>
            <button class="play-btn js-play-btn" data-cmd="togglePlay">${ICONS.play}</button>
            <button class="icon-btn" data-cmd="next">${ICONS.next}</button>
          </div>
        </div>

        ${
          withLyrics
            ? `
          <div class="lyrics-box">
            <div class="lyric-prev truncate js-lyric-prev"></div>
            <div class="lyric-current truncate js-lyric-cur">♪ Ожидание текста песни...</div>
          </div>
        `
            : ""
        }

        <div class="glow-footer">
          <span class="time-label js-pos">0:00</span>
          <div class="seek-wrap js-seek" style="flex:1;">
            <div class="seek-track"><div class="seek-fill js-seek-fill"></div></div>
          </div>
          <span class="time-label js-dur">0:00</span>
        </div>
      </div>
    `;
  }

  bindCardInteractions();
}

function bindCardInteractions() {
  const card = document.getElementById("pipCard");
  if (!card) return;

  // Команды на кнопках
  card.querySelectorAll("[data-cmd]").forEach((btn) => {
    btn.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      sendCommand(btn.dataset.cmd);
    });
  });

  // Лайк
  const likeBtn = card.querySelector(".js-like-btn");
  if (likeBtn) {
    likeBtn.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      if (state.track) {
        state.track.isLiked = !state.track.isLiked;
        updateView();
      }
      sendCommand("toggleLike");
    });
  }

  // Двойной клик по обложке разворачивает окно Яндекс Музыки
  card.querySelectorAll("[data-dbl-open]").forEach((el) => {
    el.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      sendCommand("openApp");
    });
  });

  // Перемотка кликом по полоске прогресса
  card.querySelectorAll(".js-seek").forEach((seekEl) => {
    seekEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      if (!state.duration || state.duration <= 0) return;
      const rect = seekEl.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const targetSec = Math.round(ratio * state.duration * 10) / 10;
      state.position = targetSec;
      state.receivedAt = Date.now();
      updateProgressOnly();
      sendCommand("seek", targetSec);
    });
  });

  // Для «Островка» (island): плавное раскрытие и прозрачность кликов вокруг капсулы.
  // Во время зажатия/перетаскивания блокируем авто-раскрытие, чтобы окно не расширялось под курсором!
  if (builtStyle === "island") {
    let collapseTimer = null;
    card.addEventListener("mouseenter", () => {
      if (isWindowDragging) return;
      if (collapseTimer) clearTimeout(collapseTimer);
      ipcRenderer.send("yandexMusicMod.pipMousePassthrough", false);
      card.classList.add("expanded");
    });
    card.addEventListener("mouseleave", () => {
      if (isWindowDragging) return;
      card.classList.remove("expanded");
      collapseTimer = setTimeout(() => {
        if (!isWindowDragging && !card.matches(":hover")) {
          ipcRenderer.send("yandexMusicMod.pipMousePassthrough", true);
        }
      }, 260);
    });
  }

  // Колёсико мыши меняет громкость музыки с шагом 5%
  card.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 5 : -5;
      const nextVol = Math.min(100, Math.max(0, Math.round((state.volume ?? 100) + delta)));
      state.volume = nextVol;
      sendCommand("setVolume", nextVol);
    },
    { passive: false },
  );

  // Перетаскивание окна vs клик по мини-плееру для возврата в основное окно Яндекс Музыки
  let downScreenX = 0;
  let downScreenY = 0;
  let didDragMove = false;

  card.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    if (e.target.closest("button") || e.target.closest(".js-seek")) return;
    isWindowDragging = true;
    didDragMove = false;
    downScreenX = e.screenX;
    downScreenY = e.screenY;
    try {
      card.setPointerCapture(e.pointerId);
    } catch {}
    ipcRenderer.send("yandexMusicMod.pipDragStart");
  });

  card.addEventListener("pointermove", (e) => {
    if (!isWindowDragging) return;
    if (!didDragMove && Math.hypot(e.screenX - downScreenX, e.screenY - downScreenY) >= 5) {
      didDragMove = true;
    }
    if (didDragMove) {
      ipcRenderer.send("yandexMusicMod.pipDragMove");
    }
  });

  const finishDrag = (e) => {
    if (!isWindowDragging) return;
    const wasClick = !didDragMove && e.type === "pointerup";
    isWindowDragging = false;
    didDragMove = false;
    try {
      card.releasePointerCapture(e.pointerId);
    } catch {}
    ipcRenderer.send("yandexMusicMod.pipDragEnd");

    // Обычный клик по мини-окошку (без перетаскивания и мимо кнопок плеера)
    // сразу возвращает основное окно Яндекс Музыки из трея!
    if (wasClick) {
      sendCommand("restoreMainApp");
    }
  };

  card.addEventListener("pointerup", finishDrag);
  card.addEventListener("pointercancel", finishDrag);
}

function setCoverPair(imgEl, fallbackEl, url) {
  if (!imgEl || !fallbackEl) return;
  if (url) {
    if (imgEl.dataset.curSrc !== url) {
      imgEl.dataset.curSrc = url;
      imgEl.src = url;
    }
    imgEl.style.display = "block";
    fallbackEl.style.display = "none";
  } else {
    imgEl.dataset.curSrc = "";
    imgEl.style.display = "none";
    fallbackEl.style.display = "flex";
  }
}

function updateProgressOnly() {
  const card = document.getElementById("pipCard");
  if (!card) return;

  const pos = getLivePosition();
  const dur = Math.max(0, Number(state.duration) || 0);
  const pct = dur > 0 ? Math.min(100, Math.max(0, (pos / dur) * 100)) : 0;

  const fill = card.querySelector(".js-seek-fill");
  if (fill) fill.style.width = `${pct.toFixed(1)}%`;

  const timeCombined = card.querySelector(".js-time");
  if (timeCombined) timeCombined.textContent = `${formatTime(pos)} / ${formatTime(dur)}`;

  const posEl = card.querySelector(".js-pos");
  if (posEl) posEl.textContent = formatTime(pos);

  const durEl = card.querySelector(".js-dur");
  if (durEl) durEl.textContent = formatTime(dur);
}

function applyCustomDimensions(card) {
  if (!card) return;
  const pad = 12;
  const availW = Math.max(140, currentWinWidth - pad);
  const availH = Math.max(56, currentWinHeight - pad);
  const baseW = Math.max(140, currentBaseWidth - pad);
  const baseH = Math.max(56, currentBaseHeight - pad);
  const scale = Math.min(2.2, Math.max(0.55, Math.min(availW / baseW, availH / baseH)));

  card.style.zoom = scale.toFixed(3);
  if (currentStyle !== "island") {
    card.style.width = `${Math.round(availW / scale)}px`;
    card.style.height = `${Math.round(availH / scale)}px`;
  } else {
    card.style.width = "";
    card.style.height = "";
  }
}

function updateView() {
  if (builtStyle !== currentStyle) {
    buildTemplate(currentStyle);
  }

  const card = document.getElementById("pipCard");
  if (!card) return;

  applyCustomDimensions(card);
  card.style.opacity = (currentOpacity / 100).toFixed(2);

  const title = state.track?.title || "Нет активного трека";
  const artist = state.track?.artist || "Яндекс Музыка";
  const coverUrl = state.track?.coverUrl || null;
  const isLiked = Boolean(state.track?.isLiked);

  const t1 = card.querySelector(".js-title");
  if (t1 && t1.textContent !== title) t1.textContent = title;

  const t2 = card.querySelector(".js-title-2");
  if (t2 && t2.textContent !== title) t2.textContent = title;

  const ar = card.querySelector(".js-artist");
  if (ar && ar.textContent !== artist) ar.textContent = artist;

  setCoverPair(card.querySelector(".js-cover-img"), card.querySelector(".js-cover-fallback"), coverUrl);
  setCoverPair(card.querySelector(".js-cover-img-2"), card.querySelector(".js-cover-fallback-2"), coverUrl);

  const playBtn = card.querySelector(".js-play-btn");
  if (playBtn) {
    const nextPlayHtml = state.isPlaying ? ICONS.pause : ICONS.play;
    if (playBtn.dataset.iconState !== String(state.isPlaying)) {
      playBtn.dataset.iconState = String(state.isPlaying);
      playBtn.innerHTML = nextPlayHtml;
    }
  }

  const likeBtn = card.querySelector(".js-like-btn");
  if (likeBtn) {
    if (likeBtn.dataset.likedState !== String(isLiked)) {
      likeBtn.dataset.likedState = String(isLiked);
      likeBtn.innerHTML = isLiked ? ICONS.heartFilled : ICONS.heartOutline;
    }
  }

  const eq = card.querySelector(".js-eq");
  if (eq) {
    eq.classList.toggle("eq-paused", !state.isPlaying);
  }

  if (currentStyle === "lyrics" || currentStyle === "glow") {
    const accent = getEffectiveAccent();
    const orb1 = card.querySelector(".js-orb-1");
    const orb2 = card.querySelector(".js-orb-2");
    if (orb1) orb1.style.backgroundColor = accent;
    if (orb2) orb2.style.backgroundColor = accent;
  }

  if (currentStyle === "lyrics") {
    const prevEl = card.querySelector(".js-lyric-prev");
    const curEl = card.querySelector(".js-lyric-cur");
    if (curEl) {
      if (!state.track) {
        if (prevEl) prevEl.textContent = "";
        curEl.textContent = "♪ Включите любой трек";
      } else if (state.lyrics?.available && state.lyrics?.currentLine) {
        if (prevEl) prevEl.textContent = state.lyrics.prevLine || "";
        curEl.textContent = state.lyrics.currentLine;
      } else if (state.lyrics?.available === false) {
        if (prevEl) prevEl.textContent = artist;
        curEl.textContent = `♪ ${title}`;
      } else {
        if (prevEl) prevEl.textContent = "";
        curEl.textContent = "♪ Музыкальная пауза...";
      }
    }
  }

  updateProgressOnly();
}

ipcRenderer.on("yandexMusicMod.pipConfig", (_ev, cfg) => {
  if (cfg?.style && cfg.style !== currentStyle) {
    currentStyle = cfg.style;
  }
  if (typeof cfg?.opacity === "number") {
    currentOpacity = cfg.opacity;
  }
  if (typeof cfg?.width === "number") currentWinWidth = cfg.width;
  if (typeof cfg?.height === "number") currentWinHeight = cfg.height;
  if (typeof cfg?.baseWidth === "number") currentBaseWidth = cfg.baseWidth;
  if (typeof cfg?.baseHeight === "number") currentBaseHeight = cfg.baseHeight;
  updateView();
});

ipcRenderer.on("yandexMusicMod.pipState", (_ev, incoming) => {
  if (!incoming) return;
  state = {
    ...state,
    ...incoming,
    receivedAt: Date.now(),
  };
  updateView();
});

setInterval(() => {
  if (state.isPlaying) {
    updateProgressOnly();
  }
}, 250);

updateView();
