// Полноэкранное оверлей-окно для живой проверки: трекер мода видит его как
// полноэкранное приложение и прячет мини-панель, а после закрытия — показывает снова.
// Запуск: <electron.exe> scripts\fullscreen-overlay.cjs [мс]
const { app, BrowserWindow, screen } = require("electron");

const duration = Number(process.argv[process.argv.length - 1]) || 4000;

app.whenReady().then(async () => {
  const display = screen.getPrimaryDisplay();
  const win = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    title: "ymm-fullscreen-overlay",
    backgroundColor: "#050505",
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  });
  win.setAlwaysOnTop(true, "screen-saver");
  await win.loadURL("data:text/html,<body style='margin:0;background:%23050505'></body>");
  win.show();
  win.focus();
  console.log("OVERLAY_SHOWN");
  setTimeout(() => {
    win.destroy();
    console.log("OVERLAY_CLOSED");
    app.quit();
  }, duration);
});
