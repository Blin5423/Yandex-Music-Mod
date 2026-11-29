import { useEffect, useState } from "react";
import { PictureInPicture2, RotateCcw } from "lucide-react";

import { ExpandableCard } from "@ui/components/ui/expandable-card";
import { Button } from "@ui/components/ui/button";
import { Label } from "@ui/components/ui/label";
import { Switch } from "@ui/components/ui/switch";

export type PipStyleId = "glass" | "poster" | "island" | "lyrics" | "glow";

interface SizePair {
  width: number;
  height: number;
}

const DEFAULT_STYLE_SIZES: Record<PipStyleId, SizePair> = {
  glass: { width: 364, height: 122 },
  poster: { width: 228, height: 228 },
  island: { width: 368, height: 140 },
  lyrics: { width: 380, height: 164 },
  glow: { width: 380, height: 106 },
};

const PIP_STYLES: Array<{ id: PipStyleId; title: string; subtitle: string }> = [
  {
    id: "glass",
    title: "1. Стеклянная карточка",
    subtitle: "Компактное матовое стекло: обложка, кнопки, лайк и полоса перемотки",
  },
  {
    id: "poster",
    title: "2. Обложка-квадрат",
    subtitle: "Крупная обложка трека; кнопки и название мягко всплывают при наведении",
  },
  {
    id: "island",
    title: "3. Островок-капсула",
    subtitle: "Узкая капсула сверху/в углу, которая плавно раскрывается при наведении мыши",
  },
  {
    id: "lyrics",
    title: "4. С текстом песни",
    subtitle: "Мягкое свечение под цвет обложки + живые синхронные строчки текста песни",
  },
  {
    id: "glow",
    title: "5. Свечение без текста",
    subtitle: "Точно как 4-й вариант с адаптивным свечением обложки, но компактнее и без текста",
  },
];

const SIZE_PRESETS = [
  { label: "Компактный (85%)", factor: 0.85 },
  { label: "Стандарт (100%)", factor: 1.0 },
  { label: "Крупный (120%)", factor: 1.2 },
  { label: "Макс (140%)", factor: 1.4 },
];

function clampSize(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.min(max, Math.max(min, Math.round(val)));
}

