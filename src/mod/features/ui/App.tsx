import { ThemeProvider } from "./contexts/ThemeContext";

import { Sheet, SheetContent, SheetTrigger } from "@ui/components/ui/sheet";
import { ScrollArea } from "@ui/components/ui/scroll-area";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Toaster } from "@ui/components/ui/sonner";

import { Playground } from "@ui/components/playground";
import { IPChecker } from "@ui/components/ip-checker";
import { FontChanger } from "@ui/components/font-changer";
import { Devtools } from "@ui/components/devtools";
import { Downloader } from "@ui/components/downloader";
import { AutoBestQuality } from "@ui/components/auto-best-quality";
import { DiscordRPC } from "@ui/components/discord-rpc";
import { Settings } from "@ui/components/settings";
import { AutoLiker } from "@ui/components/auto-liker";
import { TaskbarControls } from "@ui/components/taskbar-controls";
import { VibeWallpaper } from "@ui/components/vibe-wallpaper";
import { PipPlayerSettings } from "@ui/components/pip-player";
import { ModUpdateProvider, ModUpdaterCard, useModUpdater } from "@ui/components/mod-updater";
import { PictureInPicture2 } from "lucide-react";

import { Button } from "./components/ui/button";

import logo from "@ui/assets/logo.png?inline";

const IS_DEV = false;

function ModAppContent() {
  const [mountNode, setMountNode] = useState<HTMLDivElement | null>(null);
  const [isSheetOpen, setIsSheetOpen] = useState(IS_DEV);
  const [devtoolsEnabled, setDevtoolsEnabled] = useState(false);
  const [pipActive, setPipActive] = useState(false);
  const { hasUpdate, currentVersion } = useModUpdater();

  useEffect(() => {
    (async () => {
      setDevtoolsEnabled((await window.yandexMusicMod.getStorageValue("devtools/enabled")) || false);
      setPipActive((await window.yandexMusicMod.getStorageValue("pipPlayer/enabled")) === true);
    })();

    const unsub = window.yandexMusicMod.onStorageChanged((key: string, value: any) => {
      if (key.includes("devtools/enabled")) setDevtoolsEnabled(value);
      if (key === "pipPlayer/enabled") setPipActive(value === true);
    });
    return () => {
      if (typeof unsub === "function") unsub();
    };
  }, []);

  useEffect(() => {
    const targetSelector = 'div[class*="NavbarDesktopUserWidget_userProfileContainer"]';
    const containerId = "mod-sheet-container";

    const checkAndPlaceButton = () => {
      const targetElement = IS_DEV ? document.body : document.querySelector(targetSelector);
      let container = document.getElementById(containerId) as HTMLDivElement | null;

      if (targetElement) {
        if (!container) {
          container = document.createElement("div");
          container.id = containerId;
          container.style.display = "flex";
          container.style.justifyContent = "center";

          targetElement.parentNode?.insertBefore(container, targetElement);
        }
        setMountNode(container);
      } else {
        if (container) {
          container.remove();
        }
        setMountNode(null);
      }
    };

    checkAndPlaceButton();

    const observer = new MutationObserver(checkAndPlaceButton);

    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });

    return () => {
      observer.disconnect();
      const container = document.getElementById(containerId);
      if (container) {
        container.remove();
      }
    };
  }, []);

  const sheetTrigger = (
    <div className="flex w-full items-center gap-1.5">
      <SheetTrigger className="relative flex flex-1 items-center justify-center gap-2.5 rounded-full border-2 border-[var(--ym-outline-color-primary-disabled)] p-[5px] text-[var(--ym-controls-color-primary-text-enabled_variant)] transition-colors duration-100 ease-in-out hover:bg-[var(--ym-surface-color-primary-enabled-list)] px-4">
        <div
          className="h-[25px] w-[25px] shrink-0 bg-contain bg-no-repeat"
          style={{
            backgroundImage: `url(${logo})`,
          }}
        ></div>
        <span className="trigger-text hidden truncate lg:inline">Меню мода</span>
        {hasUpdate && (
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: "#fed42b", boxShadow: "0 0 8px #fed42b" }}
            title="Доступно обновление мода"
          />
        )}
      </SheetTrigger>
      <button
        type="button"
        onClick={() => {
          const next = !pipActive;
          setPipActive(next);
          window.yandexMusicMod.setStorageValue("pipPlayer/enabled", next);
        }}
        title={pipActive ? "Скрыть мини-плеер поверх окон" : "Открыть мини-плеер поверх окон"}
        className="flex h-[39px] w-[39px] shrink-0 items-center justify-center rounded-full border-2 border-[var(--ym-outline-color-primary-disabled)] transition-colors duration-100 ease-in-out hover:bg-[var(--ym-surface-color-primary-enabled-list)]"
        style={{
          color: pipActive ? "#fed42b" : "var(--ym-controls-color-primary-text-enabled_variant)",
          borderColor: pipActive ? "rgba(254, 212, 43, 0.55)" : undefined,
        }}
      >
        <PictureInPicture2 className="h-4 w-4" />
      </button>
    </div>
  );

  return (
    <Sheet open={isSheetOpen} onOpenChange={setIsSheetOpen}>
      {mountNode && createPortal(sheetTrigger, mountNode)}
      <SheetContent side="left" className="w-full" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div
          id="header"
          className="flex items-center justify-between px-4"
          style={{
            height: "var(--ym-spacer-size-xxxl)",
            backgroundColor: "var(--ym-background-color-primary-enabled-basic)",
          }}
        ></div>

        <div className="bg-secondary/20 m-3 mb-0 flex items-center justify-between rounded-md border px-4 py-2.5 shadow-sm">
          <div className="flex items-center gap-2.5">
            <div
              className="h-6 w-6 bg-contain bg-no-repeat"
              style={{
                backgroundImage: `url(${logo})`,
              }}
            />
            <span className="text-foreground text-base font-semibold">Yandex Music Mod</span>
          </div>
          {currentVersion && (
            <span className="text-muted-foreground rounded-md border px-2 py-0.5 text-xs font-medium">
              {currentVersion}
            </span>
          )}
        </div>

        <ScrollArea className="flex h-full flex-col gap-4 overflow-hidden overflow-x-auto overflow-y-auto rounded-md">
          {devtoolsEnabled && <IPChecker />}

          <ModUpdaterCard />
          <PipPlayerSettings />
          <Downloader />
          <VibeWallpaper />
          <TaskbarControls />
          <DiscordRPC />
          <AutoLiker />
          <AutoBestQuality />
          <FontChanger />
          <Settings />
          <Devtools />

          {devtoolsEnabled && <Playground />}
        </ScrollArea>

        <div className="m-4 flex flex-row">
          <Button variant="default" className="flex-1 opacity-0" onClick={() => setIsSheetOpen(false)}>
            Сохранить
          </Button>
          <Button variant="outline" className="text-foreground flex-1" onClick={() => setIsSheetOpen(false)}>
            Назад
          </Button>
        </div>

        <Toaster position="bottom-right" />
      </SheetContent>
    </Sheet>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <ModUpdateProvider>
        <ModAppContent />
      </ModUpdateProvider>
    </ThemeProvider>
  );
}
