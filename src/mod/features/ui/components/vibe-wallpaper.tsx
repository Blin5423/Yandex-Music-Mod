import { useEffect, useState } from "react";
import { ImagePlus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { ExpandableCard } from "@ui/components/ui/expandable-card";
import { Button } from "@ui/components/ui/button";
import { Label } from "@ui/components/ui/label";
import { Switch } from "@ui/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui/components/ui/select";

const DIM_OPTIONS = [
  { value: "0", label: "Без затемнения (0%)" },
  { value: "25", label: "Лёгкое (25%)" },
  { value: "45", label: "Среднее (45%)" },
  { value: "65", label: "Сильное (65%)" },
];

const BLUR_OPTIONS = [
  { value: "0", label: "Без размытия" },
  { value: "4", label: "Мягкое" },
  { value: "10", label: "Сильное" },
];

export function VibeWallpaper() {
  const [enabled, setEnabled] = useState(true);
  const [fileName, setFileName] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [dim, setDim] = useState("25");
  const [blur, setBlur] = useState("0");

  const loadState = async () => {
    const storedEnabled = await window.yandexMusicMod.getStorageValue("vibeWallpaper/enabled");
    setEnabled(storedEnabled === false ? false : true);

    const storedName = await window.yandexMusicMod.getStorageValue("vibeWallpaper/fileName");
    setFileName(typeof storedName === "string" && storedName ? storedName : null);

    const storedDim = await window.yandexMusicMod.getStorageValue("vibeWallpaper/dim");
    if (typeof storedDim === "number") setDim(String(storedDim));

    const storedBlur = await window.yandexMusicMod.getStorageValue("vibeWallpaper/blur");
    if (typeof storedBlur === "number") setBlur(String(storedBlur));

    const dataUrl = await window.yandexMusicMod.getVibeWallpaperDataUrl();
    setPreviewUrl(dataUrl);
  };

  useEffect(() => {
    void loadState();
  }, []);

  const handleSelectImage = async () => {
    const res = await window.yandexMusicMod.selectVibeWallpaper();
    if (res.success) {
      await loadState();
      toast.success("Обои Моей волны обновлены", {
        description: res.fileName,
      });
    } else if (res.error) {
      toast.error("Не удалось выбрать картинку", {
        description: res.error,
      });
    }
  };

  const handleClearImage = async () => {
    const res = await window.yandexMusicMod.clearVibeWallpaper();
    if (res.success) {
      setFileName(null);
      setPreviewUrl(null);
      toast.success("Возвращён стандартный фон Моей волны");
    }
  };

  return (
    <ExpandableCard title="Обои Моей волны">
      <div className="flex flex-col gap-4 px-3 pt-2">
        <div className="flex items-center gap-3">
          <Switch
            id="vibe-wallpaper-toggle"
            checked={enabled}
            onCheckedChange={(next) => {
              setEnabled(next);
              window.yandexMusicMod.setStorageValue("vibeWallpaper/enabled", next);
            }}
          />
          <Label htmlFor="vibe-wallpaper-toggle" className="cursor-pointer">
            Заменить фон на главном экране Моей волны
          </Label>
        </div>

        {previewUrl && (
          <div className="relative h-28 w-full overflow-hidden rounded-md border border-border">
            <img src={previewUrl} alt="Превью обоев" className="h-full w-full object-cover" />
            <div className="absolute inset-x-0 bottom-0 bg-black/60 px-2.5 py-1 text-xs text-white truncate">
              {fileName || "Выбранное изображение"}
            </div>
          </div>
        )}

        <div className="flex gap-2">
          <Button variant="default" className="flex-1 gap-2" onClick={handleSelectImage}>
            <ImagePlus className="h-4 w-4" />
            {previewUrl ? "Сменить картинку" : "Выбрать картинку"}
          </Button>

          {previewUrl && (
            <Button variant="outline" size="icon" onClick={handleClearImage} aria-label="Сбросить обои">
              <Trash2 className="h-4 w-4 text-destructive" />
            </Button>
          )}
        </div>

        <div className="flex items-center justify-between gap-4">
          <span className="text-sm text-foreground shrink-0">Затемнение</span>
          <Select
            value={dim}
            onValueChange={(val) => {
              setDim(val);
              window.yandexMusicMod.setStorageValue("vibeWallpaper/dim", Number(val));
            }}
          >
            <SelectTrigger className="w-full text-foreground">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DIM_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center justify-between gap-4">
          <span className="text-sm text-foreground shrink-0">Размытие</span>
          <Select
            value={blur}
            onValueChange={(val) => {
              setBlur(val);
              window.yandexMusicMod.setStorageValue("vibeWallpaper/blur", Number(val));
            }}
          >
            <SelectTrigger className="w-full text-foreground">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {BLUR_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
    </ExpandableCard>
  );
}