export function PipPlayerSettings() {
  const [previewEnabled, setPreviewEnabled] = useState(false);
  const [style, setStyle] = useState<PipStyleId>("glass");
  const [opacity, setOpacity] = useState(94);
  const [customSizes, setCustomSizes] = useState<Partial<Record<PipStyleId, SizePair>>>({});

  const currentDefault = DEFAULT_STYLE_SIZES[style];
  const currentSize = customSizes[style] ?? currentDefault;

  useEffect(() => {
    (async () => {
      const storedEnabled = await window.yandexMusicMod.getStorageValue("pipPlayer/enabled");
      setPreviewEnabled(storedEnabled === true);

      const storedStyle = await window.yandexMusicMod.getStorageValue("pipPlayer/style");
      if (storedStyle && PIP_STYLES.some((s) => s.id === storedStyle)) {
        setStyle(storedStyle as PipStyleId);
      }

      const storedOpacity = await window.yandexMusicMod.getStorageValue("pipPlayer/opacity");
      if (typeof storedOpacity === "number" && Number.isFinite(storedOpacity)) {
        setOpacity(storedOpacity);
      }

      const storedSizes = await window.yandexMusicMod.getStorageValue("pipPlayer/customSizes");
      if (storedSizes && typeof storedSizes === "object") {
        setCustomSizes(storedSizes);
      }
    })();

    const unsub = window.yandexMusicMod.onStorageChanged((key: string, value: any) => {
      if (key === "pipPlayer/enabled") setPreviewEnabled(value === true);
      if (key === "pipPlayer/style" && value) setStyle(value as PipStyleId);
      if (key === "pipPlayer/opacity" && typeof value === "number") setOpacity(value);
      if (key === "pipPlayer/customSizes" && value && typeof value === "object") setCustomSizes(value);
    });
    return () => {
      if (typeof unsub === "function") unsub();
    };
  }, []);

  const handleSelectStyle = (nextStyle: PipStyleId) => {
    setStyle(nextStyle);
    window.yandexMusicMod.setStorageValue("pipPlayer/style", nextStyle);
  };

  const saveStyleDimensions = (width: number, height: number) => {
    const clamped: SizePair = {
      width: clampSize(width, 180, 720),
      height: clampSize(height, 72, 560),
    };
    const nextMap = { ...customSizes, [style]: clamped };
    setCustomSizes(nextMap);
    window.yandexMusicMod.setStorageValue("pipPlayer/customSizes", nextMap);
  };

  const applyPresetFactor = (factor: number) => {
    const base = DEFAULT_STYLE_SIZES[style];
    saveStyleDimensions(Math.round(base.width * factor), Math.round(base.height * factor));
  };

  const resetCurrentStyleSize = () => {
    const nextMap = { ...customSizes };
    delete nextMap[style];
    setCustomSizes(nextMap);
    window.yandexMusicMod.setStorageValue("pipPlayer/customSizes", nextMap);
  };

  const handleOpacityChange = (nextOpacity: number) => {
    setOpacity(nextOpacity);
    window.yandexMusicMod.setStorageValue("pipPlayer/opacity", nextOpacity);
  };

  return (
    <ExpandableCard title="Мини-плеер поверх окон (PiP)">
      <div className="flex flex-col gap-4 px-3 pt-2">
        <Button
          type="button"
          onClick={() => void window.yandexMusicMod.enterPipMode()}
          className="w-full gap-2 font-semibold"
        >
          <PictureInPicture2 className="h-4 w-4" />
          Свернуть Яндекс Музыку в мини-плеер
        </Button>

        <div className="flex items-center gap-3">
          <Switch
            id="pip-preview-toggle"
            checked={previewEnabled}
            onCheckedChange={(next) => {
              setPreviewEnabled(next);
              window.yandexMusicMod.setStorageValue("pipPlayer/enabled", next);
            }}
          />
          <Label htmlFor="pip-preview-toggle" className="cursor-pointer text-xs">
            Предпросмотр мини-плеера (показать прямо сейчас для настройки размера)
          </Label>
        </div>

        {/* Выбор одного из 5 стилей */}
        <div className="flex flex-col gap-2">
          <Label className="text-xs font-medium">Стиль оформления (5 вариантов)</Label>
          <div className="flex flex-col gap-1.5">
            {PIP_STYLES.map((item) => {
              const isSelected = style === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectStyle(item.id)}
                  className={`flex flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors ${
                    isSelected
                      ? "border-yellow-400/70 bg-yellow-400/10"
                      : "border-border bg-secondary/15 hover:bg-secondary/35"
                  }`}
                >
                  <div className="flex w-full items-center justify-between">
                    <span className="text-foreground text-xs font-semibold">{item.title}</span>
                    {isSelected && (
                      <span
                        className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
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

        {/* Заранее задаваемые размеры окна (Ширина x Высота) */}
        <div className="bg-secondary/20 flex flex-col gap-3 rounded-lg border p-3">
          <div className="flex items-center justify-between">
            <Label className="text-xs font-semibold">Размер мини-окна (можно задать заранее)</Label>
            <button
              type="button"
              onClick={resetCurrentStyleSize}
              className="text-muted-foreground hover:text-foreground text-[11px] underline"
            >
              По умолчанию ({currentDefault.width}×{currentDefault.height})
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            {SIZE_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => applyPresetFactor(preset.factor)}
                className="border-border bg-background/60 hover:bg-secondary/50 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors"
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">Ширина</span>
              <span className="text-foreground font-mono font-semibold">{currentSize.width} px</span>
            </div>
            <input
              type="range"
              min={180}
              max={720}
              step={4}
              value={currentSize.width}
              onChange={(e) => saveStyleDimensions(Number(e.target.value), currentSize.height)}
              className="w-full cursor-pointer accent-yellow-400"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">Высота</span>
              <span className="text-foreground font-mono font-semibold">{currentSize.height} px</span>
            </div>
            <input
              type="range"
              min={72}
              max={560}
              step={4}
              value={currentSize.height}
              onChange={(e) => saveStyleDimensions(currentSize.width, Number(e.target.value))}
              className="w-full cursor-pointer accent-yellow-400"
            />
          </div>
        </div>

        {/* Прозрачность */}
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="pip-opacity-range" className="text-xs">
              Непрозрачность окна
            </Label>
            <span className="text-muted-foreground font-mono text-xs">{opacity}%</span>
          </div>
          <input
            id="pip-opacity-range"
            type="range"
            min={55}
            max={100}
            step={1}
            value={opacity}
            onChange={(e) => handleOpacityChange(Number(e.target.value))}
            className="w-full cursor-pointer accent-yellow-400"
          />
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void window.yandexMusicMod.resetPipPosition()}
          className="gap-2"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Вернуть мини-плеер в угол экрана
        </Button>

        <p className="text-muted-foreground text-xs">
          Кнопка мини-окошка находится в правом верхнем углу рядом со сворачиванием и крестиком: нажатие сразу прячет
          Яндекс Музыку в трей и оставляет мини-плеер, а обычный клик по мини-плееру возвращает основное окно обратно.
        </p>
      </div>
    </ExpandableCard>
  );
}
