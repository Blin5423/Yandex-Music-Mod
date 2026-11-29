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

// Единственные запросы, которые мод продолжает перехватывать: аналитика и фоновый
// polling триггеров промо-блоков. Они уже заблокированы в main-процессе, здесь мы
// просто возвращаем пустой ответ, чтобы приложение не сыпало ошибками в консоль.
//
// ВАЖНО: запросы к https://api.music.yandex.net больше НЕ перехватываются.
// Приложение работает с API Яндекса полностью нативно: без подмены Response,
// без потери заголовков и статусов. Это нужно, чтобы мод не ломал официальную
// подписку Яндекс Плюс и не триггерил антифрод.
const STUBBED_REQUEST_MATCHES = ["log.strm.yandex.ru", "api.music.yandex.net/dynamic-pages/trigger/polling"];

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
