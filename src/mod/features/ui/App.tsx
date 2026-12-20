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
import { BackgroundPatterns } from "@ui/components/background-patterns";
import { PipPlayerSettings } from "@ui/components/pip-player";
import { ModUpdateProvider, ModUpdaterCard, useModUpdater } from "@ui/components/mod-updater";
import { PictureInPicture2 } from "lucide-react";

import { Button } from "./components/ui/button";

import logo from "@ui/assets/logo.png?inline";

const IS_DEV = false;

function ModAppContent() {
  const [mountNode, setMountNode] = useState<HTMLDivElement | null>(null);
  const [titlebarPipNode, setTitlebarPipNode] = useState<HTMLDivElement | null>(null);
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
    const titleBarSelector = 'div[class*="TitleBar_root__"]';
    const titleBarPipId = "mod-titlebar-pip-container";

    const checkAndPlaceButtons = () => {
      // 1. Кнопка «Меню мода» в левой боковой панели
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
        if (container) container.remove();
        setMountNode(null);
      }

      // 2. Иконка мини-плеера в правом верхнем углу рядом со сворачиванием и крестиком
      const titleBar = document.querySelector(titleBarSelector) as HTMLElement | null;
      let pipHost = document.getElementById(titleBarPipId) as HTMLDivElement | null;

      if (titleBar) {
        if (!pipHost) {
          pipHost = document.createElement("div");
          pipHost.id = titleBarPipId;
          pipHost.style.display = "flex";
          pipHost.style.height = "100%";
          pipHost.style.alignItems = "center";
          (pipHost.style as any).webkitAppRegion = "no-drag";
          titleBar.insertBefore(pipHost, titleBar.firstElementChild);
        } else if (pipHost.parentElement !== titleBar) {
          titleBar.insertBefore(pipHost, titleBar.firstElementChild);
        }
        setTitlebarPipNode(pipHost);
      } else {
        if (pipHost) pipHost.remove();
        setTitlebarPipNode(null);
      }
    };

    checkAndPlaceButtons();

    const observer = new MutationObserver(checkAndPlaceButtons);

    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });

    return () => {
      observer.disconnect();
      document.getElementById(containerId)?.remove();
      document.getElementById(titleBarPipId)?.remove();
    };
  }, []);

  const sheetTrigger = (
    <SheetTrigger className="relative flex w-full items-center justify-center gap-2.5 rounded-full border-2 border-[var(--ym-outline-color-primary-disabled)] p-[5px] text-[var(--ym-controls-color-primary-text-enabled_variant)] transition-colors duration-100 ease-in-out hover:bg-[var(--ym-surface-color-primary-enabled-list)] px-6">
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
  );

  const titlebarPipButton = (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        void window.yandexMusicMod.enterPipMode();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      title="Свернуть в мини-плеер"
      aria-label="Свернуть в мини-плеер"
      className="flex h-full cursor-pointer items-center justify-center border-0 bg-transparent p-0 transition-colors hover:bg-[var(--ym-controls-color-secondary-default-hovered)]"
      style={
        {
          width: "2.875rem",
          color: pipActive ? "#fed42b" : "var(--ym-controls-color-primary-text-enabled_variant)",
          WebkitAppRegion: "no-drag",
        } as React.CSSProperties
      }
    >
      <PictureInPicture2 className="h-[15px] w-[15px]" />
    </button>
  );

  return (
    <Sheet open={isSheetOpen} onOpenChange={setIsSheetOpen}>
      {mountNode && createPortal(sheetTrigger, mountNode)}
      {titlebarPipNode && createPortal(titlebarPipButton, titlebarPipNode)}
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
          <BackgroundPatterns />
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
