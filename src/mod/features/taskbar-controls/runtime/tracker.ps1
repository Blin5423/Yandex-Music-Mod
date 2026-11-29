# Yandex Music Mod - taskbar geometry tracker.
#
# Runs as a single long-living hidden process. Every ~600 ms it reports the
# physical screen coordinates of the Windows 11 taskbar and of the "show hidden
# icons" chevron button ("^"), so the Electron main process can place the music
# mini-panel right to the left of it.
#
# Output: one compact JSON object per line, only when something changed:
#   {"visible":true,"x":2101,"y":1380,"h":60,"dpi":120,"anchor":"chevron"}
#   {"visible":false}
#
# x/y/h/dpi are PHYSICAL pixels (the process is per-monitor DPI aware).
# Only ASCII characters are written to stdout.

param([int]$ParentPid = 0, [long]$PanelHwnd = 0)

$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class YmmTaskbarNative
{
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindow(string className, string windowName);

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr childAfter, string className, string windowName);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    // Навигация по Z-order: GW_HWNDPREV = 3 (окно выше в Z-order)
    [DllImport("user32.dll")]
    public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern int GetClassName(IntPtr hWnd, StringBuilder className, int maxCount);

    [DllImport("user32.dll")]
    public static extern uint GetDpiForWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll")]
    public static extern int GetSystemMetrics(int index);

    [DllImport("shell32.dll")]
    public static extern int SHQueryUserNotificationState(out int state);
}
"@ -Language CSharp

# Per-monitor DPI aware v2: WinAPI returns real physical pixels, and UI Automation
# returns the same coordinate space.
$null = [YmmTaskbarNative]::SetProcessDpiAwarenessContext([IntPtr](-4))

function Get-WindowClassName([IntPtr]$hWnd) {
    if ($hWnd -eq [IntPtr]::Zero) { return '' }
    $builder = New-Object System.Text.StringBuilder 256
    $null = [YmmTaskbarNative]::GetClassName($hWnd, $builder, $builder.Capacity)
    return $builder.ToString()
}

# Классы окон оболочки, которые не считаются полноэкранным приложением.
$script:ShellClasses = @(
    'Progman',
    'WorkerW',
    'Shell_TrayWnd',
    'Shell_SecondaryTrayWnd',
    'MultitaskingViewFrame',
    'ForegroundStaging',
    'Windows.UI.Core.CoreWindow'
)

function Test-FullscreenBlocked {
    # QUNS_BUSY = 2, QUNS_RUNNING_D3D_FULL_SCREEN = 3, QUNS_NOT_PRESENT = 1 (locked / screen off)
    $state = 0
    $hr = [YmmTaskbarNative]::SHQueryUserNotificationState([ref]$state)
    if ($hr -eq 0 -and ($state -eq 1 -or $state -eq 2 -or $state -eq 3)) { return $true }

    # Активное окно полностью перекрывает монитор вместе с панелью задач.
    $foreground = [YmmTaskbarNative]::GetForegroundWindow()
    if ($foreground -eq [IntPtr]::Zero) { return $false }

    $className = Get-WindowClassName $foreground
    if ($script:ShellClasses -contains $className) { return $false }

    $rect = New-Object YmmTaskbarNative+RECT
    if (-not [YmmTaskbarNative]::GetWindowRect($foreground, [ref]$rect)) { return $false }

    $screenWidth = [YmmTaskbarNative]::GetSystemMetrics(0)
    $screenHeight = [YmmTaskbarNative]::GetSystemMetrics(1)

    return ($rect.Left -le 0) -and ($rect.Top -le 0) -and ($rect.Right -ge $screenWidth) -and ($rect.Bottom -ge $screenHeight)
}

function Find-ChevronLeft([IntPtr]$trayHandle) {
    try {
        $trayElement = [System.Windows.Automation.AutomationElement]::FromHandle($trayHandle)
        if ($null -eq $trayElement) { return $null }

        $buttons = $trayElement.FindAll(
            [System.Windows.Automation.TreeScope]::Descendants,
            [System.Windows.Automation.Condition]::TrueCondition
        )

        $leftMost = $null

        foreach ($button in $buttons) {
            try {
                $info = $button.Current
                if ($info.ControlType -ne [System.Windows.Automation.ControlType]::Button) { continue }
                if ($info.ClassName -notlike 'SystemTray.*') { continue }

                $rect = $info.BoundingRectangle
                if ($rect.Width -le 0 -or $rect.Height -le 0) { continue }

                # "Показать скрытые значки" / "Show hidden icons" / localized variants
                if ($info.Name -match '(?i)hidden|скрыт|versteck|masqu|ocult|прихов|ukryt|verborgen') {
                    return [int]$rect.X
                }

                if ($null -eq $leftMost -or $rect.X -lt $leftMost) {
                    $leftMost = [int]$rect.X
                }
            } catch {
                continue
            }
        }

        return $leftMost
    } catch {
        return $null
    }
}

function Test-PanelCoveredByTaskbar([long]$panelHwnd, [IntPtr]$trayHandle) {
    # Идём вверх по Z-order от нашей панели: если раньше встретили Shell_TrayWnd,
    # значит панель задач реально рисуется поверх мини-панели.
    try {
        $current = [YmmTaskbarNative]::GetWindow([IntPtr]$panelHwnd, 3) # GW_HWNDPREV
        $guard = 0
        while ($current -ne [IntPtr]::Zero -and $guard -lt 128) {
            if ($current -eq $trayHandle) { return $true }
            $current = [YmmTaskbarNative]::GetWindow($current, 3)
            $guard++
        }
    } catch {
        return $false
    }
    return $false
}

