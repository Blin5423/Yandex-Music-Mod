const STYLE_ID = "yandex-music-mod-vibe-wallpaper-style";
const LAYER_ATTR = "data-ymm-vibe-wallpaper";
const VIBE_SELECTOR = '[data-test-id="VIBE_BLOCK"]';

let enabled = true;
let dimPercent = 25;
let blurPx = 0;
let cachedDataUrl: string | null = null;
let lastUpdatedAt: number | null = null;
let observer: MutationObserver | null = null;
let layoutCleanup: (() => void) | null = null;
let activeBlock: Element | null = null;

function buildCss(dim: number, blur: number): string {
  const dimAlpha = Math.min(0.85, Math.max(0, dim / 100)).toFixed(2);
  const scale = blur > 0 ? "1.05" : "1.0";

  return `
${VIBE_SELECTOR} [class*="VibeBlock_vibeAnimation__"],
${VIBE_SELECTOR} [class*="VibeAnimation_"],
${VIBE_SELECTOR} [class*="VibeFallbackAnimation_"],
${VIBE_SELECTOR} canvas {
  opacity: 0 !important;
  visibility: hidden !important;
  pointer-events: none !important;
}

${VIBE_SELECTOR} {
  position: relative !important;
  isolation: isolate;
}

${VIBE_SELECTOR} [class*="VibeBlock_controls__"] {
  position: relative !important;
  z-index: 2 !important;
  text-shadow: 0 2px 14px rgba(0, 0, 0, 0.6);
}

[data-ymm-vibe-scroll] {
  position: relative !important;
  z-index: 1 !important;
}

[${LAYER_ATTR}="1"] {
  position: absolute;
  inset: -56px -40px -48px -40px;
  z-index: 0;
  pointer-events: none;
  overflow: hidden;
  mask-image: linear-gradient(to bottom, #000 68%, rgba(0, 0, 0, 0.5) 86%, transparent 100%);
  -webkit-mask-image: linear-gradient(to bottom, #000 68%, rgba(0, 0, 0, 0.5) 86%, transparent 100%);
}

[${LAYER_ATTR}="1"] .ymm-vibe-wp-img {
  position: absolute;
  inset: 0;
  background-size: cover;
  background-position: center center;
  background-repeat: no-repeat;
  transform: scale(${scale});
  filter: ${blur > 0 ? `blur(${blur}px)` : "none"};
  transition: filter 180ms ease, transform 180ms ease;
}

[${LAYER_ATTR}="1"] .ymm-vibe-wp-dim {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, ${dimAlpha});
  transition: background-color 180ms ease;
}
`;
}

function removeWallpaperDom(): void {
  layoutCleanup?.();
  layoutCleanup = null;
  activeBlock = null;
  document.getElementById(STYLE_ID)?.remove();
  document.querySelectorAll(`[${LAYER_ATTR}="1"]`).forEach((el) => el.remove());
}

