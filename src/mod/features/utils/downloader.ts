import { Result, ok, err } from "neverthrow";
import { traverseFibersFrom } from "./react-fiber-search.js";

const SECRET_KEY = "kzqU4XhfCaY6B6JTHODeq5";

export enum QualityEnum {
  LOSSLESS = "lossless",
  NQ = "nq",
  LQ = "lq",
}

function readStorageItemUnwrapped(key: string): string | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && "value" in parsed) {
        return parsed.value != null ? String(parsed.value) : null;
      }
      if (typeof parsed === "string" || typeof parsed === "number") {
        return String(parsed);
      }
    } catch {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

/**
 * Динамически читает OAuth-токен (в момент вызова, а не при загрузке скрипта в <head>!).
 * Также пробует найти токен во внутреннем сторе авторизации приложения, если в localStorage его нет.
 */
function resolveOAuthHeader(): string | undefined {
  const fromLs = readStorageItemUnwrapped("oauth");
  if (fromLs && fromLs.trim()) {
    const clean = fromLs.trim();
    return clean.startsWith("OAuth ") ? clean : `OAuth ${clean}`;
  }

  try {
    const anchor =
      (document.querySelector("#__next") as HTMLElement | null) ??
      (document.querySelector("#root") as HTMLElement | null) ??
      document.body;
    if (anchor) {
      let foundToken: string | null = null;
      traverseFibersFrom(
        anchor,
        (fiber: any) => {
          const candidates = [fiber.memoizedProps?.value, fiber.memoizedProps, fiber.stateNode];
          for (const c of candidates) {
            if (!c || typeof c !== "object") continue;
            const tok = c.oAuthToken ?? c.authorization?.token ?? c.params?.common?.oauth;
            if (typeof tok === "string" && tok.trim().length > 10) {
              foundToken = tok.trim();
              return true;
            }
          }
          return null;
        },
        15000,
      );
      if (foundToken) {
        return (foundToken as string).startsWith("OAuth ") ? foundToken : `OAuth ${foundToken}`;
      }
    }
  } catch {
    // ignore fiber lookup errors
  }

  return undefined;
}

/**
 * Версия клиента по умолчанию — используется ТОЛЬКО если версию установленного
 * приложения получить не удалось (например, недоступен IPC мода). Поддерживается
 * в актуальном состоянии при миграциях на новые версии клиента.
 */
const FALLBACK_CLIENT_VERSION = "5.130.1";

let cachedClientVersion: string | null = null;

/**
 * Определяет версию работающего клиента для заголовка X-Yandex-Music-Client.
 * Официальный бандл НЕ определяет window.VERSION (проверено по бандлам 5.129.x и 5.130.x),
 * поэтому версия берётся из установленного приложения через IPC мода:
 * getModVersionInfo → appVersion (mod-build-info.json, записывается патчером при сборке,
 * либо electron.app.getVersion()). Это держит заголовок согласованным с фактической
 * версией клиента после миграций без правок кода. Успешный результат кэшируется,
 * чтобы не дёргать IPC на каждый запрос.
 */
async function resolveClientVersion(): Promise<string> {
  if (cachedClientVersion) return cachedClientVersion;
  if (typeof window !== "undefined" && window.VERSION) return window.VERSION;
  try {
    const info = await window.yandexMusicMod?.getModVersionInfo?.();
    if (info?.appVersion) {
      cachedClientVersion = info.appVersion;
      return info.appVersion;
    }
  } catch {
    // IPC недоступен — используем резервный литерал
  }
  return FALLBACK_CLIENT_VERSION;
}

async function buildDynamicHeaders(skipAuth = false): Promise<Record<string, string>> {
  const version = await resolveClientVersion();
  const headers: Record<string, string> = {
    "X-Yandex-Music-Client": `YandexMusicDesktopAppWindows/${version}`,
    "X-Yandex-Music-Frontend": "new",
    "X-Yandex-Music-Without-Invocation-Info": "1",
  };

  const ymUid = readStorageItemUnwrapped("ymUid");
  if (ymUid && /^\d+$/.test(ymUid.trim())) {
    headers["X-Yandex-Music-Multi-Auth-User-Id"] = ymUid.trim();
  }

  if (!skipAuth) {
    const auth = resolveOAuthHeader();
    if (auth) {
      headers["Authorization"] = auth;
    }
  }

  return headers;
}

/**
 * Универсальный запрос к API Яндекс Музыки (версия клиента определяется динамически,
 * см. resolveClientVersion):
 * - Если есть OAuth-токен — идёт на api.music.yandex.net (и при ошибке пробует api.music.yandex.ru с куками).
 * - Если вход выполнен через сессионные куки Паспорта (Session_id без localStorage.oauth) —
 *   идёт с credentials: "include" на api.music.yandex.ru, куда браузер автоматически прикрепляет куки .yandex.ru.
 */
async function yandexApiRequest(
  method: "GET" | "POST",
  endpointPath: string,
  options: { skipAuth?: boolean; body?: any } = {},
): Promise<{ status: number; statusText: string; data: any }> {
  const headers = await buildDynamicHeaders(options.skipAuth === true);
  const hasOAuth = Boolean(headers["Authorization"]);

  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  // Порядок хостов: с куками без OAuth первым обязан идти .ru (куки .yandex.ru не уходят на .net)
  const baseUrls = hasOAuth
    ? ["https://api.music.yandex.net", "https://api.music.yandex.ru"]
    : ["https://api.music.yandex.ru", "https://api.music.yandex.net"];

  let lastResult: { status: number; statusText: string; data: any } = {
    status: 0,
    statusText: "Network error",
    data: null,
  };

  for (const baseUrl of baseUrls) {
    try {
      const useCredentials = baseUrl.endsWith(".ru") && !hasOAuth ? "include" : hasOAuth ? "omit" : "include";
      const reqHeaders = { ...headers };
      if (useCredentials === "include") {
        // При авторизации по Session_id не шлём пустой/битый Authorization
        delete reqHeaders["Authorization"];
      }

      const response = await window.fetch(`${baseUrl}${endpointPath}`, {
        method,
        headers: reqHeaders,
        credentials: useCredentials,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });

      let rawData: any = null;
      const text = await response.text();
      if (text) {
        try {
          rawData = JSON.parse(text);
        } catch {
          rawData = text;
        }
      }

      // На случай, если ответ обёрнут в { invocationInfo, result }
      const unwrapped =
        rawData && typeof rawData === "object" && "result" in rawData && "invocationInfo" in rawData
          ? rawData.result
          : rawData;

      lastResult = {
        status: response.status,
        statusText: response.statusText,
        data: unwrapped,
      };

      if (response.status >= 200 && response.status < 300) {
        return lastResult;
      }

      // Если не 401/403 (например, 404), нет смысла повторять на втором домене
      if (response.status !== 401 && response.status !== 403 && response.status !== 0) {
        return lastResult;
      }
    } catch (error: any) {
      lastResult = {
        status: 0,
        statusText: error?.message || String(error),
        data: null,
      };
    }
  }

  return lastResult;
}

/**
 * Пытается найти собственный экземпляр getFileInfoResource внутри приложения Яндекс Музыки (React Fiber).
 * В нём уже настроены все нативные заголовки, тикеты и куки текущей сессии.
 */
function findNativeGetFileInfoResource(): { getFileInfo: (params: any) => Promise<any> } | null {
  try {
    const anchor =
      (document.querySelector("#__next") as HTMLElement | null) ??
      (document.querySelector("#root") as HTMLElement | null) ??
      document.body;
    if (!anchor) return null;

    let resource: any = null;
    traverseFibersFrom(
      anchor,
      (fiber: any) => {
        const candidates = [fiber.memoizedProps?.value, fiber.memoizedProps, fiber.stateNode, fiber.memoizedState];
        for (const c of candidates) {
          if (!c || typeof c !== "object") continue;
          if (typeof c.getFileInfo === "function" && typeof c.getFileInfoBatch === "function") {
            resource = c;
            return true;
          }
          if (c.getFileInfoResource && typeof c.getFileInfoResource.getFileInfo === "function") {
            resource = c.getFileInfoResource;
            return true;
          }
        }
        return null;
      },
      25000,
    );
    return resource;
  } catch {
    return null;
  }
}

// HMAC sign function
export async function getSign(params: { secretKey: string; data: string }): Promise<Result<string, string>> {
  try {
    const { secretKey, data } = params;
    const encoder = new TextEncoder();
    const keyData = encoder.encode(secretKey);

    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      keyData,
      {
        name: "HMAC",
        hash: {
          name: "SHA-256",
        },
      },
      true,
      ["sign", "verify"],
    );

    const messageData = encoder.encode(data);
    const signature = await crypto.subtle.sign("HMAC", cryptoKey, messageData);
    const base64Signature = btoa(String.fromCharCode(...new Uint8Array(signature))).slice(0, -1);

    return ok(base64Signature);
  } catch (error) {
    return err(`Failed to generate HMAC signature: ${error}`);
  }
}

