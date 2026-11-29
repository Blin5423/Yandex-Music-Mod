import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Download, ExternalLink, RefreshCw, Sparkles, X, CheckCircle2, AlertCircle } from "lucide-react";

import { ExpandableCard } from "@ui/components/ui/expandable-card";
import { Button } from "@ui/components/ui/button";
import { Label } from "@ui/components/ui/label";
import { Switch } from "@ui/components/ui/switch";
import logo from "@ui/assets/logo.png?inline";

export interface ReleaseDetails {
  id: number;
  tag: string;
  name: string;
  body: string;
  publishedAt: string | null;
  htmlUrl: string;
  assetName: string;
  assetSize: number;
  downloadUrl: string;
  assetDigest: string | null;
}

interface UpdateProgressState {
  phase: "idle" | "downloading" | "installing" | "error";
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  error?: string;
}

interface ModUpdaterContextValue {
  currentVersion: string;
  appVersion: string;
  autoCheck: boolean;
  setAutoCheck: (enabled: boolean) => void;
  isChecking: boolean;
  hasUpdate: boolean;
  release: ReleaseDetails | null;
  lastCheckMessage: string | null;
  progress: UpdateProgressState;
  isPopupOpen: boolean;
  dismissPopupForSession: () => void;
  skipThisVersion: () => void;
  checkNow: (manual?: boolean) => Promise<void>;
  startInstall: () => Promise<void>;
}

const ModUpdaterContext = createContext<ModUpdaterContextValue | null>(null);

export function useModUpdater() {
  const ctx = useContext(ModUpdaterContext);
  if (!ctx) throw new Error("useModUpdater must be used inside ModUpdateProvider");
  return ctx;
}

function formatMegabytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "";
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

