import { traverseFibersFrom, trySearchProperty } from "~/mod/features/utils/react-fiber-search.js";

const PLAYERBAR_SELECTOR = 'section[data-test-id="PLAYERBAR_DESKTOP"]';
const VIBE_PLAYERBAR_SELECTOR = 'section[data-test-id="VIBE_PLAYERBAR"]';
const PLAY_BUTTON_SELECTOR = 'button[data-test-id="PLAY_BUTTON"]';
const PAUSE_BUTTON_SELECTOR = 'button[data-test-id="PAUSE_BUTTON"]';
const PREV_BUTTON_SELECTOR = 'button[data-test-id="PREVIOUS_TRACK_BUTTON"]';
const NEXT_BUTTON_SELECTOR = 'button[data-test-id="NEXT_TRACK_BUTTON"]';
const LIKE_BUTTON_SELECTOR = 'button[data-test-id="LIKE_BUTTON"]';

const POLL_INTERVAL_MS = 350;

type SonataController = {
  setExponentVolume?: (volume: number, playbackId?: string) => Promise<unknown> | unknown;
  setProgress?: (seconds: number, playbackId?: string) => Promise<unknown> | unknown;
  getState?: (playbackId?: string) => any;
  state?: any;
};

type RootAppStore = {
  sonataState?: any;
  fullscreenPlayer?: any;
  library?: any;
  user?: any;
};

let pipEnabled = false;
let currentPipStyle = "glass";
let pollTimer: ReturnType<typeof setInterval> | null = null;

let cachedSonata: SonataController | null = null;
let cachedRootStore: RootAppStore | null = null;
let lastLookupAt = 0;
let lastLyricsRequestedTrackId: string | null = null;
let lastSentJson = "";

function getAnchorElements(): HTMLElement[] {
  const list: HTMLElement[] = [];
  for (const sel of [PLAYERBAR_SELECTOR, VIBE_PLAYERBAR_SELECTOR, "#__next", "#root", "#app"]) {
    const el = document.querySelector(sel);
    if (el instanceof HTMLElement) list.push(el);
  }
  if (document.body) list.push(document.body);
  return list;
}

function ensureAppStores(): { sonata: SonataController | null; rootStore: RootAppStore | null } {
  const now = Date.now();
  if ((cachedSonata && cachedRootStore) || now - lastLookupAt < 2500) {
    return { sonata: cachedSonata, rootStore: cachedRootStore };
  }
  lastLookupAt = now;

  for (const anchor of getAnchorElements()) {
    traverseFibersFrom(anchor, (fiber: any) => {
      const props = fiber?.memoizedProps;
      const candidates = [props?.value, props, fiber?.stateNode, fiber?.memoizedState];
      for (const item of candidates) {
        if (!item || typeof item !== "object") continue;

        if (!cachedSonata && typeof item.setExponentVolume === "function" && typeof item.getState === "function") {
          cachedSonata = item as SonataController;
        }

        if (!cachedRootStore && item.sonataState && item.fullscreenPlayer && item.library) {
          cachedRootStore = item as RootAppStore;
        }
      }
      if (cachedSonata && cachedRootStore) return true;
      return null;
    });

    if (cachedSonata && cachedRootStore) break;
  }

  return { sonata: cachedSonata, rootStore: cachedRootStore };
}

