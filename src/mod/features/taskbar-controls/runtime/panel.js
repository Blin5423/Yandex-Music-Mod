"use strict";

// Панель управления музыкой на панели задач Windows 11 (renderer мини-панели).
// Вариант 3: окно имеет постоянный размер (314×38) и никогда не двигается при наведении,
// а пустая левая область в сложенном виде обрезается нативной Win32-маской (SetWindowRgn) в трекере.

const { ipcRenderer } = require("electron");
const http = require("node:http");
const https = require("node:https");

const IPC = {
  commandFromPanel: "yandexMusicMod.taskbarCommand",
  stateToPanel: "yandexMusicMod.taskbarState",
  collapsePanel: "yandexMusicMod.taskbarCollapse",
};

const panelEl = document.getElementById("panel");
const equalizerBars = Array.from(document.querySelectorAll(".equalizer span"));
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

const DEFAULT_BOTTOM_HEX = "#ffcb42";
const DEFAULT_TOP_HEX = "#ffe79a";
const SAMPLE_SIZE = 28;
const MAX_PALETTE_CACHE = 128;
const FAILED_RETRY_MS = 30000;

const DEFAULT_BAR_COLORS = Array.from({ length: Math.max(1, equalizerBars.length) }, () => ({
  bottom: DEFAULT_BOTTOM_HEX,
  top: DEFAULT_TOP_HEX,
}));

const coverPaletteCache = new Map();
const pendingCoverExtractions = new Map();
const failedCoverTimestamps = new Map();
let sampleCanvas = null;
let sampleCtx = null;
let appliedPaletteSignature = "";

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function parseColorToRgb(raw) {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  const hexMatch = text.match(/^#([0-9a-f]{3,8})$/i);
  if (hexMatch) {
    const h = hexMatch[1];
    if (h.length === 3 || h.length === 4) {
      return [
        parseInt(h[0] + h[0], 16),
        parseInt(h[1] + h[1], 16),
        parseInt(h[2] + h[2], 16),
      ];
    }
    if (h.length === 6 || h.length === 8) {
      return [
        parseInt(h.slice(0, 2), 16),
        parseInt(h.slice(2, 4), 16),
        parseInt(h.slice(4, 6), 16),
      ];
    }
  }
  const rgbMatch = text.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i);
  if (rgbMatch) {
    return [
      clamp(Number(rgbMatch[1]), 0, 255),
      clamp(Number(rgbMatch[2]), 0, 255),
      clamp(Number(rgbMatch[3]), 0, 255),
    ];
  }
  return null;
}

function rgbToHsl(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return { h: h * 60, s, l };
}

function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360;
  s = clamp(s, 0, 100) / 100;
  l = clamp(l, 0, 100) / 100;
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

function hslToHex(h, s, l) {
  const [r, g, b] = hslToRgb(h, s, l);
  return (
    "#" +
    [r, g, b]
      .map((v) => clamp(v, 0, 255).toString(16).padStart(2, "0"))
      .join("")
  );
}

function circularHueDiff(h1, h2) {
  const d = ((((h2 - h1) % 360) + 540) % 360) - 180;
  return Math.abs(d);
}

function smartLerpStop(a, b, t) {
  const dh = ((((b.h - a.h) % 360) + 540) % 360) - 180;
  if (Math.abs(dh) <= 110) {
    return {
      h: (((a.h + dh * t) % 360) + 360) % 360,
      s: a.s + (b.s - a.s) * t,
      l: a.l + (b.l - a.l) * t,
    };
  }
  // Для противоположных (комплементарных) цветов обложки интерполируем через RGB с S-кривой,
  // чтобы не появлялся посторонний промежуточный оттенок (например, кислотно-зелёный между синим и жёлтым).
  const u = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  const rgbA = hslToRgb(a.h, a.s, a.l);
  const rgbB = hslToRgb(b.h, b.s, b.l);
  const mixed = [
    rgbA[0] + (rgbB[0] - rgbA[0]) * u,
    rgbA[1] + (rgbB[1] - rgbA[1]) * u,
    rgbA[2] + (rgbB[2] - rgbA[2]) * u,
  ];
  const hsl = rgbToHsl(mixed[0], mixed[1], mixed[2]);
  const targetL = a.l + (b.l - a.l) * u;
  return {
    h: hsl.h,
    s: Math.max(hsl.s * 100, 18),
    l: Math.max(targetL, hsl.l * 100),
  };
}

