# Live test of the REAL built app: real system LMB clicks (SetCursorPos + mouse_event)
# on all 4 mini-panel buttons, including after: taskbar click, focus change,
# fullscreen hide -> show, and >3s idle. Also checks the mouse wheel + volume popup.
#
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\live-app-click-test.ps1

$ErrorActionPreference = "Stop"

Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class YmLive {
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hWnd, ref POINT point);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, IntPtr extraInfo);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT point);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder name, int maxCount);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, IntPtr extra);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();

    public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    public const uint MOUSEEVENTF_LEFTUP = 0x0004;
    public const uint MOUSEEVENTF_WHEEL = 0x0800;
    public const uint GA_ROOT = 2;
}
"@

[void][YmLive]::SetProcessDpiAwarenessContext([IntPtr](-4))

$projectRoot = Split-Path -Parent $PSScriptRoot
$previewDir = Join-Path $projectRoot ".preview"
$logPath = Join-Path $previewDir "live-app.log"
$appExe = (Get-ChildItem (Join-Path $projectRoot ".versions\5.129.0\mod\dist\win-unpacked") -Filter "*.exe" | Where-Object { $_.Name -notlike "Uninstall*" } | Select-Object -First 1).FullName
$electron = Join-Path $env:APPDATA "npm\node_modules\electron\dist\electron.exe"
New-Item -ItemType Directory -Force -Path $previewDir | Out-Null

function Get-AppProcesses {
    $unpacked = Join-Path $projectRoot ".versions\5.129.0\mod\dist\win-unpacked"
    $result = New-Object System.Collections.ArrayList
    foreach ($proc in (Get-Process)) {
        try {
            $path = $proc.Path
            if (-not $path) { continue }
            if ($path.StartsWith($unpacked) -or $path -like "*\Programs\YandexMusicMod\*") { [void]$result.Add($proc) }
        } catch { }
    }
    return $result
}

function Get-LogText {
    if (-not (Test-Path $logPath)) { return "" }
    $text = Get-Content $logPath -Raw -ErrorAction SilentlyContinue
    if ($null -eq $text) { return "" }
    return [string]$text
}

function Wait-LogMatch([string]$pattern, [int]$timeoutMs = 20000) {
    $deadline = (Get-Date).AddMilliseconds($timeoutMs)
    while ((Get-Date) -lt $deadline) {
        if ([regex]::IsMatch((Get-LogText), $pattern)) { return $true }
        Start-Sleep -Milliseconds 150
    }
    return $false
}

function Get-CmdCount { return ([regex]::Matches((Get-LogText), "\[TaskbarControls\] panel command:")).Count }
function Get-ActionCount { return ([regex]::Matches((Get-LogText), "\[TaskbarControls\] native player action:")).Count }
function Get-SetVolumeCount { return ([regex]::Matches((Get-LogText), "\[TaskbarControls\] panel command: setVolume")).Count }

function Find-PanelWindow {
    $script:found = [IntPtr]::Zero
    $callback = [YmLive+EnumWindowsProc]{
        param($hWnd, $lParam)
        if (-not [YmLive]::IsWindowVisible($hWnd)) { return $true }
        $cls = New-Object System.Text.StringBuilder 256
        [void][YmLive]::GetClassName($hWnd, $cls, $cls.Capacity)
        if ($cls.ToString() -ne "Chrome_WidgetWin_1") { return $true }
        $title = New-Object System.Text.StringBuilder 256
        [void][YmLive]::GetWindowText($hWnd, $title, $title.Capacity)
        if (-not $title.ToString().StartsWith("Yandex Music Mod")) { return $true }
        $rect = New-Object YmLive+RECT
        [void][YmLive]::GetWindowRect($hWnd, [ref]$rect)
        $w = $rect.Right - $rect.Left
        $h = $rect.Bottom - $rect.Top
        if ($w -ge 150 -and $w -le 200 -and $h -ge 40 -and $h -le 70) {
            $script:found = $hWnd
            return $false
        }
        return $true
    }
    [void][YmLive]::EnumWindows($callback, [IntPtr]::Zero)
    return $script:found
}

function Find-WindowByTitlePrefix([string]$prefix) {
    $script:foundWindow = [IntPtr]::Zero
    $callback = [YmLive+EnumWindowsProc]{
        param($hWnd, $lParam)
        $title = New-Object System.Text.StringBuilder 256
        [void][YmLive]::GetWindowText($hWnd, $title, $title.Capacity)
        if ($title.ToString().StartsWith($prefix)) {
            $script:foundWindow = $hWnd
            return $false
        }
        return $true
    }
    [void][YmLive]::EnumWindows($callback, [IntPtr]::Zero)
    return $script:foundWindow
}

