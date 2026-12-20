import { trySearchProperty, traverseFibersFrom } from "~/mod/features/utils/react-fiber-search.js";

/**
 * Mini-panel on the Windows 11 taskbar: renderer side.
 *
 * Renderer (этот файл) — единственный процесс, у которого есть доступ к DOM
 * приложения и к внутреннему состоянию плеера Яндекс Музыки. Поэтому именно
 * здесь выполняются команды (prev/next/play-pause/volume), а также отсюда в
 * main-процесс уходит актуальное состояние (isPlaying/volume/muted), чтобы
 * иконки на мини-панели всегда были синхронны с реальным плеером.
 */

const PLAYERBAR_SELECTOR = 'section[data-test-id="PLAYERBAR_DESKTOP"]';
const VIBE_PLAYERBAR_SELECTOR = 'section[data-test-id="VIBE_PLAYERBAR"]';
const PLAY_BUTTON_SELECTOR = 'button[data-test-id="PLAY_BUTTON"]';
const PAUSE_BUTTON_SELECTOR = 'button[data-test-id="PAUSE_BUTTON"]';
const PREV_BUTTON_SELECTOR = 'button[data-test-id="PREVIOUS_TRACK_BUTTON"]';
const NEXT_BUTTON_SELECTOR = 'button[data-test-id="NEXT_TRACK_BUTTON"]';
const VOLUME_BUTTON_SELECTOR = 'button[data-test-id="CHANGE_VOLUME_BUTTON"]';

// Корневые контейнеры приложения — нужны как якорь для поиска React Fiber,
// когда плеер-бар не отрисован (свёрнутое/узкое окно, другой экран).
const REACT_ROOT_SELECTORS = ["#__next", "#root", "#app"];

// Громкость Яндекс Музыки (не системная!) хранится приложением в localStorage
// под этим ключом в виде 0..1. Используется только как резервный источник.
const YM_VOLUME_STORAGE_KEY = "ymPlayerVolume";
const MOD_VOLUME_STORAGE_KEY = "yandexMusicMod.playerVolume";

const STATE_POLL_INTERVAL_MS = 400;
const PLAYER_API_RETRY_INTERVAL_MS = 5000;

type TaskbarPlayerApi = {
  setExponentVolume?: (volume: number, playbackId?: string) => Promise<unknown> | unknown;
  getState?: (playbackId?: string) => any;
  state?: any;
};

export type TaskbarTrackInfo = {
  title: string;
  artist: string;
  coverUrl: string | null;
  accentColor: string | null;
};

export type TaskbarPlayerState = {
  isPlaying: boolean;
  volume: number;
  muted: boolean;
  hasNativePlayerBridge: boolean;
  track: TaskbarTrackInfo | null;
};

let enabled = true;
let lastSentState: TaskbarPlayerState | null = null;
let cachedPlayerApi: TaskbarPlayerApi | null = null;
let lastPlayerApiLookup = 0;
let lastNonZeroVolume: number | null = null;

// Громкость, которую мы только что выставили сами. Внутреннее состояние плеера
// обновляется синхронно, но props компонента ползунка — только после ре-рендера
// React, поэтому на короткое время доверяем собственному значению.
let expectedVolume: { value: number; at: number } | null = null;

