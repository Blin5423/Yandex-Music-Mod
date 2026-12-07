const originalFetch = window.fetch;

// отключить попытку отправки аналитики. Она и так заблочена, но без этого будет сыпать ошибками в консоль
navigator.sendBeacon = function (...args) {
  return true;
};

(function () {
  const originalAppendChild = document.head.appendChild;

  document.head.appendChild = function (element) {
    // Проверяем, что это script элемент
    if (element instanceof HTMLScriptElement) {
      const src = element.src || "";

      // Проверяем URL
      if (
        src.includes("https://yandex.ru/ads/system/adsdk.js") ||
        src.includes("https://mc.yandex.ru/metrika/tag.js")
      ) {
        console.log("Заблокирована попытка добавить Yandex скрипт:", src);
        return true; // Возвращаем true как указано в требованиях
      }
    }

    // Для всех остальных элементов используем оригинальный метод
    return originalAppendChild.call(this, element);
  };
})();

// Единственный запрос, который мод продолжает перехватывать: аналитика
// (log.strm.yandex.ru). Она заблокирована и в main-процессе (blockedAnalyticsUrls
// в src/patcher/patcher.ts), здесь мы просто возвращаем пустой ответ, чтобы
// приложение не сыпало ошибками в консоль.
//
// ВАЖНО: запросы к https://api.music.yandex.net больше НЕ перехватываются.
// Приложение работает с API Яндекса полностью нативно: без подмены Response,
// без потери заголовков и статусов. Это нужно, чтобы мод не ломал официальную
// подписку Яндекс Плюс и не триггерил антифрод.
// В частности, эндпоинт api.music.yandex.net/dynamic-pages/trigger/polling
// (опрос триггеров промо/контент-блоков) больше НЕ перехватывается: решением
// от 2026-11-29 dynamic-pages/trigger намеренно исключён из blockedAnalyticsUrls
// в patcher.ts — его блокировка ломала официальную подписку и авторизацию,
// из-за чего антифрод Яндекса мог помечать аккаунт (см. комментарий к
// blockedAnalyticsUrls в src/patcher/patcher.ts). Подменять ответ этого
// официального эндпоинта пустым Response означало бы блокировать Plus-домен
// на уровне рендерера в обход того решения, поэтому перехват снят.
// Решение и обоснование: Ветка изменений.md, запись от 2026-12-07.
const STUBBED_REQUEST_MATCHES = ["log.strm.yandex.ru"];

function fetchInterceptor(...args) {
  var request = [...args][0];
  var url = typeof request === "string" ? request : request && request.url ? request.url : "";

  if (url && STUBBED_REQUEST_MATCHES.some((match) => url.includes(match))) {
    return Promise.resolve(new Response());
  }

  return originalFetch.apply(window, args);
}

export function initFetchInterceptor() {
  if (window.fetch === fetchInterceptor) return;
  window.fetch = fetchInterceptor;
}
