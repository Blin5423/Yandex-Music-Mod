import { useEffect, useState } from "react";

import { ExpandableCard } from "@ui/components/ui/expandable-card";
import { Label } from "@ui/components/ui/label";
import { Switch } from "@ui/components/ui/switch";

export function TaskbarControls() {
  const [taskbarControlsEnabled, setTaskbarControlsEnabled] = useState(true);
  const [equalizerEnabled, setEqualizerEnabled] = useState(true);

  useEffect(() => {
    (async () => {
      setEqualizerEnabled(
        (await window.yandexMusicMod.getStorageValue("taskbarControls/equalizerEnabled")) !== false,
      );
      setTaskbarControlsEnabled(
        (await window.yandexMusicMod.getStorageValue("taskbarControls/enabled")) === false ? false : true,
      );
    })();
  }, []);

  return (
    <ExpandableCard title="Панель управления в трее">
      <div className="flex flex-col gap-5 px-3 pt-2">
        <div className="flex items-center gap-3">
          <Switch
            id="taskbar-controls-toggle"
            checked={taskbarControlsEnabled}
            onCheckedChange={(enabled) => {
              setTaskbarControlsEnabled(enabled);
              window.yandexMusicMod.setStorageValue("taskbarControls/enabled", enabled);
            }}
          />
          <Label htmlFor="taskbar-controls-toggle" className="cursor-pointer">
            Мини-панель управления музыкой на панели задач
          </Label>
        </div>

        <div className="flex items-center gap-3">
          <Switch
            id="taskbar-equalizer-toggle"
            checked={equalizerEnabled}
            onCheckedChange={(enabled) => {
              setEqualizerEnabled(enabled);
              window.yandexMusicMod.setStorageValue("taskbarControls/equalizerEnabled", enabled);
            }}
          />
          <Label htmlFor="taskbar-equalizer-toggle" className="cursor-pointer">
            Полупрозрачный эквалайзер на фоне панели
          </Label>
        </div>
        <p className="text-muted-foreground text-sm">
          Анимированные полоски по всей ширине панели во время воспроизведения. Цвет автоматически адаптируется под
          палитру обложки каждого трека. Изменение применяется сразу.
        </p>

        <p className="text-muted-foreground text-sm">
          Компактная панель с обложкой трека и кнопками управления появляется на панели задач Windows 11 слева от
          стрелочки скрытых значков. При наведении панель плавно раздвигается и показывает название трека и
          исполнителя, клик по обложке разворачивает окно музыки, клик по динамику выключает звук музыки, а колесо
          мыши меняет громкость с шагом 5%.
        </p>
      </div>
    </ExpandableCard>
  );
}