function isElementVisible(element: Element | null): boolean {
  if (!element) return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function findVisibleFrom(root: ParentNode, selector: string): HTMLElement | null {
  const elements = Array.from(root.querySelectorAll(selector)) as HTMLElement[];
  return elements.find((element) => isElementVisible(element)) ?? null;
}

function getPlayerBar(): HTMLElement | null {
  return document.querySelector(PLAYERBAR_SELECTOR);
}

/** Любой корневой контейнер приложения: от него можно дойти до React Fiber. */
function getReactAnchor(): HTMLElement | null {
  for (const selector of REACT_ROOT_SELECTORS) {
    const element = document.querySelector(selector);
    if (element instanceof HTMLElement) return element;
  }

  // Последний резерв: первый элемент с React Fiber в дереве.
  const elements = document.querySelectorAll("body *");
  const limit = Math.min(elements.length, 500);
  for (let index = 0; index < limit; index++) {
    const element = elements[index];
    if (!element) continue;
    const hasFiber = Object.keys(element).some((key) => key.startsWith("__reactFiber$"));
    if (hasFiber) return element as HTMLElement;
  }

  return document.body;
}

/** Плеер-бары, внутри которых приложение рисует кнопки управления. */
function getPlayerBarRoots(): HTMLElement[] {
  const roots: HTMLElement[] = [];
  for (const selector of [PLAYERBAR_SELECTOR, VIBE_PLAYERBAR_SELECTOR]) {
    const element = document.querySelector(selector);
    if (element instanceof HTMLElement) roots.push(element);
  }
  return roots;
}

function clickInPlayerBar(selector: string): boolean {
  for (const playerBar of getPlayerBarRoots()) {
    const element = findVisibleFrom(playerBar, selector);
    if (!element) continue;
    if (element.hasAttribute("disabled") || element.getAttribute("aria-disabled") === "true") continue;
    element.click();
    return true;
  }
  return false;
}

/** Текущее состояние воспроизведения по кнопкам плеера (play/pause). */
function readIsPlaying(): boolean | null {
  for (const playerBar of getPlayerBarRoots()) {
    if (findVisibleFrom(playerBar, PAUSE_BUTTON_SELECTOR)) return true;
    if (findVisibleFrom(playerBar, PLAY_BUTTON_SELECTOR)) return false;
  }
  return null;
}

/** Есть ли у приложения родной канал управления плеером (window.musicDesktop). */
function readHasNativePlayerBridge(): boolean {
  try {
    const bridge = (window as any).musicDesktop;
    return typeof bridge?.player?.onAction === "function";
  } catch {
    return false;
  }
}

function toPercent(value: number): number {
  return Math.min(100, Math.max(0, Math.round(value * 100)));
}

function fromPercent(value: number): number {
  return Math.min(1, Math.max(0, Math.round(Number(value) || 0) / 100));
}

function readVolumeFromStorage(): number | null {
  for (const key of [MOD_VOLUME_STORAGE_KEY, YM_VOLUME_STORAGE_KEY]) {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) continue;
      let value: any;
      try {
        value = JSON.parse(raw);
      } catch {
        value = raw;
      }
      if (value && typeof value === "object" && "value" in value) value = value.value;
      if (typeof value === "string") value = Number(value);
      if (typeof value === "number" && Number.isFinite(value)) {
        return toPercent(value > 1 ? value / 100 : value);
      }
    } catch {
      // игнорируем битые значения
    }
  }
  return null;
}

function rememberVolume(percent: number): void {
  if (percent <= 0) return;
  lastNonZeroVolume = percent;
  try {
    window.localStorage.setItem(MOD_VOLUME_STORAGE_KEY, String(percent));
  } catch {
    // localStorage может быть недоступен
  }
}

