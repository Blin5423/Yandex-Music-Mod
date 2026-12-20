import { useEffect, useRef, useState } from "react";

import { ExpandableCard } from "@ui/components/ui/expandable-card";
import { Label } from "@ui/components/ui/label";
import { Switch } from "@ui/components/ui/switch";
import { applyBackgroundPatternImmediate } from "~/mod/features/background-patterns/background-patterns";
import {
  BACKGROUND_PATTERNS,
  type BackgroundPatternId,
  DEFAULT_PATTERN_ID,
  DEFAULT_PATTERN_OPACITY,
} from "~/mod/features/background-patterns/patterns-data";

const OPACITY_PRESETS = [
  { label: "Тонкий (12%)", value: 12 },
  { label: "Мягкий (20%)", value: 20 },
  { label: "Стандарт (30%)", value: 30 },
  { label: "Яркий (50%)", value: 50 },
];

function clampOpacity(val: number): number {
  if (!Number.isFinite(val)) return DEFAULT_PATTERN_OPACITY;
  return Math.min(85, Math.max(2, Math.round(val)));
}

export function BackgroundPatterns() {
  const [enabled, setEnabled] = useState(true);
  const [variant, setVariant] = useState<BackgroundPatternId>(DEFAULT_PATTERN_ID);
  const [opacity, setOpacity] = useState<number>(DEFAULT_PATTERN_OPACITY);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingOpacityRef = useRef<number | null>(null);

  useEffect(() => {
    (async () => {
      const storedEnabled = await window.yandexMusicMod.getStorageValue("backgroundPattern/enabled");
      setEnabled(storedEnabled === false ? false : true);

      const storedVariant = await window.yandexMusicMod.getStorageValue("backgroundPattern/variant");
      if (typeof storedVariant === "string" && BACKGROUND_PATTERNS.some((p) => p.id === storedVariant)) {
        setVariant(storedVariant as BackgroundPatternId);
      }

      const storedOpacity = await window.yandexMusicMod.getStorageValue("backgroundPattern/opacity");
      if (typeof storedOpacity === "number" && Number.isFinite(storedOpacity)) {
        setOpacity(clampOpacity(storedOpacity));
      }
    })();

    const unsub = window.yandexMusicMod.onStorageChanged((key: string, value: unknown) => {
      if (key === "backgroundPattern/enabled") {
        setEnabled(value === false ? false : true);
      } else if (
        key === "backgroundPattern/variant" &&
        typeof value === "string" &&
        BACKGROUND_PATTERNS.some((p) => p.id === value)
      ) {
        setVariant(value as BackgroundPatternId);
      } else if (key === "backgroundPattern/opacity" && typeof value === "number") {
        setOpacity(clampOpacity(value));
      }
    });

    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        if (pendingOpacityRef.current !== null) {
          window.yandexMusicMod.setStorageValue("backgroundPattern/opacity", pendingOpacityRef.current);
          pendingOpacityRef.current = null;
        }
      }
      if (typeof unsub === "function") unsub();
    };
  }, []);

  const handleToggle = (next: boolean) => {
    setEnabled(next);
    applyBackgroundPatternImmediate({ enabled: next });
    window.yandexMusicMod.setStorageValue("backgroundPattern/enabled", next);
  };

  const handleSelectVariant = (nextVariant: BackgroundPatternId) => {
    setVariant(nextVariant);
    if (!enabled) {
      setEnabled(true);
      applyBackgroundPatternImmediate({ enabled: true, variant: nextVariant });
      window.yandexMusicMod.setStorageValue("backgroundPattern/enabled", true);
    } else {
      applyBackgroundPatternImmediate({ variant: nextVariant });
    }
    window.yandexMusicMod.setStorageValue("backgroundPattern/variant", nextVariant);
  };

  const handleOpacityChange = (nextOpacity: number, immediateSave = false) => {
    const clamped = clampOpacity(nextOpacity);
    setOpacity(clamped);
    applyBackgroundPatternImmediate({ opacity: clamped });

    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }

    if (immediateSave) {
      pendingOpacityRef.current = null;
      window.yandexMusicMod.setStorageValue("backgroundPattern/opacity", clamped);
    } else {
      pendingOpacityRef.current = clamped;
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        pendingOpacityRef.current = null;
        window.yandexMusicMod.setStorageValue("backgroundPattern/opacity", clamped);
      }, 120);
    }
  };

  const activeMeta = BACKGROUND_PATTERNS.find((p) => p.id === variant) ?? BACKGROUND_PATTERNS[0]!;

  return (
    <ExpandableCard title="Фоновые узоры окна">
      <div className="flex flex-col gap-4 px-3 pt-2">
        <div className="flex items-center gap-3">
          <Switch id="bg-pattern-toggle" checked={enabled} onCheckedChange={handleToggle} />
          <Label htmlFor="bg-pattern-toggle" className="cursor-pointer">
            Отображать линейный готический узор на фоне окна
          </Label>
        </div>

        {/* Живое превью текущего узора с реальной прозрачностью */}
        <div
          className="border-border relative w-full overflow-hidden rounded-lg border"
          style={
            {
              aspectRatio: "16 / 10",
              background: "radial-gradient(circle at 72% 24%, rgba(98, 56, 152, 0.35), #131316 68%)",
              "--ymm-bgpat-stroke": "#ffffff",
              "--ymm-bgpat-opacity": (opacity / 100).toFixed(2),
              "--ymm-bgpat-stroke-w": "0.65px",
            } as React.CSSProperties
          }
        >
          <svg
            viewBox="0 0 1600 1000"
            preserveAspectRatio="xMidYMid meet"
            className="block h-full w-full pointer-events-none"
            style={{ opacity: enabled ? 1 : 0.25 }}
            aria-hidden="true"
            dangerouslySetInnerHTML={{ __html: activeMeta.svgInner }}
          />
          <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-black/65 px-2.5 py-1 text-[11px] text-white/90">
            <span className="truncate font-medium">{activeMeta.title}</span>
            <span className="ml-2 shrink-0 font-mono">{enabled ? `${opacity}%` : "Выкл"}</span>
          </div>
        </div>

        {/* Выбор одного из 4 узоров */}
        <div className="flex flex-col gap-2">
          <Label className="text-xs font-medium">Выбор узора (4 варианта)</Label>
          <div className="flex flex-col gap-1.5">
            {BACKGROUND_PATTERNS.map((item) => {
              const isSelected = variant === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectVariant(item.id)}
                  className={`flex flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors ${
                    isSelected
                      ? "border-yellow-400/70 bg-yellow-400/10"
                      : "border-border bg-secondary/15 hover:bg-secondary/35"
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="text-foreground text-xs font-semibold">{item.title}</span>
                    {isSelected && (
                      <span
                        className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold"
                        style={{ backgroundColor: "#fed42b", color: "#141416" }}
                      >
                        Выбран
                      </span>
                    )}
                  </div>
                  <span className="text-muted-foreground text-[11px] leading-snug">{item.subtitle}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Регулировка прозрачности (видимости) узора */}
        <div className="bg-secondary/20 flex flex-col gap-2.5 rounded-lg border p-3">
          <div className="flex items-center justify-between">
            <Label htmlFor="bg-pattern-opacity-range" className="text-xs font-semibold">
              Прозрачность узора
            </Label>
            <div className="flex items-center gap-2">
              <span className="text-foreground font-mono text-xs font-semibold">{opacity}%</span>
              {opacity !== DEFAULT_PATTERN_OPACITY && (
                <button
                  type="button"
                  onClick={() => handleOpacityChange(DEFAULT_PATTERN_OPACITY, true)}
                  className="text-muted-foreground hover:text-foreground text-[11px] underline"
                >
                  Сброс
                </button>
              )}
            </div>
          </div>

          <input
            id="bg-pattern-opacity-range"
            type="range"
            min={2}
            max={85}
            step={1}
            value={opacity}
            onChange={(e) => handleOpacityChange(Number(e.target.value))}
            className="w-full cursor-pointer accent-yellow-400"
          />

          <div className="grid grid-cols-2 gap-1.5">
            {OPACITY_PRESETS.map((preset) => (
              <button
                key={preset.value}
                type="button"
                onClick={() => handleOpacityChange(preset.value, true)}
                className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                  opacity === preset.value
                    ? "border-yellow-400/70 bg-yellow-400/15 text-foreground"
                    : "border-border bg-background/60 hover:bg-secondary/50 text-muted-foreground"
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <p className="text-muted-foreground text-xs">
          Узор рисуется тонкими векторными линиями по всему окну, не перекрывает всплывающие меню и модальные окна и не
          перехватывает клики мыши.
        </p>
      </div>
    </ExpandableCard>
  );
}