export function ModUpdateProvider({ children }: { children: ReactNode }) {
  const [currentVersion, setCurrentVersion] = useState("v5");
  const [appVersion, setAppVersion] = useState("");
  const [autoCheck, setAutoCheckState] = useState(true);
  const [skippedTag, setSkippedTag] = useState<string | null>(null);

  const [isChecking, setIsChecking] = useState(false);
  const [hasUpdate, setHasUpdate] = useState(false);
  const [release, setRelease] = useState<ReleaseDetails | null>(null);
  const [lastCheckMessage, setLastCheckMessage] = useState<string | null>(null);
  const [isPopupOpen, setIsPopupOpen] = useState(false);
  const [dismissedInSession, setDismissedInSession] = useState(false);

  const [progress, setProgress] = useState<UpdateProgressState>({
    phase: "idle",
    percent: 0,
    downloadedBytes: 0,
    totalBytes: 0,
  });

  useEffect(() => {
    const unsubscribe = window.yandexMusicMod.onUpdateProgress((payload) => {
      setProgress({
        phase: payload.phase,
        percent: payload.percent ?? 0,
        downloadedBytes: payload.downloadedBytes ?? 0,
        totalBytes: payload.totalBytes ?? 0,
        error: payload.error,
      });
    });
    return () => {
      if (typeof unsubscribe === "function") unsubscribe();
    };
  }, []);

  const runCheck = useCallback(
    async (manual = false, currentSkippedTag?: string | null) => {
      setIsChecking(true);
      if (manual) setLastCheckMessage(null);

      try {
        const result = await window.yandexMusicMod.checkModUpdate();
        if (result.currentVersion) {
          setCurrentVersion(result.currentVersion);
        }

        if (!result.ok) {
          if (manual) {
            setLastCheckMessage(result.error || "Не удалось проверить обновления");
          }
          return;
        }

        if (result.hasUpdate && result.release) {
          setHasUpdate(true);
          setRelease(result.release);

          const effectiveSkipped = currentSkippedTag !== undefined ? currentSkippedTag : skippedTag;
          if (manual) {
            setLastCheckMessage(null);
            setIsPopupOpen(true);
          } else if (!dismissedInSession && effectiveSkipped !== result.release.tag) {
            setIsPopupOpen(true);
          }
        } else {
          setHasUpdate(false);
          setRelease(null);
          setIsPopupOpen(false);
          if (manual) {
            setLastCheckMessage("У вас установлена самая свежая версия мода");
          }
        }
      } catch {
        if (manual) {
          setLastCheckMessage("Ошибка при обращении к GitHub");
        }
      } finally {
        setIsChecking(false);
      }
    },
    [dismissedInSession, skippedTag],
  );

  useEffect(() => {
    let initialTimer: ReturnType<typeof setTimeout> | null = null;
    let periodicTimer: ReturnType<typeof setInterval> | null = null;

    (async () => {
      try {
        const versionInfo = await window.yandexMusicMod.getModVersionInfo();
        if (versionInfo?.modVersion) setCurrentVersion(versionInfo.modVersion);
        if (versionInfo?.appVersion) setAppVersion(versionInfo.appVersion);
      } catch {}

      const storedAuto = await window.yandexMusicMod.getStorageValue("updater/autoCheck");
      const isAutoEnabled = storedAuto === false ? false : true;
      setAutoCheckState(isAutoEnabled);

      const storedSkipped = await window.yandexMusicMod.getStorageValue("updater/skippedTag");
      const normalizedSkipped = typeof storedSkipped === "string" ? storedSkipped : null;
      setSkippedTag(normalizedSkipped);

      if (isAutoEnabled) {
        initialTimer = setTimeout(() => {
          void runCheck(false, normalizedSkipped);
        }, 3500);

        periodicTimer = setInterval(
          () => {
            void runCheck(false, normalizedSkipped);
          },
          2 * 60 * 60 * 1000,
        );
      }
    })();

    return () => {
      if (initialTimer) clearTimeout(initialTimer);
      if (periodicTimer) clearInterval(periodicTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setAutoCheck = useCallback((enabled: boolean) => {
    setAutoCheckState(enabled);
    window.yandexMusicMod.setStorageValue("updater/autoCheck", enabled);
  }, []);

  const dismissPopupForSession = useCallback(() => {
    setDismissedInSession(true);
    setIsPopupOpen(false);
  }, []);

  const skipThisVersion = useCallback(() => {
    if (release?.tag) {
      setSkippedTag(release.tag);
      window.yandexMusicMod.setStorageValue("updater/skippedTag", release.tag);
    }
    setDismissedInSession(true);
    setIsPopupOpen(false);
  }, [release]);

  const checkNow = useCallback(
    async (manual = true) => {
      await runCheck(manual);
    },
    [runCheck],
  );

  const startInstall = useCallback(async () => {
    if (!release) return;
    if (progress.phase === "downloading" || progress.phase === "installing") return;

    setProgress({
      phase: "downloading",
      percent: 0,
      downloadedBytes: 0,
      totalBytes: release.assetSize || 0,
    });

    const res = await window.yandexMusicMod.installModUpdate({
      id: release.id,
      tag: release.tag,
      name: release.name,
      assetName: release.assetName,
      assetSize: release.assetSize,
      downloadUrl: release.downloadUrl,
      assetDigest: release.assetDigest,
    });

    if (!res.ok) {
      setProgress((prev) => ({
        ...prev,
        phase: "error",
        error: res.error || "Не удалось установить обновление",
      }));
    }
  }, [release, progress.phase]);

  return (
    <ModUpdaterContext.Provider
      value={{
        currentVersion,
        appVersion,
        autoCheck,
        setAutoCheck,
        isChecking,
        hasUpdate,
        release,
        lastCheckMessage,
        progress,
        isPopupOpen,
        dismissPopupForSession,
        skipThisVersion,
        checkNow,
        startInstall,
      }}
    >
      {children}
      <ModUpdateFloatingPopup />
    </ModUpdaterContext.Provider>
  );
}

function UpdateProgressBlock({ progress }: { progress: UpdateProgressState }) {
  if (progress.phase === "idle") return null;

  if (progress.phase === "error") {
    return (
      <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-red-200">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
        <span>{progress.error || "Ошибка скачивания обновления"}</span>
      </div>
    );
  }

  const isInstalling = progress.phase === "installing";
  const downloadedText =
    progress.totalBytes > 0
      ? `${formatMegabytes(progress.downloadedBytes)} / ${formatMegabytes(progress.totalBytes)}`
      : formatMegabytes(progress.downloadedBytes);

  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-white/10 bg-white/5 p-2.5">
      <div className="flex items-center justify-between text-xs text-zinc-200">
        <span>{isInstalling ? "Устанавливаем и перезапускаем..." : `Скачивание: ${progress.percent}%`}</span>
        {!isInstalling && downloadedText && <span className="text-zinc-400">{downloadedText}</span>}
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
        <div
          className="h-full rounded-full transition-all duration-150"
          style={{
            width: `${Math.max(4, Math.min(100, progress.percent))}%`,
            backgroundColor: "#fed42b",
          }}
        />
      </div>
    </div>
  );
}

function ModUpdateFloatingPopup() {
  const {
    hasUpdate,
    release,
    isPopupOpen,
    progress,
    dismissPopupForSession,
    skipThisVersion,
    startInstall,
  } = useModUpdater();

  if (!isPopupOpen || !hasUpdate || !release || typeof document === "undefined") {
    return null;
  }

  const isBusy = progress.phase === "downloading" || progress.phase === "installing";
  const sizeLabel = formatMegabytes(release.assetSize);

  return createPortal(
    <div
      style={{
        position: "fixed",
        right: "24px",
        bottom: "96px",
        width: "370px",
        maxWidth: "calc(100vw - 32px)",
        zIndex: 99999,
        backgroundColor: "rgba(24, 24, 28, 0.97)",
        border: "1px solid rgba(255, 255, 255, 0.12)",
        borderRadius: "16px",
        boxShadow: "0 20px 50px rgba(0, 0, 0, 0.65)",
        backdropFilter: "blur(16px)",
        color: "#f4f4f5",
        padding: "16px",
        fontFamily: "inherit",
      }}
    >
      {/* Шапка уведомления */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div
            className="h-8 w-8 shrink-0 rounded-lg bg-contain bg-center bg-no-repeat"
            style={{ backgroundImage: `url(${logo})` }}
          />
          <div className="flex flex-col">
            <span className="flex items-center gap-1.5 text-xs font-medium" style={{ color: "#fed42b" }}>
              <Sparkles className="h-3.5 w-3.5" />
              Доступно обновление мода
            </span>
            <span className="text-sm font-semibold text-white">{release.name}</span>
          </div>
        </div>

        {!isBusy && (
          <button
            type="button"
            onClick={dismissPopupForSession}
            className="rounded-md p-1 text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
            aria-label="Закрыть"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Описание релиза («Что нового») */}
      {release.body && (
        <div
          className="mt-3 overflow-y-auto rounded-lg border border-white/10 bg-black/30 p-2.5 text-xs leading-relaxed whitespace-pre-line text-zinc-300"
          style={{ maxHeight: "145px" }}
        >
          {release.body}
        </div>
      )}

      {/* Полоса прогресса скачивания / установки */}
      <div className="mt-3">
        <UpdateProgressBlock progress={progress} />
      </div>

      {/* Кнопки действий */}
      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          disabled={isBusy}
          onClick={() => void startInstall()}
          className="flex flex-1 items-center justify-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-opacity disabled:opacity-60"
          style={{
            backgroundColor: "#fed42b",
            color: "#141416",
            cursor: isBusy ? "default" : "pointer",
          }}
        >
          <Download className="h-3.5 w-3.5" />
          {isBusy
            ? progress.phase === "installing"
              ? "Перезапуск..."
              : "Скачиваем..."
            : `Обновить сейчас${sizeLabel ? ` (${sizeLabel})` : ""}`}
        </button>

        {!isBusy && (
          <button
            type="button"
            onClick={dismissPopupForSession}
            className="rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10"
          >
            Позже
          </button>
        )}
      </div>

      {/* Дополнительные ссылки */}
      {!isBusy && (
        <div className="mt-2.5 flex items-center justify-between text-[11px] text-zinc-400">
          <button
            type="button"
            onClick={skipThisVersion}
            className="transition-colors hover:text-zinc-200"
          >
            Пропустить эту версию
          </button>
          <button
            type="button"
            onClick={() => void window.yandexMusicMod.openExternalUrl(release.htmlUrl)}
            className="flex items-center gap-1 transition-colors hover:text-zinc-200"
          >
            Открыть на GitHub
            <ExternalLink className="h-3 w-3" />
          </button>
        </div>
      )}
    </div>,
    document.body,
  );
}

export function ModUpdaterCard() {
  const {
    currentVersion,
    appVersion,
    autoCheck,
    setAutoCheck,
    isChecking,
    hasUpdate,
    release,
    lastCheckMessage,
    progress,
    checkNow,
    startInstall,
  } = useModUpdater();

  const isBusy = progress.phase === "downloading" || progress.phase === "installing";
  const sizeLabel = release ? formatMegabytes(release.assetSize) : "";

  return (
    <ExpandableCard title={hasUpdate ? "Обновления мода (доступна новая версия!)" : "Обновления мода"}>
      <div className="flex flex-col gap-4 px-3 pt-2">
        <div className="bg-secondary/30 flex items-center justify-between rounded-lg border px-3 py-2 text-xs">
          <div className="flex flex-col gap-0.5">
            <span className="text-muted-foreground">Текущая версия мода</span>
            <span className="text-foreground font-semibold">
              {currentVersion}
              {appVersion ? ` (Яндекс Музыка ${appVersion})` : ""}
            </span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isChecking || isBusy}
            onClick={() => void checkNow(true)}
            className="gap-1.5"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isChecking ? "animate-spin" : ""}`} />
            {isChecking ? "Проверка..." : "Проверить"}
          </Button>
        </div>

        {lastCheckMessage && !hasUpdate && (
          <div className="text-muted-foreground flex items-center gap-2 rounded-lg border px-3 py-2 text-xs">
            {lastCheckMessage.includes("Не удалось") || lastCheckMessage.includes("Ошибка") ? (
              <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
            ) : (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            )}
            <span>{lastCheckMessage}</span>
          </div>
        )}

        {hasUpdate && release && (
          <div className="flex flex-col gap-3 rounded-lg border border-yellow-400/30 bg-yellow-400/5 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-foreground text-sm font-semibold">{release.name}</span>
              <button
                type="button"
                onClick={() => void window.yandexMusicMod.openExternalUrl(release.htmlUrl)}
                className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs"
              >
                GitHub
                <ExternalLink className="h-3 w-3" />
              </button>
            </div>

            {release.body && (
              <div className="text-muted-foreground max-h-36 overflow-y-auto rounded-md border bg-black/20 p-2.5 text-xs leading-relaxed whitespace-pre-line">
                {release.body}
              </div>
            )}

            <UpdateProgressBlock progress={progress} />

            <Button
              type="button"
              disabled={isBusy}
              onClick={() => void startInstall()}
              className="w-full gap-2 font-semibold"
            >
              <Download className="h-4 w-4" />
              {isBusy
                ? progress.phase === "installing"
                  ? "Устанавливаем и перезапускаем..."
                  : `Скачивание (${progress.percent}%)...`
                : `Обновить в 1 клик${sizeLabel ? ` (${sizeLabel})` : ""}`}
            </Button>
          </div>
        )}

        <div className="flex items-center gap-3">
          <Switch
            id="mod-updater-autocheck"
            checked={autoCheck}
            onCheckedChange={setAutoCheck}
          />
          <Label htmlFor="mod-updater-autocheck" className="cursor-pointer text-sm">
            Автоматически проверять выход новых релизов при запуске
          </Label>
        </div>

        <p className="text-muted-foreground text-xs">
          Уведомление появляется только тогда, когда на вашей странице GitHub в разделе Releases опубликован новый
          готовый релиз с файлом установщика. Все настройки, вход в аккаунт и обои при обновлении сохраняются.
        </p>
      </div>
    </ExpandableCard>
  );
}
