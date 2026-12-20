electron_1.contextBridge.exposeInMainWorld("yandexMusicMod", {
  getStorageValue: (key: string) => electron_1.ipcRenderer.invoke("yandexMusicMod.getStorageValue", key),
  setStorageValue: (key: string, value: any) =>
    electron_1.ipcRenderer.send("yandexMusicMod.setStorageValue", key, value),
  onStorageChanged: (cb: Function) => {
    const listener = (_e: unknown, key: string, value: unknown) => cb(key, value);
    electron_1.ipcRenderer.on("yandexMusicMod.storageValueUpdated", listener);
    return () => electron_1.ipcRenderer.removeListener("yandexMusicMod.storageValueUpdated", listener);
  },
  downloadTrack: (downloadInfo: any, trackMeta: any, customDownloadPath?: string) =>
    electron_1.ipcRenderer.invoke("yandexMusicMod.downloadTrack", downloadInfo, trackMeta, customDownloadPath),
  openDownloadDirectory: () => electron_1.ipcRenderer.send("yandexMusicMod.openDownloadDirectory"),
  selectDownloadFolder: () => electron_1.ipcRenderer.invoke("yandexMusicMod.selectDownloadFolder"),
  openFolder: (folderPath: string) => electron_1.ipcRenderer.invoke("yandexMusicMod.openFolder", folderPath),

  // --- Обои главного экрана «Моей волны» ---
  selectVibeWallpaper: () => electron_1.ipcRenderer.invoke("yandexMusicMod.selectVibeWallpaper"),
  getVibeWallpaperDataUrl: () => electron_1.ipcRenderer.invoke("yandexMusicMod.getVibeWallpaperDataUrl"),
  clearVibeWallpaper: () => electron_1.ipcRenderer.invoke("yandexMusicMod.clearVibeWallpaper"),

  // --- Обновление мода в 1 клик через GitHub Releases ---
  getModVersionInfo: () => electron_1.ipcRenderer.invoke("yandexMusicMod.getModVersionInfo"),
  checkModUpdate: () => electron_1.ipcRenderer.invoke("yandexMusicMod.checkModUpdate"),
  installModUpdate: (releaseInfo: any) => electron_1.ipcRenderer.invoke("yandexMusicMod.installModUpdate", releaseInfo),
  openExternalUrl: (url: string) => electron_1.ipcRenderer.invoke("yandexMusicMod.openExternalUrl", url),
  onUpdateProgress: (cb: Function) => {
    const listener = (_e: unknown, payload: unknown) => cb(payload);
    electron_1.ipcRenderer.on("yandexMusicMod.updateProgress", listener);
    return () => electron_1.ipcRenderer.removeListener("yandexMusicMod.updateProgress", listener);
  },

  // --- Мини-панель управления музыкой на панели задач Windows 11 ---

  // Отправляет в main-процесс актуальное состояние плеера (isPlaying / volume / muted / track).
  updateTaskbarState: (state: {
    isPlaying: boolean;
    volume: number;
    muted: boolean;
    hasNativePlayerBridge?: boolean;
    track?: { title: string; artist: string; coverUrl: string | null; accentColor?: string | null } | null;
  }) => electron_1.ipcRenderer.send("yandexMusicMod.taskbarState", state),

  // Подписка на команды с мини-панели (prev / togglePlay / next / setVolume / toggleMute / requestState).
  onTaskbarCommand: (cb: Function) => {
    const listener = (_e: unknown, command: string, value: unknown) => cb(command, value);
    electron_1.ipcRenderer.on("yandexMusicMod.taskbarCommand", listener);
    return () => electron_1.ipcRenderer.removeListener("yandexMusicMod.taskbarCommand", listener);
  },

  // --- Плавающий мини-плеер поверх окон (Picture-in-Picture) ---
  updatePipState: (state: any) => electron_1.ipcRenderer.send("yandexMusicMod.pipState", state),
  resetPipPosition: () => electron_1.ipcRenderer.invoke("yandexMusicMod.pipResetPosition"),
  enterPipMode: () => electron_1.ipcRenderer.invoke("yandexMusicMod.enterPipMode"),
  onPipCommand: (cb: Function) => {
    const listener = (_e: unknown, command: string, value: unknown) => cb(command, value);
    electron_1.ipcRenderer.on("yandexMusicMod.pipCommand", listener);
    return () => electron_1.ipcRenderer.removeListener("yandexMusicMod.pipCommand", listener);
  },
});