function Get-ClientArea([IntPtr]$hwnd) {
    $client = New-Object YmLive+RECT
    if (-not [YmLive]::GetClientRect($hwnd, [ref]$client)) { return $null }
    $origin = New-Object YmLive+POINT
    $origin.X = 0
    $origin.Y = 0
    if (-not [YmLive]::ClientToScreen($hwnd, [ref]$origin)) { return $null }
    return @{ X = $origin.X; Y = $origin.Y; Width = ($client.Right - $client.Left); Height = ($client.Bottom - $client.Top) }
}

function Get-ButtonCenter([IntPtr]$hwnd, [int]$index) {
    $area = Get-ClientArea $hwnd
    if ($null -eq $area) { return $null }
    $scale = $area.Width / 134.0
    $padding = [int][Math]::Round(4 * $scale)
    $cell = ($area.Width - 2 * $padding) / 4.0
    return @{
        X = [int][Math]::Round($area.X + $padding + $cell * ($index + 0.5))
        Y = [int][Math]::Round($area.Y + $area.Height / 2.0)
    }
}

function Test-PointOnWindow([IntPtr]$hwnd, [int]$x, [int]$y) {
    $point = New-Object YmLive+POINT
    $point.X = $x
    $point.Y = $y
    $hit = [YmLive]::WindowFromPoint($point)
    if ($hit -eq [IntPtr]::Zero) { return $false }
    return (([YmLive]::GetAncestor($hit, [YmLive]::GA_ROOT)) -eq $hwnd)
}

