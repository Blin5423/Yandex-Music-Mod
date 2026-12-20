// Инициализация мода utils для блокировки аналитики
// (перехват запросов к api.music.yandex.net отключён — приложение работает с API нативно)
import { initFetchInterceptor } from "~/mod/features/utils";
initFetchInterceptor();

// Инициализация интерфейса мода
import "./features/ui/index";

// Инициализация мода на изменение шрифта
import "./features/font-changer";

// Инициализация мода на режим разработчика
import "./features/devtools";

// Инициализация мода авто-выбора качества
import "./features/auto-best-quality";

// Инициализация renderer части мода discordRPC
import "./features/discord-RPC/discordRPC";

// Инициализация settings
import "./features/settings";

// Инициализация мини-панели управления музыкой на панели задач Windows 11
import "./features/taskbar-controls";

// Инициализация кастомных обоев главного экрана «Моей волны»
import "./features/vibe-wallpaper";

// Инициализация готических фоновых узоров всего окна с регулировкой прозрачности
import "./features/background-patterns";

// Инициализация плавающего мини-плеера поверх окон (Picture-in-Picture)
import "./features/pip-player";

// ВАЖНО: мод обхода подписки Яндекс Плюс (./features/plus-unlocker) намеренно
// отключён. Он подменял hasPlus, перехватывал /get-file-info и /lyrics?,
// перезапрашивал обложки и автокликал вход, из-за чего ломался официальный
// аккаунт с оплаченной подпиской и мог триггерить антифрод Яндекса.
// Файлы фичи оставлены в репозитории только для истории и нигде не импортируются.
