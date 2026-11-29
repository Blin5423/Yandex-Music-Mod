// Небольшое обычное окно, которое забирает фокус (чтобы полноэкранное видео
// пользователя перестало быть активным и мини-панель мода показалась).
// Запуск: <electron.exe> scripts\focus-helper.cjs [мс]
const { app, BrowserWindow } = require("electron");

const duration = Number(process.argv[process.argv.length - 1]) || 60000;

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    x: 40,
    y: 40,
    width: 300,
    height: 160,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    title: "ymm-focus-helper",
    backgroundColor: "#101418",
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  });
  await win.loadURL("data:text/html,<body style='margin:0;background:%23101418;color:%23888;font:13px Segoe UI;display:flex;align-items:center;justify-content:center'>panel click test</body>");
  win.show();
  win.focus();
  win.setAlwaysOnTop(true, "screen-saver");
  console.log("HELPER_SHOWN");
  setTimeout(() => {
    if (!win.isDestroyed()) win.destroy();
    app.quit();
  }, duration);
});
