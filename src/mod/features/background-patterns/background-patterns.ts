import {
  BACKGROUND_PATTERNS,
  type BackgroundPatternId,
  DEFAULT_PATTERN_ID,
  DEFAULT_PATTERN_OPACITY,
  PATTERN_SVG_DEFS,
} from "./patterns-data";

const STYLE_ID = "yandex-music-mod-bg-patterns-style";
const DEFS_SVG_ID = "yandex-music-mod-bg-patterns-defs";
const HOST_ID = "yandex-music-mod-bg-patterns-host";

let enabled = true;
let activeVariant: BackgroundPatternId = DEFAULT_PATTERN_ID;
let opacityPercent = DEFAULT_PATTERN_OPACITY;
let renderedVariant: BackgroundPatternId | null = null;
let resizeBound = false;

const CSS_TEXT = `
#${HOST_ID} {
  position: fixed;
  inset: 0;
  z-index: 350;
  pointer-events: none;
  overflow: hidden;
  user-select: none;
  -webkit-user-select: none;
  transform: translateZ(0);
  contain: layout style paint;
  --ymm-bgpat-stroke: #ffffff;
  --ymm-bgpat-opacity: 0.30;
}

.ym-light-theme #${HOST_ID} {
  --ymm-bgpat-stroke: #1f1e1d;
}

#${HOST_ID} svg.ymm-bgpat-stage {
  display: block;
  width: 100%;
  height: 100%;
  overflow: visible;
  pointer-events: none;
}

.ymm-bgpat-line {
  fill: none;
  stroke: var(--ymm-bgpat-stroke, #ffffff);
  stroke-opacity: var(--ymm-bgpat-opacity, 0.3);
  stroke-width: var(--ymm-bgpat-stroke-w, 1.2px);
  stroke-linecap: round;
  stroke-linejoin: round;
}

.ymm-bgpat-line path,
.ymm-bgpat-line circle,
.ymm-bgpat-line ellipse,
.ymm-bgpat-line rect {
  vector-effect: non-scaling-stroke;
}
`;

function clampOpacity(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return DEFAULT_PATTERN_OPACITY;
  return Math.min(85, Math.max(2, Math.round(num)));
}

function isValidVariant(value: unknown): value is BackgroundPatternId {
  return typeof value === "string" && BACKGROUND_PATTERNS.some((item) => item.id === value);
}

function ensureStyleAndDefs(): void {
  if (!document.head || !document.body) return;

  let styleEl = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = STYLE_ID;
    styleEl.textContent = CSS_TEXT;
    document.head.appendChild(styleEl);
  }

  let defsSvg = document.getElementById(DEFS_SVG_ID) as SVGSVGElement | null;
  if (!defsSvg) {
    const wrapper = document.createElement("div");
    wrapper.innerHTML = `<svg id="${DEFS_SVG_ID}" width="0" height="0" style="position:absolute;width:0;height:0;overflow:hidden;pointer-events:none" aria-hidden="true"><defs>${PATTERN_SVG_DEFS}</defs></svg>`;
    const svgNode = wrapper.firstElementChild;
    if (svgNode) document.body.appendChild(svgNode);
  }
}

function computeAspectRatioAttr(): string {
  const w = window.innerWidth || 1600;
  const h = window.innerHeight || 1000;
  // При широких окнах (>= 16:10, включая 16:9 и ultrawide) фиксируем высоту 0..1000 через meet,
  // чтобы верхний фриз и нижние арки/цепи никогда не обрезались, а боковые элементы выходят через overflow: visible.
  // При узких окнах (< 16:10) slice также сохраняет верх и низ 0..1000 без искажения кругов в овалы.
  return w / Math.max(1, h) >= 1.6 ? "xMidYMid meet" : "xMidYMid slice";
}

function updateStageAspect(): void {
  const host = document.getElementById(HOST_ID);
  const svg = host?.querySelector("svg.ymm-bgpat-stage");
  if (!svg) return;
  const next = computeAspectRatioAttr();
  if (svg.getAttribute("preserveAspectRatio") !== next) {
    svg.setAttribute("preserveAspectRatio", next);
  }
}

function syncPatternDom(): void {
  if (!document.body) return;
  ensureStyleAndDefs();

  let host = document.getElementById(HOST_ID) as HTMLDivElement | null;

  if (!enabled) {
    if (host) host.remove();
    renderedVariant = null;
    return;
  }

  if (!host) {
    host = document.createElement("div");
    host.id = HOST_ID;
    host.setAttribute("aria-hidden", "true");
    document.body.appendChild(host);
    renderedVariant = null;
  }

  const pattern = BACKGROUND_PATTERNS.find((p) => p.id === activeVariant) ?? BACKGROUND_PATTERNS[0]!;
  if (renderedVariant !== pattern.id || !host.querySelector("svg.ymm-bgpat-stage")) {
    const preserve = computeAspectRatioAttr();
    host.innerHTML = `<svg class="ymm-bgpat-stage" viewBox="0 0 1600 1000" preserveAspectRatio="${preserve}" aria-hidden="true">${pattern.svgInner}</svg>`;
    renderedVariant = pattern.id;
  }

  host.style.setProperty("--ymm-bgpat-opacity", (opacityPercent / 100).toFixed(2));
  host.dataset.variant = pattern.id;

  if (!resizeBound) {
    resizeBound = true;
    window.addEventListener("resize", updateStageAspect, { passive: true });
  }
}

export function applyBackgroundPatternImmediate(patch: {
  enabled?: boolean;
  variant?: BackgroundPatternId;
  opacity?: number;
}): void {
  if (typeof patch.enabled === "boolean") enabled = patch.enabled;
  if (patch.variant && isValidVariant(patch.variant)) activeVariant = patch.variant;
  if (typeof patch.opacity === "number") opacityPercent = clampOpacity(patch.opacity);
  syncPatternDom();
}

async function loadInitialSettings(): Promise<void> {
  try {
    const storedEnabled = await window.yandexMusicMod.getStorageValue("backgroundPattern/enabled");
    enabled = storedEnabled === false ? false : true;

    const storedVariant = await window.yandexMusicMod.getStorageValue("backgroundPattern/variant");
    if (isValidVariant(storedVariant)) {
      activeVariant = storedVariant;
    }

    const storedOpacity = await window.yandexMusicMod.getStorageValue("backgroundPattern/opacity");
    if (typeof storedOpacity === "number" && Number.isFinite(storedOpacity)) {
      opacityPercent = clampOpacity(storedOpacity);
    }
  } catch (error) {
    console.error("[BackgroundPatterns] Failed to load settings:", error);
  }

  syncPatternDom();
}

window.yandexMusicMod.onStorageChanged((key: string, value: unknown) => {
  if (key === "backgroundPattern/enabled") {
    enabled = value === false ? false : true;
    syncPatternDom();
  } else if (key === "backgroundPattern/variant" && isValidVariant(value)) {
    activeVariant = value;
    syncPatternDom();
  } else if (key === "backgroundPattern/opacity") {
    opacityPercent = clampOpacity(value);
    syncPatternDom();
  }
});

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => {
    void loadInitialSettings();
  });
} else {
  void loadInitialSettings();
}