function normalizeDownloadInfo(info: any): any {
  if (!info || typeof info !== "object") return null;
  const normalized = { ...info };
  if (!normalized.url && Array.isArray(normalized.urls) && normalized.urls.length > 0) {
    normalized.url = normalized.urls[0];
  }
  return normalized;
}

// Получить прямую ссылку на трек
export async function getTrackUrl(trackId: string | number, quality: QualityEnum): Promise<Result<any, string>> {
  try {
    const trackIdStr = String(trackId);
    const ts = Math.floor(Date.now() / 1000);
    const audioCodecs =
      quality === QualityEnum.LOSSLESS
        ? ["flac-mp4", "flac", "aac-mp4", "aac", "he-aac-mp4", "he-aac", "mp3"]
        : ["mp3", "aac-mp4", "aac", "he-aac-mp4", "he-aac"];
    const transports = "encraw";

    const signResult = await getSign({
      data: `${ts}${trackIdStr}${quality}${audioCodecs.join("")}${transports}`,
      secretKey: SECRET_KEY,
    });

    if (signResult.isErr()) {
      return err(signResult.error);
    }

    // 1. Сначала пробуем родной ресурс самого клиента Яндекс Музыки, если он уже инициализирован в памяти
    const nativeResource = findNativeGetFileInfoResource();
    if (nativeResource) {
      try {
        const nativeResp = await nativeResource.getFileInfo({
          tsInSeconds: ts,
          trackId: trackIdStr,
          quality,
          codecs: audioCodecs,
          transports: [transports],
          sign: signResult.value,
        });
        const dl = normalizeDownloadInfo(nativeResp?.downloadInfo ?? nativeResp);
        if (dl && dl.url && !("error" in dl)) {
          return ok(dl);
        }
      } catch (nativeErr) {
        console.warn("[Downloader] Native getFileInfoResource fallback to fetch:", nativeErr);
      }
    }

    // 2. Прямой запрос с поддержкой Session_id кук (api.music.yandex.ru) и OAuth (api.music.yandex.net)
    for (let i = 0; i < 4; i++) {
      const response = await yandexApiRequest(
        "GET",
        `/get-file-info?ts=${ts}&trackId=${encodeURIComponent(trackIdStr)}&quality=${encodeURIComponent(quality)}&codecs=${encodeURIComponent(audioCodecs.join(","))}&transports=${transports}&sign=${encodeURIComponent(signResult.value)}`,
      );

      if (response.status !== 200) {
        return err(`HTTP ${response.status}: ${response.statusText || "ошибка доступа"}`);
      }

      const dl = normalizeDownloadInfo(response.data?.downloadInfo ?? response.data);
      if (!dl || "error" in dl || !dl.url) {
        return err(`Сервер не вернул ссылку на аудиофайл`);
      }

      if (dl.trackId != null && String(dl.trackId) !== trackIdStr) {
        console.warn("[Downloader] Track id mismatch:", dl.trackId, trackIdStr);
        await new Promise((resolve) => setTimeout(resolve, 150));
        continue;
      }

      return ok(dl);
    }

    return err(`Не удалось получить ссылку: превышено число попыток`);
  } catch (error) {
    return err(`Ошибка получения ссылки: ${error}`);
  }
}