function buildBarsFromStops(stops) {
  const count = Math.max(1, equalizerBars.length);
  const denom = Math.max(1, count - 1);
  return Array.from({ length: count }, (_, index) => {
    const t = count > 1 ? index / denom : 0.5;
    let cur;
    if (stops.length === 2) {
      cur = smartLerpStop(stops[0], stops[1], t);
    } else if (t <= 0.5) {
      cur = smartLerpStop(stops[0], stops[1], t * 2);
    } else {
      cur = smartLerpStop(stops[1], stops[2], (t - 0.5) * 2);
    }
    const topS = cur.s < 20 ? cur.s : Math.min(100, cur.s + 3);
    const topL = Math.min(84, cur.l + 16);
    return {
      bottom: hslToHex(cur.h, cur.s, cur.l),
      top: hslToHex(cur.h, topS, topL),
    };
  });
}

function buildStopsFromSingleHsl(h, s, l) {
  if (s < 0.06) {
    return [
      { h: 215, s: 8, l: 62 },
      { h: 215, s: 10, l: 68 },
      { h: 215, s: 8, l: 63 },
    ];
  }
  if (s < 0.14) {
    const tintS = clamp(Math.round(s * 320), 24, 48);
    return [
      { h: (h - 6 + 360) % 360, s: tintS, l: 58 },
      { h, s: tintS + 4, l: 63 },
      { h: (h + 6) % 360, s: tintS, l: 59 },
    ];
  }
  const normS = clamp(Math.round(64 + s * 34), 72, 96);
  const normL = clamp(Math.round(52 + l * 8), 53, 60);
  return [
    { h: (h - 9 + 360) % 360, s: normS, l: Math.max(52, normL - 2) },
    { h, s: Math.min(98, normS + 3), l: Math.min(62, normL + 2) },
    { h: (h + 9) % 360, s: normS, l: Math.max(52, normL - 1) },
  ];
}

function buildBarsFromAccentColor(accentColor) {
  const rgb = parseColorToRgb(accentColor);
  if (!rgb) return null;
  const { h, s, l } = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  return buildBarsFromStops(buildStopsFromSingleHsl(h, s, l));
}