function isVisible(el: Element | null): boolean {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

function clickPlayerButton(selector: string): boolean {
  for (const barSel of [PLAYERBAR_SELECTOR, VIBE_PLAYERBAR_SELECTOR]) {
    const bar = document.querySelector(barSel);
    if (!bar) continue;
    const btns = Array.from(bar.querySelectorAll(selector)) as HTMLElement[];
    const visible = btns.find((b) => isVisible(b) && !b.hasAttribute("disabled"));
    if (visible) {
      visible.click();
      return true;
    }
  }
  return false;
}

function readIsPlaying(sonata: SonataController | null, rootStore: RootAppStore | null): boolean {
  for (const barSel of [PLAYERBAR_SELECTOR, VIBE_PLAYERBAR_SELECTOR]) {
    const bar = document.querySelector(barSel);
    if (!bar) continue;
    const pauseBtns = Array.from(bar.querySelectorAll(PAUSE_BUTTON_SELECTOR));
    if (pauseBtns.some(isVisible)) return true;
    const playBtns = Array.from(bar.querySelectorAll(PLAY_BUTTON_SELECTOR));
    if (playBtns.some(isVisible)) return false;
  }

  try {
    const st = rootStore?.sonataState?.status ?? sonata?.getState?.()?.playerState?.status?.value;
    if (typeof st === "string") {
      return st.toLowerCase().includes("play");
    }
  } catch {}
  return false;
}

function normalizeCoverUrl(rawUri: unknown, size = "400x400"): string | null {
  if (typeof rawUri !== "string" || !rawUri.trim()) return null;
  const replaced = rawUri.includes("%%") ? rawUri.replaceAll("%%", size) : rawUri.trim();
  if (replaced.startsWith("http://") || replaced.startsWith("https://")) return replaced;
  return `https://${replaced.replace(/^\/+/, "")}`;
}

function readPipSnapshot() {
  const { sonata, rootStore } = ensureAppStores();

  const isPlaying = readIsPlaying(sonata, rootStore);

  // Громкость
  let volume = 100;
  try {
    const volVal =
      sonata?.getState?.()?.playerState?.exponentVolume?.value ??
      sonata?.getState?.()?.playerState?.volume?.value;
    if (typeof volVal === "number" && Number.isFinite(volVal)) {
      volume = Math.min(100, Math.max(0, Math.round(volVal * 100)));
    }
  } catch {}

  // Метаданные трека
  let meta: any = rootStore?.sonataState?.entityMeta ?? null;
  if (!meta) {
    try {
      const cur = sonata?.getState?.()?.queueState?.currentEntity?.value;
      meta = cur?.entity?.data?.meta ?? cur?.entity?.meta ?? cur?.meta ?? null;
    } catch {}
  }
  if (!meta) {
    for (const barSel of [PLAYERBAR_SELECTOR, VIBE_PLAYERBAR_SELECTOR]) {
      const bar = document.querySelector(barSel);
      if (bar) {
        const found = trySearchProperty(bar, "entityMeta") as any;
        if (found?.entityMeta) {
          meta = found.entityMeta;
          break;
        }
      }
    }
  }

  // Позиция и длительность в секундах
  let position = 0;
  let duration = 0;
  try {
    const sPos = rootStore?.sonataState?.position;
    const sDur = rootStore?.sonataState?.duration;
    const pProg = sonata?.getState?.()?.playerState?.progress?.value;

    if (typeof sPos === "number" && Number.isFinite(sPos)) position = sPos;
    else if (typeof pProg?.position === "number") position = pProg.position;

    if (typeof sDur === "number" && Number.isFinite(sDur) && sDur > 0) duration = sDur;
    else if (typeof pProg?.duration === "number" && pProg.duration > 0) duration = pProg.duration;
    else if (typeof meta?.durationMs === "number") duration = meta.durationMs / 1000;
  } catch {}

  let track: {
    id: string;
    albumId?: string | number;
    title: string;
    artist: string;
    coverUrl: string | null;
    accentColor: string | null;
    isLiked: boolean;
  } | null = null;

  if (meta && typeof meta.title === "string" && meta.title.trim()) {
    const id = String(meta.id ?? meta.realId ?? "");
    const version = typeof meta.version === "string" && meta.version.trim() ? ` ${meta.version.trim()}` : "";
    const title = `${meta.title.trim()}${version}`;
    const artist = Array.isArray(meta.artists)
      ? meta.artists
          .map((a: any) => (typeof a?.name === "string" ? a.name.trim() : ""))
          .filter(Boolean)
          .join(", ")
      : "";

    const coverUrl =
      normalizeCoverUrl(meta.coverUri) ??
      normalizeCoverUrl(meta.ogImage) ??
      normalizeCoverUrl(meta.albums?.[0]?.coverUri) ??
      null;

    const accentColor =
      (typeof meta.averageColor === "string" && meta.averageColor) ||
      (typeof meta.albums?.[0]?.averageColor === "string" && meta.albums[0].averageColor) ||
      (typeof meta.derivedColors?.average === "string" && meta.derivedColors.average) ||
      null;

    let isLiked = Boolean(meta.isLiked);
    try {
      if (id && typeof rootStore?.library?.isTrackLiked === "function") {
        isLiked = Boolean(rootStore.library.isTrackLiked(meta.id ?? id));
      }
    } catch {}

    track = {
      id,
      albumId: meta.albumId ?? meta.albums?.[0]?.id,
      title,
      artist,
      coverUrl,
      accentColor,
      isLiked,
    };
  }

  // Синхронные строчки текста (только когда выбран 4-й стиль "lyrics")
  let lyrics: { prevLine: string; currentLine: string; available: boolean } | null = null;

  if (currentPipStyle === "lyrics" && track?.id && rootStore?.fullscreenPlayer?.syncLyrics) {
    const syncLyrics = rootStore.fullscreenPlayer.syncLyrics;
    const canSync = Boolean(meta?.hasSyncLyrics ?? meta?.isSyncLyricsAvailable ?? true);

    if (!canSync) {
      lyrics = { prevLine: "", currentLine: "", available: false };
    } else {
      const loadedTrackId = syncLyrics.currentTrackId != null ? String(syncLyrics.currentTrackId) : null;
      if (
        loadedTrackId !== track.id &&
        lastLyricsRequestedTrackId !== track.id &&
        syncLyrics.loadingState !== "PENDING" &&
        typeof syncLyrics.getData === "function"
      ) {
        lastLyricsRequestedTrackId = track.id;
        try {
          syncLyrics.getData(meta.id ?? track.id);
        } catch {}
      }

      const lines = Array.isArray(syncLyrics.lines) ? syncLyrics.lines : [];
      if (loadedTrackId === track.id && lines.length > 0) {
        let activeIdx: number | null = null;
        if (typeof syncLyrics.getActiveLineIndex === "function") {
          activeIdx = syncLyrics.getActiveLineIndex(position);
        }
        if (activeIdx === null || activeIdx === undefined || activeIdx < 0) {
          // Ищем последнюю прошедшую строку до текущей секунды
          for (let i = lines.length - 1; i >= 0; i--) {
            if (typeof lines[i]?.fromSec === "number" && position >= lines[i].fromSec) {
              activeIdx = i;
              break;
            }
          }
        }

        if (activeIdx !== null && activeIdx >= 0 && lines[activeIdx]) {
          lyrics = {
            prevLine: activeIdx > 0 ? String(lines[activeIdx - 1]?.text || "") : "",
            currentLine: String(lines[activeIdx]?.text || ""),
            available: true,
          };
        } else {
          lyrics = {
            prevLine: "",
            currentLine: "♪ Музыкальное вступление...",
            available: true,
          };
        }
      } else if (loadedTrackId === track.id && syncLyrics.loadingState === "REJECT") {
        lyrics = { prevLine: "", currentLine: "", available: false };
      }
    }
  }

  return {
    isPlaying,
    volume,
    position: Math.round(position * 10) / 10,
    duration: Math.round(duration * 10) / 10,
    track,
    lyrics,
  };
}

function emitState(force = false): void {
  if (!pipEnabled) return;
  const snapshot = readPipSnapshot();

  // Чтобы не спамить IPC одинаковыми кадрами, округляем секунду в ключе сравнения
  const compareKey = JSON.stringify({
    ...snapshot,
    position: Math.floor(snapshot.position),
  });
  if (!force && compareKey === lastSentJson) return;
  lastSentJson = compareKey;

  window.yandexMusicMod.updatePipState(snapshot);
}

async function handlePipCommand(command: string, value?: any): Promise<void> {
  const { sonata, rootStore } = ensureAppStores();

  switch (command) {
    case "prev":
      clickPlayerButton(PREV_BUTTON_SELECTOR);
      break;
    case "next":
      clickPlayerButton(NEXT_BUTTON_SELECTOR);
      break;
    case "togglePlay":
      if (!clickPlayerButton(PAUSE_BUTTON_SELECTOR)) {
        clickPlayerButton(PLAY_BUTTON_SELECTOR);
      }
      break;
    case "seek": {
      const targetSec = Number(value);
      if (Number.isFinite(targetSec) && targetSec >= 0) {
        try {
          if (typeof sonata?.setProgress === "function") {
            await sonata.setProgress(targetSec);
          }
        } catch (err) {
          console.warn("[PipPlayer] setProgress failed:", err);
        }
      }
      break;
    }
    case "setVolume": {
      const pct = Math.min(100, Math.max(0, Math.round(Number(value) || 0)));
      try {
        if (typeof sonata?.setExponentVolume === "function") {
          await sonata.setExponentVolume(pct / 100);
        }
      } catch {}
      break;
    }
    case "toggleLike": {
      let toggled = false;
      try {
        const meta = rootStore?.sonataState?.entityMeta;
        const uid = rootStore?.user?.account?.data?.uid;
        if (meta?.id && uid && typeof rootStore?.library?.toggleTrackLike === "function") {
          await rootStore.library.toggleTrackLike({
            entityId: meta.id,
            userId: uid,
            albumId: meta.albumId ?? meta.albums?.[0]?.id,
          });
          toggled = true;
        }
      } catch (err) {
        console.warn("[PipPlayer] store toggleTrackLike failed, trying DOM:", err);
      }
      if (!toggled) {
        clickPlayerButton(LIKE_BUTTON_SELECTOR);
      }
      break;
    }
    case "requestState":
      emitState(true);
      return;
    default:
      return;
  }

  emitState(true);
  setTimeout(() => emitState(true), 160);
}

function updatePolling(): void {
  if (pipEnabled) {
    if (!pollTimer) {
      pollTimer = setInterval(() => emitState(false), POLL_INTERVAL_MS);
    }
    emitState(true);
  } else if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
    lastSentJson = "";
  }
}

async function initPipBridge(): Promise<void> {
  try {
    const storedEnabled = await window.yandexMusicMod.getStorageValue("pipPlayer/enabled");
    pipEnabled = storedEnabled === true;

    const storedStyle = await window.yandexMusicMod.getStorageValue("pipPlayer/style");
    if (typeof storedStyle === "string" && storedStyle) {
      currentPipStyle = storedStyle;
    }
  } catch {}

  updatePolling();
}

window.yandexMusicMod.onStorageChanged((key: string, value: any) => {
  if (key === "pipPlayer/enabled") {
    pipEnabled = value === true;
    updatePolling();
  } else if (key === "pipPlayer/style" && typeof value === "string") {
    currentPipStyle = value;
    lastLyricsRequestedTrackId = null;
    emitState(true);
  }
});

window.yandexMusicMod.onPipCommand((command: string, value?: any) => {
  void handlePipCommand(command, value);
});

void initPipBridge();
