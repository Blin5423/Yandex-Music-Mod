import { useEffect, useState } from "react";

import { ExpandableCard } from "@ui/components/ui/expandable-card";
import { Label } from "@ui/components/ui/label";
import { Switch } from "@ui/components/ui/switch";

export function TaskbarControls() {
  const [taskbarControlsEnabled, setTaskbarControlsEnabled] = useState(true);

  useEffect(() => {
    (async () => {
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

        <p className="text-muted-foreground text-sm">
          Компактная панель с кнопками «предыдущий трек», «пауза/воспроизведение», «следующий трек» и «звук»
          появляется на панели задач Windows 11 слева от кнопки скрытых значков. Клик по кнопке звука выключает
          звук только Яндекс Музыки, а колесо мыши на ней меняет громкость с шагом 5%. Переключатель применяется
          сразу, перезапуск не нужен.
        </p>
      </div>
    </ExpandableCard>
  );
}