function extractPaletteBarsFromRgba(data, width, height) {
  const BINS = 18;
  const bins = Array.from({ length: BINS }, () => ({
    weight: 0,
    sinH: 0,
    cosH: 0,
    sumS: 0,
    sumL: 0,
    sumX: 0,
  }));

  let validCount = 0;
  let chromaticCount = 0;
  let chromaticWeightTotal = 0;
  let midToneCount = 0;
  let midToneSinH = 0;
  let midToneCosH = 0;
  let midToneSumS = 0;

  const xStart = width > 4 ? 1 : 0;
  const xEnd = width > 4 ? width - 1 : width;
  const yStart = height > 4 ? 1 : 0;
  const yEnd = height > 4 ? height - 1 : height;

  for (let y = yStart; y < yEnd; y++) {
    for (let x = xStart; x < xEnd; x++) {
      const idx = (y * width + x) * 4;
      if (data[idx + 3] < 128) continue;
      validCount++;

      const { h, s, l } = rgbToHsl(data[idx], data[idx + 1], data[idx + 2]);
      const normX = width > 1 ? x / (width - 1) : 0.5;

      if (l >= 0.12 && l <= 0.88) {
        midToneCount++;
        const rad = (h * Math.PI) / 180;
        midToneSinH += Math.sin(rad) * s;
        midToneCosH += Math.cos(rad) * s;
        midToneSumS += s;
      }

      if (s < 0.14 || l < 0.07 || l > 0.94) continue;
      const rgbChroma = s * (1 - Math.abs(2 * l - 1));
      if (rgbChroma < 0.06) continue;

      chromaticCount++;
      const weight = Math.pow(rgbChroma, 1.15) * (0.4 + 0.6 * s);
      chromaticWeightTotal += weight;

      const binIdx = Math.floor(h / (360 / BINS)) % BINS;
      const rad = (h * Math.PI) / 180;
      const bin = bins[binIdx];
      bin.weight += weight;
      bin.sinH += Math.sin(rad) * weight;
      bin.cosH += Math.cos(rad) * weight;
      bin.sumS += s * weight;
      bin.sumL += l * weight;
      bin.sumX += normX * weight;
    }
  }

  if (validCount === 0) return null;

  // Чёрно-белые и приглушённые монохромные обложки
  if (chromaticCount < validCount * 0.02 || chromaticWeightTotal < validCount * 0.004) {
    const avgS = midToneCount > 0 ? midToneSumS / midToneCount : 0;
    if (avgS >= 0.05) {
      const tintH = ((Math.atan2(midToneSinH, midToneCosH) * 180) / Math.PI + 360) % 360;
      return buildBarsFromStops(buildStopsFromSingleHsl(tintH, avgS, 0.5));
    }
    return buildBarsFromStops([
      { h: 215, s: 8, l: 62 },
      { h: 215, s: 10, l: 68 },
      { h: 215, s: 8, l: 63 },
    ]);
  }

  const clusters = bins.map((_, index) => {
    let w = 0;
    let sinH = 0;
    let cosH = 0;
    let sumS = 0;
    let sumL = 0;
    let sumX = 0;
    for (const delta of [-1, 0, 1]) {
      const neighbor = bins[(index + delta + BINS) % BINS];
      const factor = delta === 0 ? 1 : 0.65;
      w += neighbor.weight * factor;
      sinH += neighbor.sinH * factor;
      cosH += neighbor.cosH * factor;
      sumS += neighbor.sumS * factor;
      sumL += neighbor.sumL * factor;
      sumX += neighbor.sumX * factor;
    }
    if (w <= 0) return { weight: 0, h: 0, s: 0, l: 0, avgX: 0.5 };
    return {
      weight: w,
      h: ((Math.atan2(sinH, cosH) * 180) / Math.PI + 360) % 360,
      s: sumS / w,
      l: sumL / w,
      avgX: sumX / w,
    };
  });

  const sorted = clusters.filter((c) => c.weight > 0).sort((a, b) => b.weight - a.weight);
  const picked = [];
  for (const candidate of sorted) {
    if (picked.length === 0) {
      picked.push(candidate);
      continue;
    }
    const minRatio = picked.length === 1 ? 0.14 : 0.12;
    if (candidate.weight < picked[0].weight * minRatio) break;
    if (picked.some((existing) => circularHueDiff(existing.h, candidate.h) < 42)) continue;
    picked.push(candidate);
    if (picked.length === 3) break;
  }

  const normalized = picked.map((peak) => ({
    h: peak.h,
    s: clamp(Math.round(58 + peak.s * 40), 70, 96),
    l: clamp(Math.round(51 + peak.l * 10), 53, 60),
    avgX: peak.avgX,
  }));

  if (normalized.length === 1) {
    const p = normalized[0];
    return buildBarsFromStops([
      { h: (p.h - 9 + 360) % 360, s: p.s, l: Math.max(52, p.l - 2) },
      { h: p.h, s: Math.min(98, p.s + 3), l: Math.min(62, p.l + 2) },
      { h: (p.h + 9) % 360, s: p.s, l: Math.max(52, p.l - 1) },
    ]);
  }

  if (normalized.length === 2) {
    const ordered =
      Math.abs(normalized[0].avgX - normalized[1].avgX) >= 0.06
        ? [...normalized].sort((a, b) => a.avgX - b.avgX)
        : normalized;
    return buildBarsFromStops([ordered[0], ordered[1]]);
  }

  return buildBarsFromStops([...normalized].sort((a, b) => a.avgX - b.avgX));
}

function getSampleContext() {
  if (!sampleCanvas) {
    sampleCanvas = document.createElement("canvas");
    sampleCanvas.width = SAMPLE_SIZE;
    sampleCanvas.height = SAMPLE_SIZE;
    sampleCtx = sampleCanvas.getContext("2d", { willReadFrequently: true });
  }
  return sampleCtx;
}

function fetchImageBufferViaNode(urlString, redirectsLeft = 3) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlString);
    } catch (error) {
      reject(error);
      return;
    }

    const transport = parsed.protocol === "https:" ? https : parsed.protocol === "http:" ? http : null;
    if (!transport) {
      reject(new Error("Unsupported protocol"));
      return;
    }

    const req = transport.get(urlString, { timeout: 6000 }, (res) => {
      const status = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && redirectsLeft > 0) {
        res.resume();
        const nextUrl = new URL(res.headers.location, urlString).toString();
        resolve(fetchImageBufferViaNode(nextUrl, redirectsLeft - 1));
        return;
      }
      if (status < 200 || status >= 300) {
        res.resume();
        reject(new Error(`HTTP ${status}`));
        return;
      }

      const chunks = [];
      let total = 0;
      res.on("data", (chunk) => {
        total += chunk.length;
        if (total > 4 * 1024 * 1024) {
          req.destroy(new Error("Image too large"));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => resolve(Buffer.concat(chunks)));
      res.on("error", reject);
    });

    req.on("timeout", () => req.destroy(new Error("Timeout")));
    req.on("error", reject);
  });
}