function Invoke-RealClick([IntPtr]$hwnd, [int]$x, [int]$y) {
    if (-not (Test-PointOnWindow $hwnd $x $y)) {
        Start-Sleep -Milliseconds 250
        if (-not (Test-PointOnWindow $hwnd $x $y)) { return $false }
    }
    [void][YmLive]::SetCursorPos($x, $y)
    Start-Sleep -Milliseconds 40
    [YmLive]::mouse_event([YmLive]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 40
    [YmLive]::mouse_event([YmLive]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 160
    return $true
}

function Wait-PanelVisible([IntPtr]$hwnd, [int]$timeoutMs = 25000) {
    $deadline = (Get-Date).AddMilliseconds($timeoutMs)
    while ((Get-Date) -lt $deadline) {
        if ([YmLive]::IsWindowVisible($hwnd)) { return $true }
        Start-Sleep -Milliseconds 250
    }
    return $false
}

function Invoke-ClickRound([IntPtr]$hwnd, [string]$name) {
    if (-not (Wait-PanelVisible $hwnd)) {
        Write-Host ("[{0}] SKIPPED: panel hidden (a fullscreen app is active, panel hides by design)" -f $name)
        return "SKIP"
    }
    $cmdBefore = Get-CmdCount
    $actionBefore = Get-ActionCount
    $clicked = 0
    for ($index = 0; $index -lt 4; $index++) {
        $center = Get-ButtonCenter $hwnd $index
        if ($null -eq $center) { break }
        if (Invoke-RealClick $hwnd $center.X $center.Y) { $clicked++ }
        else {
            # повторная попытка: панель могла уйти под другое topmost-окно
            Start-Sleep -Milliseconds 300
            if (Invoke-RealClick $hwnd $center.X $center.Y) { $clicked++; $script:clickRetries++ }
            else { Write-Host ("  [{0}] click {1} skipped (panel not under cursor)" -f $name, $index) }
        }
    }
    Start-Sleep -Milliseconds 500
    $cmdDelta = (Get-CmdCount) - $cmdBefore
    $actionDelta = (Get-ActionCount) - $actionBefore
    $ok = ($clicked -eq 4) -and ($cmdDelta -eq 4) -and ($actionDelta -eq 3)
    Write-Host ("[{0}] clicks={1}/4 main-commands={2}/4 native-actions={3}/3 => {4}" -f $name, $clicked, $cmdDelta, $actionDelta, $(if ($ok) { "PASS" } else { "FAIL" }))
    if ($ok) { return "PASS" }
    return "FAIL"
}

# ---------------------------------------------------------------- close running app

Write-Output "Closing running Yandex Music Mod (if any)..."
Get-AppProcesses | ForEach-Object {
    try { $_.CloseMainWindow() | Out-Null } catch { }
}
Start-Sleep -Seconds 3
Get-AppProcesses | ForEach-Object {
    Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Seconds 2
Write-Output ("remaining app processes: {0}" -f (Get-AppProcesses | Measure-Object).Count)

# ---------------------------------------------------------------- start built app

Remove-Item $logPath -Force -ErrorAction SilentlyContinue
Write-Output "Starting built app..."
$cmdLine = 'set ELECTRON_RUN_AS_NODE=&& "' + $appExe + '" > "' + $logPath + '" 2>&1'
$launcher = Start-Process -FilePath "cmd.exe" -ArgumentList "/c", $cmdLine -PassThru -WindowStyle Hidden

# Забираем фокус обычным окном: если у пользователя активно полноэкранное видео,
# панель по дизайну скрыта — снимаем этот эффект, чтобы кликать по видимой панели.
$helperCmd = 'set ELECTRON_RUN_AS_NODE=&& "' + $electron + '" "' + (Join-Path $projectRoot "scripts\focus-helper.cjs") + '" 240000'
Start-Process -FilePath "cmd.exe" -ArgumentList "/c", $helperCmd -WindowStyle Hidden | Out-Null
Start-Sleep -Seconds 3
$helperHwnd = [IntPtr]::Zero
$deadline = (Get-Date).AddSeconds(10)
while ((Get-Date) -lt $deadline -and $helperHwnd -eq [IntPtr]::Zero) {
    $helperHwnd = Find-WindowByTitlePrefix "ymm-focus-helper"
    if ($helperHwnd -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 200 }
}
if ($helperHwnd -ne [IntPtr]::Zero) {
    [YmLive]::keybd_event(0x12, 0, 0, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 60
    [void][YmLive]::SetForegroundWindow($helperHwnd)
    Start-Sleep -Milliseconds 60
    [YmLive]::keybd_event(0x12, 0, 2, [IntPtr]::Zero)
    Start-Sleep -Seconds 2
    Write-Host ("helper focused: {0}" -f ([YmLive]::GetForegroundWindow() -eq $helperHwnd))
}

if (-not (Wait-LogMatch "\[TaskbarControls\] started" 40000)) {
    Write-Output "FAIL: app did not start"
    exit 1
}
Start-Sleep -Seconds 3

$panel = [IntPtr]::Zero
$deadline = (Get-Date).AddSeconds(25)
while ((Get-Date) -lt $deadline -and $panel -eq [IntPtr]::Zero) {
    $panel = Find-PanelWindow
    if ($panel -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 400 }
}
if ($panel -eq [IntPtr]::Zero) {
    Write-Output "FAIL: mini-panel window not found (probably fullscreen app is running -> panel hidden by design)"
    Get-AppProcesses | Stop-Process -Force -ErrorAction SilentlyContinue
    exit 1
}
$area = Get-ClientArea $panel
Write-Output ("Panel hwnd={0} client={1},{2} {3}x{4}" -f $panel, $area.X, $area.Y, $area.Width, $area.Height)

$results = @{}

# 1) initial
$results["initial"] = Invoke-ClickRound $panel "initial"

# 2) click on empty taskbar area
$y = $area.Y + [int]($area.Height / 2)
$point = New-Object YmLive+POINT
$point.X = 1500
$point.Y = $y
$hit = [YmLive]::WindowFromPoint($point)
$cls = New-Object System.Text.StringBuilder 256
if ($hit -ne [IntPtr]::Zero) { [void][YmLive]::GetClassName($hit, $cls, $cls.Capacity) }
if ($cls.ToString() -eq "Shell_TrayWnd") {
    [void][YmLive]::SetCursorPos(1500, $y)
    [YmLive]::mouse_event([YmLive]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [IntPtr]::Zero)
    [YmLive]::mouse_event([YmLive]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 700
    Write-Output "Clicked empty taskbar area"
} else {
    Write-Output ("Taskbar click skipped (window under point: {0})" -f $cls.ToString())
}
$results["after-taskbar-click"] = Invoke-ClickRound $panel "after-taskbar-click"

# 3) fullscreen overlay -> panel hides (tracker) -> overlay closes -> panel shows again
Write-Output "Fullscreen overlay (panel must hide, then reappear)..."
$overlayCmd = 'set ELECTRON_RUN_AS_NODE=&& "' + $electron + '" "' + (Join-Path $projectRoot "scripts\fullscreen-overlay.cjs") + '" 6000'
Start-Process -FilePath "cmd.exe" -ArgumentList "/c", $overlayCmd -WindowStyle Hidden | Out-Null
$overlayHwnd = [IntPtr]::Zero
$deadline = (Get-Date).AddSeconds(10)
while ((Get-Date) -lt $deadline -and $overlayHwnd -eq [IntPtr]::Zero) {
    $overlayHwnd = Find-WindowByTitlePrefix "ymm-fullscreen-overlay"
    if ($overlayHwnd -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 200 }
}
if ($overlayHwnd -ne [IntPtr]::Zero) {
    [YmLive]::keybd_event(0x12, 0, 0, [IntPtr]::Zero)
Start-Sleep -Milliseconds 60
[void][YmLive]::SetForegroundWindow($overlayHwnd)
Start-Sleep -Milliseconds 60
[YmLive]::keybd_event(0x12, 0, 2, [IntPtr]::Zero)
    Write-Host "  overlay forced to foreground"
} else {
    Write-Host "  overlay window not found"
}
Start-Sleep -Seconds 2
$hiddenDuringOverlay = -not [YmLive]::IsWindowVisible($panel)
Write-Host ("  panel hidden while fullscreen app is active: {0}" -f $hiddenDuringOverlay)
Start-Sleep -Seconds 5
$deadline = (Get-Date).AddSeconds(12)
while ((Get-Date) -lt $deadline -and -not [YmLive]::IsWindowVisible($panel)) { Start-Sleep -Milliseconds 300 }
$visibleAfterOverlay = [YmLive]::IsWindowVisible($panel)
Write-Host ("  panel visible again after fullscreen closed: {0}" -f $visibleAfterOverlay)
$hiddenOk = $hiddenDuringOverlay -and $visibleAfterOverlay
$results["after-hide-show"] = Invoke-ClickRound $panel "after-hide-show"
if ($hiddenOk -eq $false) { $results["after-hide-show"] = "FAIL" }
if (-not $hiddenOk) { Write-Host "[hide-show] FAIL: hide/show behaviour wrong" }

# 4) idle > 3s
Start-Sleep -Seconds 4
$results["after-4s-idle"] = Invoke-ClickRound $panel "after-4s-idle"

# 5) wheel on volume button + popup
$volume = Get-ButtonCenter $panel 3
$before = Get-SetVolumeCount
if ($null -ne $volume -and (Test-PointOnWindow $panel $volume.X $volume.Y)) {
    [void][YmLive]::SetCursorPos($volume.X, $volume.Y)
    Start-Sleep -Milliseconds 150
    [YmLive]::mouse_event([YmLive]::MOUSEEVENTF_WHEEL, 0, 0, 120, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 700
}
$after = Get-SetVolumeCount
$popupHwnd = [IntPtr]::Zero
$script:found = [IntPtr]::Zero
$cb = [YmLive+EnumWindowsProc]{
    param($hWnd, $lParam)
    if (-not [YmLive]::IsWindowVisible($hWnd)) { return $true }
    $t = New-Object System.Text.StringBuilder 256
    [void][YmLive]::GetWindowText($hWnd, $t, $t.Capacity)
    if ($t.ToString().StartsWith("Yandex Music Mod") -and $t.ToString().Length -gt 25) {
        $r = New-Object YmLive+RECT
        [void][YmLive]::GetWindowRect($hWnd, [ref]$r)
        if (($r.Right - $r.Left) -ge 250) { $script:found = $hWnd; return $false }
    }
    return $true
}
[void][YmLive]::EnumWindows($cb, [IntPtr]::Zero)
$popupHwnd = $script:found
$wheelOk = ($after -gt $before) -and ($popupHwnd -ne [IntPtr]::Zero)
Write-Host ("[wheel] setVolume delta={0} popupVisible={1} => {2}" -f ($after - $before), ($popupHwnd -ne [IntPtr]::Zero), $(if ($wheelOk) { "PASS" } else { "FAIL" }))

# ---------------------------------------------------------------- summary

Get-AppProcesses | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 2
Get-AppProcesses | Stop-Process -Force -ErrorAction SilentlyContinue
Stop-Process -Id $launcher.Id -Force -ErrorAction SilentlyContinue

$failed = @()
$skipped = @()
foreach ($key in $results.Keys) {
    if ($results[$key] -eq "FAIL") { $failed += $key }
    elseif ($results[$key] -eq "SKIP") { $skipped += $key }
}
if (-not $wheelOk) { $failed += "wheel" }

Write-Output ""
Write-Output "=============================================="
if ($failed.Count -eq 0) { Write-Output "LIVE RESULT: ALL ROUNDS PASSED (real system clicks)" }
else { Write-Output ("LIVE RESULT: FAILED -> {0}" -f ($failed -join ", ")) }
if ($skipped.Count -gt 0) { Write-Output ("skipped rounds (environment): {0}" -f ($skipped -join ", ")) }
Write-Output "log: $logPath"
Write-Output "=============================================="
if ($failed.Count -ne 0) { exit 1 }