$lastKey = ''
$tick = 0
$lastRaiseAt = [datetime]::MinValue
$cachedChevronLeft = $null
$lastTrayTop = $null
$lastTrayHeight = $null
$trayRect = New-Object YmmTaskbarNative+RECT

while ($true) {
    # Не остаёмся висеть, если приложение аварийно завершилось.
    if ($ParentPid -gt 0) {
        $parentProcess = Get-Process -Id $ParentPid -ErrorAction SilentlyContinue
        if ($null -eq $parentProcess) { break }
    }

    $tick++
    $visible = $false
    $trayHandle = [IntPtr]::Zero
    $anchorLeft = 0
    $anchorSource = 'none'
    $trayHeight = 0
    $dpi = 96

    try {
        $trayHandle = [YmmTaskbarNative]::FindWindow('Shell_TrayWnd', $null)

        if ($trayHandle -ne [IntPtr]::Zero -and [YmmTaskbarNative]::IsWindowVisible($trayHandle)) {
            if ([YmmTaskbarNative]::GetWindowRect($trayHandle, [ref]$trayRect)) {
                $trayWidth = $trayRect.Right - $trayRect.Left
                $trayHeight = $trayRect.Bottom - $trayRect.Top
                $screenWidth = [YmmTaskbarNative]::GetSystemMetrics(0)
                $screenHeight = [YmmTaskbarNative]::GetSystemMetrics(1)

                # Панель задач действительно на экране (не уехала за край при автоскрытии).
                $onScreen = (
                    ($trayWidth -gt 100) -and
                    ($trayHeight -ge 24) -and
                    ($trayHeight -le 200) -and
                    ($trayRect.Top -lt $screenHeight) -and
                    ($trayRect.Bottom -gt 0) -and
                    ($trayRect.Left -lt $screenWidth)
                )

                if ($onScreen -and -not (Test-FullscreenBlocked)) {
                    $visible = $true
                    $dpi = [YmmTaskbarNative]::GetDpiForWindow($trayHandle)

                    # UI Automation - дорогая операция, обновляем кэш не чаще раза в ~1.8 с,
                    # либо сразу, если панель задач сдвинулась/изменила размер.
                    $trayChanged = ($lastTrayTop -ne $trayRect.Top) -or ($lastTrayHeight -ne $trayHeight)
                    if ($trayChanged -or ($tick % 3) -eq 0 -or $null -eq $cachedChevronLeft) {
                        $found = Find-ChevronLeft $trayHandle
                        if ($null -ne $found) { $cachedChevronLeft = $found }
                    }

                    $lastTrayTop = $trayRect.Top
                    $lastTrayHeight = $trayHeight

                    if ($null -ne $cachedChevronLeft) {
                        $anchorLeft = [int]$cachedChevronLeft
                        $anchorSource = 'chevron'
                    } else {
                        # Fallback: левая граница области уведомлений (TrayNotifyWnd).
                        $notifyHandle = [YmmTaskbarNative]::FindWindowEx($trayHandle, [IntPtr]::Zero, 'TrayNotifyWnd', $null)
                        if ($notifyHandle -ne [IntPtr]::Zero) {
                            $notifyRect = New-Object YmmTaskbarNative+RECT
                            if ([YmmTaskbarNative]::GetWindowRect($notifyHandle, [ref]$notifyRect)) {
                                $anchorLeft = [int]$notifyRect.Left
                                $anchorSource = 'tray'
                            }
                        }

                        if ($anchorSource -eq 'none') {
                            $anchorLeft = [int]($trayRect.Right - [Math]::Round(260 * $dpi / 96))
                            $anchorSource = 'estimate'
                        }
                    }
                }
            }
        }
    } catch {
        $visible = $false
    }

    if ($visible) {
        $key = 'v|' + $anchorLeft + '|' + $trayRect.Top + '|' + $trayHeight + '|' + $dpi
        if ($key -ne $lastKey) {
            $lastKey = $key
            $line = '{"visible":true,"x":' + $anchorLeft + ',"y":' + $trayRect.Top + ',"h":' + $trayHeight + ',"dpi":' + $dpi + ',"anchor":"' + $anchorSource + '"}'
            [Console]::WriteLine($line)
            [Console]::Out.Flush()
        }

        # Панель задач поднялась выше мини-панели (открыли/закрыли трей "^" или
        # кликнули по Shell_TrayWnd) — просим main вернуть панель наверх.
        # Проверяем РЕАЛЬНЫЙ Z-order через GetWindow(GW_HWNDPREV), а не по таймеру.
        if ($PanelHwnd -gt 0 -and $trayHandle -ne [IntPtr]::Zero) {
            if (Test-PanelCoveredByTaskbar $PanelHwnd $trayHandle) {
                $now = Get-Date
                if (($now - $lastRaiseAt).TotalMilliseconds -ge 750) {
                    $lastRaiseAt = $now
                    [Console]::WriteLine('{"action":"raise"}')
                    [Console]::Out.Flush()
                }
            }
        }
    } else {
        if ($lastKey -ne 'hidden') {
            $lastKey = 'hidden'
            $cachedChevronLeft = $null
            [Console]::WriteLine('{"visible":false}')
            [Console]::Out.Flush()
        }
    }

    Start-Sleep -Milliseconds 600
}
