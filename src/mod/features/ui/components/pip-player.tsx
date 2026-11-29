import { useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";

import { ExpandableCard } from "@ui/components/ui/expandable-card";
import { Button } from "@ui/components/ui/button";
import { Label } from "@ui/components/ui/label";
import { Switch } from "@ui/components/ui/switch";

export type PipStyleId = "glass" | "poster" | "island" | "lyrics" | "glow";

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

export function PipPlayerSettings() {
  const [enabled, setEnabled] = useState(false);
  const [style, setStyle] = useState<PipStyleId>("glass");
  const [opacity, setOpacity] = useState(94);

  useEffect(() => {
    (async () => {
      const storedEnabled = await window.yandexMusicMod.getStorageValue("pipPlayer/enabled");
      setEnabled(storedEnabled === true);

      const storedStyle = await window.yandexMusicMod.getStorageValue("pipPlayer/style");
      if (storedStyle && PIP_STYLES.some((s) => s.id === storedStyle)) {
        setStyle(storedStyle as PipStyleId);
      }

      const storedOpacity = await window.yandexMusicMod.getStorageValue("pipPlayer/opacity");
      if (typeof storedOpacity === "number" && Number.isFinite(storedOpacity)) {
        setOpacity(storedOpacity);
      }
    })();

    const unsub = window.yandexMusicMod.onStorageChanged((key: string, value: any) => {
      if (key === "pipPlayer/enabled") setEnabled(value === true);
      if (key === "pipPlayer/style" && value) setStyle(value as PipStyleId);
      if (key === "pipPlayer/opacity" && typeof value === "number") setOpacity(value);
    });
    return () => {
      if (typeof unsub === "function") unsub();
    };
  }, []);

  const handleToggle = (next: boolean) => {
    setEnabled(next);
    window.yandexMusicMod.setStorageValue("pipPlayer/enabled", next);
  };

  const handleSelectStyle = (nextStyle: PipStyleId) => {
    setStyle(nextStyle);
    window.yandexMusicMod.setStorageValue("pipPlayer/style", nextStyle);
    if (!enabled) {
      setEnabled(true);
      window.yandexMusicMod.setStorageValue("pipPlayer/enabled", true);
    }
  };

  const handleOpacityChange = (nextOpacity: number) => {
    setOpacity(nextOpacity);
    window.yandexMusicMod.setStorageValue("pipPlayer/opacity", nextOpacity);
  };

  return (
    <ExpandableCard title="Мини-плеер поверх окон (PiP)">
      <div className="flex flex-col gap-4 px-3 pt-2">
        <div className="flex items-center gap-3">
          <Switch id="pip-player-toggle" checked={enabled} onCheckedChange={handleToggle} />
          <Label htmlFor="pip-player-toggle" className="cursor-pointer">
            Показывать плавающий мини-плеер поверх всех окон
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
          Мини-плеер можно свободно перетаскивать мышкой в любое место экрана, крутить на нём колёсико для изменения
          громкости музыки и перематывать трек кликом по полоске. Быстрая кнопка включения также находится рядом с
          кнопкой «Меню мода».
        </p>
      </div>
    </ExpandableCard>
  );
}