function attachWallpaperLayout(block: Element, layer: HTMLDivElement): void {
  layoutCleanup?.();
  activeBlock = block;
  const host = block.closest('main');
  let scroller: Element | null = block.parentElement;
  while (scroller && scroller !== host && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) {
    scroller = scroller.parentElement;
  }
  // Keep the original layout as a fallback on other official-client versions.
  if (!host || !scroller || scroller === host) {
    block.insertBefore(layer, block.firstChild);
    layoutCleanup = () => layer.remove();
    return;
  }
  const scrollContainer = scroller;
  scrollContainer.setAttribute('data-ymm-vibe-scroll', '1');
  host.insertBefore(layer, host.firstChild);
  let frame = 0;
  const update = () => {
    frame = 0;
    const rect = block.getBoundingClientRect();
    const bounds = host.getBoundingClientRect();
    const left = rect.left - bounds.left - host.clientLeft - 40;
    layer.style.inset = 'auto';
    layer.style.left = `${left}px`;
    layer.style.top = `${rect.top - bounds.top - host.clientTop - 56}px`;
    // Include the scrollbar gutter: children of the scroller are clipped before it.
    layer.style.width = `${Math.max(rect.width + 80, host.clientWidth - left)}px`;
    layer.style.height = `${rect.height + 104}px`;
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
  const resize = new ResizeObserver(schedule);
  resize.observe(block);
  resize.observe(host);
  scrollContainer.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  update();
  layoutCleanup = () => {
    if (frame) cancelAnimationFrame(frame);
    resize.disconnect();
    scrollContainer.removeEventListener('scroll', schedule);
    window.removeEventListener('resize', schedule);
    scrollContainer.removeAttribute('data-ymm-vibe-scroll');
    layer.remove();
  };
}

function syncVibeBlockLayer(): void {
  const isActive = enabled && Boolean(cachedDataUrl);
  if (!isActive) {
    removeWallpaperDom();
    return;
  }

  let styleEl = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  const cssText = buildCss(dimPercent, blurPx);
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = STYLE_ID;
    styleEl.textContent = cssText;
    document.head.appendChild(styleEl);
  } else if (styleEl.textContent !== cssText) {
    styleEl.textContent = cssText;
  }

  const block = document.querySelector(VIBE_SELECTOR);
  if (!block) {
    layoutCleanup?.();
    layoutCleanup = null;
    activeBlock = null;
    return;
  }
  let layer = document.querySelector(`[${LAYER_ATTR}="1"]`) as HTMLDivElement | null;
  if (!layer || activeBlock !== block) {
    layoutCleanup?.();
    layer?.remove();
    layer = document.createElement('div');
    layer.setAttribute(LAYER_ATTR, '1');
    const imgDiv = document.createElement('div');
    imgDiv.className = 'ymm-vibe-wp-img';
    const dimDiv = document.createElement('div');
    dimDiv.className = 'ymm-vibe-wp-dim';
    layer.append(imgDiv, dimDiv);
    attachWallpaperLayout(block, layer);
  }
  const imgDiv = layer.querySelector('.ymm-vibe-wp-img') as HTMLDivElement | null;
  if (imgDiv && cachedDataUrl) {
    const nextBg = `url("${cachedDataUrl}")`;
    if (imgDiv.style.backgroundImage !== nextBg) imgDiv.style.backgroundImage = nextBg;
  }
}

async function reloadSettingsAndApply(forceReloadImage = false): Promise<void> {
  try {
    const storedEnabled = await window.yandexMusicMod.getStorageValue("vibeWallpaper/enabled");
    enabled = storedEnabled === false ? false : true;

    const storedDim = await window.yandexMusicMod.getStorageValue("vibeWallpaper/dim");
    dimPercent = typeof storedDim === "number" && Number.isFinite(storedDim) ? storedDim : 25;

    const storedBlur = await window.yandexMusicMod.getStorageValue("vibeWallpaper/blur");
    blurPx = typeof storedBlur === "number" && Number.isFinite(storedBlur) ? storedBlur : 0;

    const updatedAt = await window.yandexMusicMod.getStorageValue("vibeWallpaper/updatedAt");
    if (forceReloadImage || updatedAt !== lastUpdatedAt) {
      lastUpdatedAt = updatedAt;
      cachedDataUrl = await window.yandexMusicMod.getVibeWallpaperDataUrl();
    }

    syncVibeBlockLayer();
  } catch (error) {
    console.error("[VibeWallpaper] Failed to apply wallpaper:", error);
  }
}

function startObserver(): void {
  if (observer || !document.body) return;
  observer = new MutationObserver(() => {
    if (!enabled || !cachedDataUrl) return;
    const block = document.querySelector(VIBE_SELECTOR);
    if (block !== activeBlock || (block && !document.querySelector(`[${LAYER_ATTR}="1"]`))) {
      syncVibeBlockLayer();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
}

window.yandexMusicMod.onStorageChanged((key: string) => {
  if (key.startsWith("vibeWallpaper/")) {
    const reloadImg = key === "vibeWallpaper/updatedAt" || key === "vibeWallpaper/fileName";
    void reloadSettingsAndApply(reloadImg);
  }
});

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => {
    startObserver();
    void reloadSettingsAndApply(true);
  });
} else {
  startObserver();
  void reloadSettingsAndApply(true);
}