function readRememberedVolume(): number | null {
  if (lastNonZeroVolume !== null) return lastNonZeroVolume;
  try {
    const raw = window.localStorage.getItem(MOD_VOLUME_STORAGE_KEY);
    if (raw) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) return Math.min(100, Math.round(parsed));
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * Ищет внутренний API плеера (sonata) в React-дереве приложения.
 * Именно он умеет менять громкость так, что это отражается и в звуке,
 * и в ползунке/иконке самой Яндекс Музыки.
 */
function findPlayerApi(): TaskbarPlayerApi | null {
  // Якорь не обязан быть плеер-баром: подойдёт любой элемент React-дерева,
  // потому что обход идёт от корня приложения. Это важно для свёрнутого окна
  // и экранов без PLAYERBAR_DESKTOP (например, VIBE_PLAYERBAR).
  const anchors = [
    getPlayerBar(),
    document.querySelector(VIBE_PLAYERBAR_SELECTOR),
    document.querySelector(VOLUME_BUTTON_SELECTOR),
    getReactAnchor(),
  ].filter((anchor): anchor is HTMLElement => anchor instanceof HTMLElement);

  for (const anchor of anchors) {
    const candidates: TaskbarPlayerApi[] = [];

    traverseFibersFrom(anchor, (fiber: any) => {
      const props = fiber.memoizedProps;
      const values = [props?.value, props, fiber.stateNode, fiber.memoizedState];
      for (const value of values) {
        if (!value || typeof value !== "object") continue;
        if (typeof (value as TaskbarPlayerApi).setExponentVolume !== "function") continue;
        if (!candidates.includes(value as TaskbarPlayerApi)) candidates.push(value as TaskbarPlayerApi);
      }
      return null;
    });

    if (candidates.length === 0) continue;

    // Предпочитаем объект с getState: это контроллер воспроизведения (sonata),
    // он меняет и звук, и состояние UI. Низкоуровневый media player — запасной вариант.
    return candidates.find((candidate) => typeof candidate.getState === "function") ?? candidates[0]!;
  }

  return null;
}

function getPlayerApi(): TaskbarPlayerApi | null {
  if (cachedPlayerApi) return cachedPlayerApi;
  const now = Date.now();
  if (now - lastPlayerApiLookup < PLAYER_API_RETRY_INTERVAL_MS) return null;
  lastPlayerApiLookup = now;
  cachedPlayerApi = findPlayerApi();
  return cachedPlayerApi;
}

function getPlaybackId(): string | undefined {
  // Для основного воспроизведения (MAIN) приложение само передаёт undefined —
  // это корректный id. Проп id имеет смысл только для трейлера/спец-плеера.
  for (const playerBar of getPlayerBarRoots()) {
    const props = trySearchProperty(playerBar, "sonataPlaybackId") as any;
    if (typeof props?.sonataPlaybackId === "string") return props.sonataPlaybackId;
  }
  return undefined;
}

function readVolumeFromPlayerApi(api: TaskbarPlayerApi | null): number | null {
  if (!api) return null;
  try {
    const playbackId = getPlaybackId();
    const playbackState = typeof api.getState === "function" ? api.getState(playbackId) : api.state;
    const playerState = playbackState?.playerState ?? playbackState?.state?.playerState;
    const value = playerState?.exponentVolume?.value ?? playerState?.volume?.value;
    if (typeof value === "number" && Number.isFinite(value)) return toPercent(value);
  } catch {
    cachedPlayerApi = null;
  }
  return null;
}

/** Текущая громкость Яндекс Музыки в процентах (0..100) или null, если неизвестна. */
function readVolumePercent(): number | null {
  const fromStore = readVolumeFromPlayerApi(getPlayerApi());

  if (fromStore !== null) {
    if (expectedVolume && Date.now() - expectedVolume.at < 1200 && Math.abs(fromStore - expectedVolume.value) > 2) {
      return expectedVolume.value;
    }
    return fromStore;
  }

  if (expectedVolume && Date.now() - expectedVolume.at < 1500) return expectedVolume.value;

  // Резерв: значение, которое приложение передаёт в компонент ползунка громкости.
  const volumeButton = document.querySelector(VOLUME_BUTTON_SELECTOR);
  if (volumeButton) {
    const props = trySearchProperty(volumeButton, "sonataVolume") as any;
    if (props && typeof props.sonataVolume === "number") return toPercent(props.sonataVolume);
  }

  return readVolumeFromStorage();
}

async function setVolumePercent(percent: number): Promise<boolean> {
  const normalized = Math.min(100, Math.max(0, Math.round(Number(percent) || 0)));
  const api = getPlayerApi();
  if (!api || typeof api.setExponentVolume !== "function") {
    console.warn("[TaskbarControls] Не удалось найти API плеера, громкость не изменена");
    return false;
  }

  try {
    await api.setExponentVolume(fromPercent(normalized), getPlaybackId());
    expectedVolume = { value: normalized, at: Date.now() };
    if (normalized > 0) rememberVolume(normalized);
    return true;
  } catch (error) {
    console.error("[TaskbarControls] Ошибка изменения громкости:", error);
    cachedPlayerApi = null;
    return false;
  }
}

async function toggleMute(): Promise<boolean> {
  const current = readVolumePercent();
  if (current === null) return false;

  if (current > 0) {
    rememberVolume(current);
    return setVolumePercent(0);
  }

  return setVolumePercent(readRememberedVolume() ?? 100);
}

export function previousTrack(): boolean {
  return clickInPlayerBar(PREV_BUTTON_SELECTOR);
}

export function nextTrack(): boolean {
  return clickInPlayerBar(NEXT_BUTTON_SELECTOR);
}

export function togglePlay(): boolean {
  const playing = readIsPlaying();
  if (playing === true) return clickInPlayerBar(PAUSE_BUTTON_SELECTOR);
  if (playing === false) return clickInPlayerBar(PLAY_BUTTON_SELECTOR);
  return clickInPlayerBar(PAUSE_BUTTON_SELECTOR) || clickInPlayerBar(PLAY_BUTTON_SELECTOR);
}

function normalizeCoverUri(rawUri: unknown): string | null {
  if (typeof rawUri !== "string") return null;
  const trimmed = rawUri.trim();
  if (!trimmed) return null;
  const withSize = trimmed.includes("%%") ? trimmed.replaceAll("%%", "100x100") : trimmed;
  if (withSize.startsWith("http://") || withSize.startsWith("https://")) return withSize;
  return `https://${withSize.replace(/^\/+/, "")}`;
}

function extractTrackInfoFromMeta(meta: any): TaskbarTrackInfo | null {
  if (!meta || typeof meta !== "object") return null;
  const rawTitle = typeof meta.title === "string" ? meta.title.trim() : "";
  if (!rawTitle || rawTitle === "Промокод Upgrade") return null;

  const version = typeof meta.version === "string" ? meta.version.trim() : "";
  const title = version ? `${rawTitle} ${version}` : rawTitle;

  const artist = Array.isArray(meta.artists)
    ? meta.artists
        .map((a: any) => (typeof a?.name === "string" ? a.name.trim() : ""))
        .filter(Boolean)
        .join(", ")
    : typeof meta.artist === "string"
      ? meta.artist.trim()
      : "";

  const coverUrl =
    normalizeCoverUri(meta.coverUri) ??
    normalizeCoverUri(meta.ogImage) ??
    normalizeCoverUri(meta.albums?.[0]?.coverUri) ??
    null;

  const rawAccent =
    (typeof meta.averageColor === "string" && meta.averageColor.trim()) ||
    (typeof meta.albums?.[0]?.averageColor === "string" && meta.albums[0].averageColor.trim()) ||
    (typeof meta.derivedColors?.average === "string" && meta.derivedColors.average.trim()) ||
    (typeof meta.derivedColors?.average?.color === "string" && meta.derivedColors.average.color.trim()) ||
    null;

  return { title, artist, coverUrl, accentColor: rawAccent };
}

function readTrackInfo(): TaskbarTrackInfo | null {
  // 1. Основной источник: внутренний sonata store (работает даже при свёрнутом/узком окне)
  const api = getPlayerApi();
  if (api) {
    try {
      const playbackId = getPlaybackId();
      const playbackState = typeof api.getState === "function" ? api.getState(playbackId) : api.state;
      const currentEntity =
        playbackState?.queueState?.currentEntity?.value ?? playbackState?.state?.queueState?.currentEntity?.value;
      const meta =
        currentEntity?.entity?.data?.meta ??
        currentEntity?.entity?.meta ??
        currentEntity?.data?.meta ??
        currentEntity?.meta;
      const parsed = extractTrackInfoFromMeta(meta);
      if (parsed) return parsed;
    } catch {
      // переходим к резервным источникам
    }
  }

  // 2. Резерв: entityMeta из плеер-баров
  for (const playerBar of getPlayerBarRoots()) {
    const props = trySearchProperty(playerBar, "entityMeta") as any;
    const parsed = extractTrackInfoFromMeta(props?.entityMeta);
    if (parsed) return parsed;
  }

  // 3. Резерв: системный MediaSession браузера
  try {
    const msMeta = typeof navigator !== "undefined" ? navigator.mediaSession?.metadata : null;
    if (msMeta && typeof msMeta.title === "string" && msMeta.title.trim()) {
      const artwork = Array.isArray(msMeta.artwork) && msMeta.artwork.length > 0 ? msMeta.artwork[0]?.src : null;
      return {
        title: msMeta.title.trim(),
        artist: typeof msMeta.artist === "string" ? msMeta.artist.trim() : "",
        coverUrl: normalizeCoverUri(artwork),
        accentColor: null,
      };
    }
  } catch {
    // ignore
  }

  return null;
}

function readState(): TaskbarPlayerState {
  const volume = readVolumePercent();
  const isPlaying = readIsPlaying();
  const track = readTrackInfo() ?? lastSentState?.track ?? null;

  return {
    isPlaying: isPlaying ?? lastSentState?.isPlaying ?? false,
    volume: volume ?? lastSentState?.volume ?? 100,
    muted: (volume ?? lastSentState?.volume ?? 100) === 0,
    hasNativePlayerBridge: readHasNativePlayerBridge(),
    track,
  };
}

function sendState(force = false): void {
  if (!enabled) return;

  const state = readState();
  if (state.volume > 0) rememberVolume(state.volume);

  if (!force && lastSentState && JSON.stringify(lastSentState) === JSON.stringify(state)) return;

  lastSentState = state;
  try {
    window.yandexMusicMod.updateTaskbarState(state);
  } catch (error) {
    console.error("[TaskbarControls] Не удалось отправить состояние плеера:", error);
  }
}

async function handleCommand(command: string, value?: unknown): Promise<void> {
  if (!enabled) return;

  switch (command) {
    case "prev":
      previousTrack();
      break;
    case "togglePlay":
      togglePlay();
      break;
    case "next":
      nextTrack();
      break;
    case "setVolume":
      await setVolumePercent(Number(value));
      break;
    case "toggleMute":
      await toggleMute();
      break;
    case "requestState":
      sendState(true);
      return;
    default:
      console.warn("[TaskbarControls] Неизвестная команда:", command);
      return;
  }

  // Сразу отправляем новое состояние, чтобы иконки на панели задач и всплывающее
  // окно громкости обновились без задержки (не дожидаясь следующего poll-а).
  sendState(true);
  setTimeout(() => sendState(true), 150);
}

let pollTimer: ReturnType<typeof setInterval> | null = null;

function startPolling(): void {
  if (pollTimer) return;
  pollTimer = setInterval(() => sendState(false), STATE_POLL_INTERVAL_MS);
}

function stopPolling(): void {
  if (!pollTimer) return;
  clearInterval(pollTimer);
  pollTimer = null;
}

async function loadEnabledState(): Promise<void> {
  try {
    const value = await window.yandexMusicMod.getStorageValue("taskbarControls/enabled");
    applyEnabledState(value !== false);
  } catch {
    applyEnabledState(true);
  }
}

function applyEnabledState(nextEnabled: boolean): void {
  enabled = nextEnabled;
  if (enabled) {
    startPolling();
    sendState(true);
  } else {
    stopPolling();
    lastSentState = null;
  }
}

// Публичный API для отладки через devtools и для main-процесса (executeJavaScript).
(window as any).__taskbarControls = {
  prev: previousTrack,
  next: nextTrack,
  togglePlay,
  setVolume: setVolumePercent,
  toggleMute,
  getState: readState,
};

window.yandexMusicMod.onStorageChanged((key: string, value: any) => {
  if (key === "taskbarControls/enabled") applyEnabledState(value !== false);
});

window.yandexMusicMod.onTaskbarCommand((command: string, value: unknown) => {
  void handleCommand(command, value);
});

void loadEnabledState();
startPolling();