// Получить треки из альбома
export async function getAlbumTracks(id: string): Promise<Result<string[], string>> {
  try {
    const response = await yandexApiRequest(
      "GET",
      `/albums/${id}/with-tracks?resumeStream=false&richTracks=false&withListeningFinished=false`,
    );

    if (response.status !== 200) {
      return err(`HTTP ${response.status}: ${response.statusText}`);
    }

    if (!response.data?.volumes) {
      return err("Invalid response format: missing volumes");
    }

    const trackIds = response.data.volumes.flatMap((volume: any[]) => volume.map((track: any) => String(track.id)));

    return ok(trackIds);
  } catch (error) {
    return err(`Failed to get album tracks: ${error}`);
  }
}

// Получить треки из плейлиста
export async function getPlaylistTracks(id: string): Promise<Result<string[], string>> {
  try {
    const response = await yandexApiRequest("GET", `/playlist/${id}?resumeStream=false&richTracks=false`);

    if (response.status !== 200) {
      return err(`HTTP ${response.status}: ${response.statusText}`);
    }

    if (!response.data?.tracks) {
      return err("Invalid response format: missing tracks");
    }

    const trackIds = response.data.tracks.map((track: any) => String(track.id ?? track.track?.id));

    return ok(trackIds);
  } catch (error) {
    return err(`Failed to get playlist tracks: ${error}`);
  }
}