async function readCoverPixels(url) {
  const ctx = getSampleContext();
  if (!ctx) return null;

  if (url.startsWith("data:") || url.startsWith("blob:") || url.startsWith("file:")) {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = url;
    });
    ctx.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    ctx.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    return ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
  }

  let blob = null;
  try {
    const response = await fetch(url);
    if (response.ok) {
      blob = await response.blob();
    }
  } catch {
    // Например, отсутствие CORS-заголовков на сервере обложек — берём байты напрямую через Node.
  }

  if (!blob) {
    const buffer = await fetchImageBufferViaNode(url);
    blob = new Blob([buffer]);
  }

  const bitmap = await createImageBitmap(blob);
  try {
    ctx.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    ctx.drawImage(bitmap, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    return ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
  } finally {
    bitmap.close();
  }
}

function storeCachedPalette(url, bars) {
  if (coverPaletteCache.has(url)) coverPaletteCache.delete(url);
  coverPaletteCache.set(url, bars);
  if (coverPaletteCache.size > MAX_PALETTE_CACHE) {
    const oldestKey = coverPaletteCache.keys().next().value;
    if (oldestKey !== undefined) coverPaletteCache.delete(oldestKey);
  }
}

function ensureCoverPalette(coverUrl) {
  if (!coverUrl || coverPaletteCache.has(coverUrl) || pendingCoverExtractions.has(coverUrl)) return;
  const failedAt = failedCoverTimestamps.get(coverUrl);
  if (failedAt && Date.now() - failedAt < FAILED_RETRY_MS) return;

  const task = readCoverPixels(coverUrl)
    .then((rgba) => {
      const bars = rgba ? extractPaletteBarsFromRgba(rgba, SAMPLE_SIZE, SAMPLE_SIZE) : null;
      if (!bars) {
        failedCoverTimestamps.set(coverUrl, Date.now());
        return;
      }
      failedCoverTimestamps.delete(coverUrl);
      storeCachedPalette(coverUrl, bars);
      if (state.track && state.track.coverUrl === coverUrl) {
        syncEqualizerColors(state.track);
      }
    })
    .catch(() => {
      failedCoverTimestamps.set(coverUrl, Date.now());
    })
    .finally(() => {
      pendingCoverExtractions.delete(coverUrl);
    });

  pendingCoverExtractions.set(coverUrl, task);
}

function applyEqualizerBarColors(bars, source) {
  const target = Array.isArray(bars) && bars.length === equalizerBars.length ? bars : DEFAULT_BAR_COLORS;
  const signature = `${source}:${target.map((c) => `${c.bottom}/${c.top}`).join(",")}`;
  if (signature === appliedPaletteSignature) return;
  appliedPaletteSignature = signature;
  panelEl.dataset.paletteSource = source;

  for (let i = 0; i < equalizerBars.length; i++) {
    const barEl = equalizerBars[i];
    const color = target[i] || DEFAULT_BAR_COLORS[0];
    barEl.style.setProperty("--eq-bar-bottom", color.bottom);
    barEl.style.setProperty("--eq-bar-top", color.top);
  }
}

function syncEqualizerColors(track) {
  if (!track) {
    applyEqualizerBarColors(DEFAULT_BAR_COLORS, "default");
    return;
  }

  if (track.coverUrl) {
    const cached = coverPaletteCache.get(track.coverUrl);
    if (cached) {
      applyEqualizerBarColors(cached, "cover");
      return;
    }
    ensureCoverPalette(track.coverUrl);
  }

  if (track.accentColor) {
    const accentBars = buildBarsFromAccentColor(track.accentColor);
    if (accentBars) {
      applyEqualizerBarColors(accentBars, "accent");
      return;
    }
  }

  applyEqualizerBarColors(DEFAULT_BAR_COLORS, "default");
}

function normalizeTrack(track) {
  if (!track || typeof track !== "object") return null;
  const title = typeof track.title === "string" ? track.title.trim() : "";
  if (!title) return null;
  const artist = typeof track.artist === "string" ? track.artist.trim() : "";
  const coverUrl = typeof track.coverUrl === "string" && track.coverUrl.trim() ? track.coverUrl.trim() : null;
  const accentColor =
    typeof track.accentColor === "string" && track.accentColor.trim() ? track.accentColor.trim() : null;
  return { title, artist, coverUrl, accentColor };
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
    syncEqualizerColors(state.track);
  } else {
    trackTitleEl.textContent = "Яндекс Музыка";
    trackArtistEl.textContent = "Не воспроизводится";
    applyCover(null);
    syncEqualizerColors(null);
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
