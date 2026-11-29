declare global {
  interface Window {
    yandexMusicMod: {
      getStorageValue: (key: string) => any;
      setStorageValue: (key: string, value: any) => void;
      onStorageChanged: (cb: Function) => void;
      downloadTrack: (downloadInfo: any, trackMeta: any, customDownloadPath?: string) => any;
      selectDownloadFolder: () => Promise<{ success: boolean; path: string | null }>;
      openFolder: (folderPath: string) => Promise<{ success: boolean; error?: string }>;
      selectVibeWallpaper: () => Promise<{ success: boolean; fileName?: string; error?: string }>;
      getVibeWallpaperDataUrl: () => Promise<string | null>;
      clearVibeWallpaper: () => Promise<{ success: boolean; error?: string }>;
      updateTaskbarState: (state: {
        isPlaying: boolean;
        volume: number;
        muted: boolean;
        hasNativePlayerBridge?: boolean;
        track?: {
          title: string;
          artist: string;
          coverUrl: string | null;
        } | null;
      }) => void;
      onTaskbarCommand: (cb: (command: string, value?: any) => void) => () => void;
    };
    VERSION: string;
    __getPlayerState: () => any;
    __taskbarControls: {
      prev: () => boolean;
      next: () => boolean;
      togglePlay: () => boolean;
      setVolume: (percent: number) => Promise<boolean>;
      toggleMute: () => Promise<boolean>;
      getState: () => {
        isPlaying: boolean;
        volume: number;
        muted: boolean;
        track?: { title: string; artist: string; coverUrl: string | null } | null;
      };
    };
  }

  // В preload-скрипте приложения electron подключён как electron_1
  // (старые сборки объявляют его сами, новые — мод при сборке).
  const electron_1: typeof import("electron");
}

export {};