// Получить треки артиста
export async function getArtistTracks(id: string): Promise<Result<string[], string>> {
  try {
    const response = await yandexApiRequest("GET", `/artists/${id}/track-ids?`);

    if (response.status !== 200) {
      return err(`HTTP ${response.status}: ${response.statusText}`);
    }

    if (!response.data || !Array.isArray(response.data)) {
      return err("Invalid response format: missing tracks");
    }

    const trackIds = response.data.map((t: any) => String(t));

    return ok(trackIds);
  } catch (error) {
    return err(`Failed to get artist tracks: ${error}`);
  }
}

// Получить треки по айди
export async function getTracksInfo(trackIds: (string | number)[], skipAuth = false): Promise<Result<Array<any>, string>> {
  try {
    const queryTracks = trackIds.map(String).join(",");

    const response = await yandexApiRequest(
      "GET",
      `/tracks?trackIds=${encodeURIComponent(queryTracks)}&removeDuplicates=false&withProgress=true`,
      { skipAuth },
    );

    if (response.status !== 200) {
      return err(`HTTP ${response.status}: ${response.statusText}`);
    }

    if (!Array.isArray(response.data)) {
      return err("Invalid response format: expected array");
    }

    return ok(response.data);
  } catch (error) {
    return err(`Failed to get tracks info: ${error}`);
  }
}

// Добавить трек в лайки пользователя
export async function likeTrack(userId: number, trackId: string): Promise<Result<any, string>> {
  try {
    const response = await yandexApiRequest("POST", `/users/${userId}/likes/tracks/add?trackId=${trackId}`, {
      body: {},
    });

    if (response.status !== 200 && response.status !== 201) {
      return err(`HTTP ${response.status}: ${response.statusText}`);
    }

    return ok(response.data);
  } catch (error) {
    return err(`Failed to add track to likes: ${error}`);
  }
}

// Получить информацию об аккаунте
export async function getAccountInfo(): Promise<Result<{ uid: number }, string>> {
  try {
    const response = await yandexApiRequest("GET", "/account/about");

    if (response.status !== 200) {
      return err(`HTTP ${response.status}: ${response.statusText}`);
    }

    if (!response.data) {
      return err("Invalid response format: missing data");
    }

    return ok(response.data);
  } catch (error) {
    return err(`Failed to get account info: ${error}`);
  }
}

export function log(message: string, ...args: any[]): void {
  console.log(`[Downloader] ${message}`, ...args);
}

export async function getLikesAndHistory(): Promise<
  Result<{ favorites: { playlistUuid: string }; count: number }, string>
> {
  try {
    const response = await yandexApiRequest("GET", "/landing-blocks/likes-and-history");

    if (response.status !== 200) {
      return err(`HTTP ${response.status}: ${response.statusText}`);
    }

    if (!response.data) {
      return err("Invalid response format: missing data");
    }

    return ok(response.data);
  } catch (error) {
    return err(`Failed to get likes and history: ${error}`);
  }
}

// Получить настройки аккаунта
export async function getAccountSettings(): Promise<
  Result<{ adsDisabled: boolean; userMusicVisibility: string }, string>
> {
  try {
    const response = await yandexApiRequest("GET", "/account/settings");

    if (response.status !== 200) {
      return err(`HTTP ${response.status}: ${response.statusText}`);
    }

    if (!response.data) {
      return err("Invalid response format: missing data");
    }

    return ok(response.data);
  } catch (error) {
    return err(`Failed to get account settings: ${error}`);
  }
}

// Обновить настройки аккаунта (по ключу и значению)
export async function updateAccountSettings(
  key: string,
  value: string | number | boolean,
): Promise<Result<any, string>> {
  try {
    const response = await yandexApiRequest("POST", `/account/settings?${key}=${value}`);

    if (response.status !== 200) {
      return err(`HTTP ${response.status}: ${response.statusText}`);
    }

    return ok(response.data);
  } catch (error) {
    return err(`Failed to update account settings: ${error}`);
  }
}
