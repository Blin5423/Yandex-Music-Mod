# Live test of the taskbar mini-panel click handling with REAL system mouse input
# (SetCursorPos + mouse_event), not executeJavaScript.
#
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\panel-click-test.ps1

$ErrorActionPreference = "Stop"

Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class YmmInput
{
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT { public int X; public int Y; }

    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hWnd, ref POINT point);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, IntPtr extraInfo);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT point);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder name, int maxCount);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    public const uint MOUSEEVENTF_LEFTUP = 0x0004;
    public const uint MOUSEEVENTF_WHEEL = 0x0800;
    public const uint GA_ROOT = 2;
}
"@

$projectRoot = Split-Path -Parent $PSScriptRoot
$previewDir = Join-Path $projectRoot ".preview"
$logPath = Join-Path $previewDir "clicktest.log"
$controlPath = Join-Path $previewDir "clicktest-control.json"
$electron = Join-Path $env:APPDATA "npm\node_modules\electron\dist\electron.exe"

New-Item -ItemType Directory -Force -Path $previewDir | Out-Null
Remove-Item $logPath -Force -ErrorAction SilentlyContinue
Set-Content -Path $controlPath -Value '{"cmd":"none"}' -Encoding ASCII

# ---------------------------------------------------------------- helpers

function Get-LogText {
    if (-not (Test-Path $logPath)) { return "" }
    try {
        $text = Get-Content $logPath -Raw -ErrorAction Stop
        if ($null -eq $text) { return "" }
        return [string]$text
    } catch { return "" }
}

function Wait-LogMatch([string]$pattern, [int]$timeoutMs = 15000) {
    $deadline = (Get-Date).AddMilliseconds($timeoutMs)
    while ((Get-Date) -lt $deadline) {
        $text = Get-LogText
        $m = [regex]::Match($text, $pattern)
        if ($m.Success) { return $m }
        Start-Sleep -Milliseconds 100
    }
    return $null
}

function Get-CmdCount {
    return ([regex]::Matches((Get-LogText), "\[PANELTEST\] CMD ")).Count
}

function Get-SetVolumeCount {
    return ([regex]::Matches((Get-LogText), '"type":"setVolume"')).Count
}

function Set-Control([string]$command) {
    Set-Content -Path $controlPath -Value ("{`"cmd`":`"$command`"}") -Encoding ASCII
}

function Get-PanelRect([IntPtr]$hwnd) {
    $rect = New-Object YmmInput+RECT
    if (-not [YmmInput]::GetWindowRect($hwnd, [ref]$rect)) { return $null }
    return $rect
}

function Get-WindowClassAt([int]$x, [int]$y) {
    $point = New-Object YmmInput+POINT
    $point.X = $x
    $point.Y = $y
    $hit = [YmmInput]::WindowFromPoint($point)
    if ($hit -eq [IntPtr]::Zero) { return "<none>" }
    $name = New-Object System.Text.StringBuilder 256
    [void][YmmInput]::GetClassName($hit, $name, $name.Capacity)
    return $name.ToString()
}

function Get-ForegroundClass {
    $fg = [YmmInput]::GetForegroundWindow()
    if ($fg -eq [IntPtr]::Zero) { return "<none>" }
    $name = New-Object System.Text.StringBuilder 256
    [void][YmmInput]::GetClassName($fg, $name, $name.Capacity)
    return $name.ToString()
}

function Test-PointOnWindow([IntPtr]$hwnd, [int]$x, [int]$y) {
    $point = New-Object YmmInput+POINT
    $point.X = $x
    $point.Y = $y
    $hit = [YmmInput]::WindowFromPoint($point)
    if ($hit -eq [IntPtr]::Zero) { return $false }
    $root = [YmmInput]::GetAncestor($hit, [YmmInput]::GA_ROOT)
    return (($hit -eq $hwnd) -or ($root -eq $hwnd))
}

function Get-HitInfo([int]$x, [int]$y) {
    $point = New-Object YmmInput+POINT
    $point.X = $x
    $point.Y = $y
    $hit = [YmmInput]::WindowFromPoint($point)
    if ($hit -eq [IntPtr]::Zero) { return "none" }
    $name = New-Object System.Text.StringBuilder 256
    [void][YmmInput]::GetClassName($hit, $name, $name.Capacity)
    $root = [YmmInput]::GetAncestor($hit, [YmmInput]::GA_ROOT)
    return ("hwnd={0} root={1} class={2}" -f $hit, $root, $name.ToString())
}

function Request-Raise {
    Set-Control "raise"
    Start-Sleep -Milliseconds 250
}

function Invoke-RealClick([IntPtr]$hwnd, [int]$x, [int]$y) {
    if (-not (Test-PointOnWindow $hwnd $x $y)) {
        # Панель могла уйти под другое topmost-окно (например, полноэкранное видео).
        # В реальном приложении она поднимается по blur/показу — делаем то же и повторяем.
        Request-Raise
        if (-not (Test-PointOnWindow $hwnd $x $y)) {
            return $false
        }
        $script:raiseRetries++
    }
    [void][YmmInput]::SetCursorPos($x, $y)
    Start-Sleep -Milliseconds 40
    [YmmInput]::mouse_event([YmmInput]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 40
    [YmmInput]::mouse_event([YmmInput]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 140
    return $true
}

function Get-PanelClientArea([IntPtr]$hwnd) {
    $client = New-Object YmmInput+RECT
    if (-not [YmmInput]::GetClientRect($hwnd, [ref]$client)) { return $null }
    $origin = New-Object YmmInput+POINT
    $origin.X = 0
    $origin.Y = 0
    if (-not [YmmInput]::ClientToScreen($hwnd, [ref]$origin)) { return $null }
    return @{
        X = $origin.X
        Y = $origin.Y
        Width = ($client.Right - $client.Left)
        Height = ($client.Bottom - $client.Top)
    }
}

function Get-ButtonCenter([IntPtr]$hwnd, [int]$index, [double]$scale) {
    $area = Get-PanelClientArea $hwnd
    if ($null -eq $area) { return $null }
    $padding = [int][Math]::Round(4 * $scale)   # 1px рамка + 3px padding капсулы
    $cell = ($area.Width - 2 * $padding) / 4.0
    $x = [int][Math]::Round($area.X + $padding + $cell * ($index + 0.5))
    $y = [int][Math]::Round($area.Y + $area.Height / 2.0)
    return @{ X = $x; Y = $y }
}

function Invoke-ClickRound([IntPtr]$hwnd, [double]$scale, [string]$name) {
    $before = Get-CmdCount
    $clicked = 0
    Write-Host ("  [{0}] foreground={1}" -f $name, (Get-ForegroundClass))
    for ($index = 0; $index -lt 4; $index++) {
        $center = Get-ButtonCenter $hwnd $index $scale
        if ($null -eq $center) { break }
        if ($index -eq 0) {
            $area = Get-PanelClientArea $hwnd
            Write-Host ("  [{0}] panel={1} client={2},{3} {4}x{5} hit0={6}" -f $name, $hwnd, $area.X, $area.Y, $area.Width, $area.Height, (Get-HitInfo $center.X $center.Y))
        }
        if (Invoke-RealClick $hwnd $center.X $center.Y) {
            $clicked++
        } else {
            Write-Host ("  [{0}] click {1} SKIPPED at {2},{3}; window there = {4}" -f $name, $index, $center.X, $center.Y, (Get-WindowClassAt $center.X $center.Y))
        }
    }
    Start-Sleep -Milliseconds 400
    $after = Get-CmdCount
    $delta = $after - $before
    $ok = ($clicked -eq 4) -and ($delta -eq 4)
    Write-Host ("[{0}] clicked={1}/4 commands={2}/4 => {3}" -f $name, $clicked, $delta, $(if ($ok) { "PASS" } else { "FAIL" }))
    return $ok
}

function Get-Scale([IntPtr]$hwnd) {
    # Клиентская область панели — 134x38 DIP, значит масштаб = ширина / 134.
    $area = Get-PanelClientArea $hwnd
    if ($null -eq $area) { return 1.0 }
    return ($area.Width / 134.0)
}

# ---------------------------------------------------------------- start harness

Write-Output "Starting panel harness..."
$cmdLine = 'set ELECTRON_RUN_AS_NODE=&& "' + $electron + '" "' + (Join-Path $projectRoot "scripts\panel-click-test.cjs") + '" > "' + $logPath + '" 2>&1'
$harness = Start-Process -FilePath "cmd.exe" -ArgumentList "/c", $cmdLine -PassThru -WindowStyle Hidden

$ready = Wait-LogMatch "READY " 25000
if (-not $ready) {
    Write-Output "FAIL: harness did not start"
    Get-Process | Where-Object { $_.ProcessName -eq "electron" } | Stop-Process -Force -ErrorAction SilentlyContinue
    Stop-Process -Id $harness.Id -Force -ErrorAction SilentlyContinue
    exit 1
}

$panelMatch = [regex]::Match((Get-LogText), "HWND_PANEL (\d+)")
if (-not $panelMatch.Success) {
    Write-Output "FAIL: panel hwnd not reported"
    exit 1
}
$panelHwnd = [IntPtr][int64]$panelMatch.Groups[1].Value
$popupMatch = [regex]::Match((Get-LogText), "HWND_POPUP (\d+)")
$popupHwnd = [IntPtr]::Zero
if ($popupMatch.Success) { $popupHwnd = [IntPtr][int64]$popupMatch.Groups[1].Value }

# Работаем в физических пикселях: без этого GetWindowRect/SetCursorPos
# используют разные системы координат (DPI-виртуализация).
[void][YmmInput]::SetProcessDpiAwarenessContext([IntPtr](-4))

$scale = Get-Scale $panelHwnd
$rect = Get-PanelRect $panelHwnd
Write-Output ("Panel hwnd={0} rect={1},{2} {3}x{4} scale={5}" -f $panelHwnd, $rect.Left, $rect.Top, ($rect.Right - $rect.Left), ($rect.Bottom - $rect.Top), $scale)

$script:raiseRetries = 0
$results = @{}
Start-Sleep -Milliseconds 500

# 1) сразу после запуска
$results["initial"] = Invoke-ClickRound $panelHwnd $scale "initial"

# 2) клик по пустому месту панели задач (если она видима)
$taskbarPointX = 1500
$taskbarPointY = $rect.Top + 30
$point = New-Object YmmInput+POINT
$point.X = $taskbarPointX
$point.Y = $taskbarPointY
$hit = [YmmInput]::WindowFromPoint($point)
$className = New-Object System.Text.StringBuilder 256
if ($hit -ne [IntPtr]::Zero) { [void][YmmInput]::GetClassName($hit, $className, $className.Capacity) }
if ($className.ToString() -eq "Shell_TrayWnd") {
    [void][YmmInput]::SetCursorPos($taskbarPointX, $taskbarPointY)
    [YmmInput]::mouse_event([YmmInput]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [IntPtr]::Zero)
    [YmmInput]::mouse_event([YmmInput]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 600
    Write-Output "Clicked empty taskbar area (focus moved to Shell_TrayWnd)"
} else {
    Write-Output ("Taskbar click skipped: window under cursor is '{0}'" -f $className.ToString())
}
$results["after-taskbar-click"] = Invoke-ClickRound $panelHwnd $scale "after-taskbar-click"

# 3) фокус на другом окне
Set-Control "focus"
[void](Wait-LogMatch "FOCUS_RETURNED" 12000)
Start-Sleep -Milliseconds 300
$results["after-focus-change"] = Invoke-ClickRound $panelHwnd $scale "after-focus-change"

# 4) hide() -> showInactive()
Set-Control "hide"
[void](Wait-LogMatch "HIDDEN" 5000)
Start-Sleep -Milliseconds 500
Set-Control "show"
[void](Wait-LogMatch "SHOWN" 5000)
Start-Sleep -Milliseconds 400
$results["after-hide-show"] = Invoke-ClickRound $panelHwnd $scale "after-hide-show"

# 5) пауза > 3 секунд (проверяем, что нет фонового таймера, ломающего ввод)
Start-Sleep -Seconds 4
$results["after-4s-idle"] = Invoke-ClickRound $panelHwnd $scale "after-4s-idle"

# 6) колесо мыши по кнопке звука + всплывающее окно громкости
$volumeCenter = Get-ButtonCenter $panelHwnd 3 $scale
$setVolumeBefore = Get-SetVolumeCount
if ($null -ne $volumeCenter -and (Test-PointOnWindow $panelHwnd $volumeCenter.X $volumeCenter.Y)) {
    [void][YmmInput]::SetCursorPos($volumeCenter.X, $volumeCenter.Y)
    Start-Sleep -Milliseconds 120
    [YmmInput]::mouse_event([YmmInput]::MOUSEEVENTF_WHEEL, 0, 0, 120, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 500
}
$setVolumeAfter = Get-SetVolumeCount
$popupVisible = ($popupHwnd -ne [IntPtr]::Zero) -and [YmmInput]::IsWindowVisible($popupHwnd)
$wheelOk = ($setVolumeAfter -gt $setVolumeBefore) -and $popupVisible
Write-Output ("[wheel] setVolume commands delta={0} popupVisible={1} => {2}" -f ($setVolumeAfter - $setVolumeBefore), $popupVisible, $(if ($wheelOk) { "PASS" } else { "FAIL" }))

# ---------------------------------------------------------------- summary

Set-Control "quit"
Start-Sleep -Milliseconds 1200
Get-Process | Where-Object { $_.ProcessName -eq "electron" } | Stop-Process -Force -ErrorAction SilentlyContinue
Stop-Process -Id $harness.Id -Force -ErrorAction SilentlyContinue

$failed = @()
foreach ($key in $results.Keys) { if (-not $results[$key]) { $failed += $key } }
if (-not $wheelOk) { $failed += "wheel" }

Write-Output ""
Write-Output "=============================================="
if ($failed.Count -eq 0) {
    Write-Output "RESULT: ALL CLICK ROUNDS PASSED"
} else {
    Write-Output ("RESULT: FAILED -> {0}" -f ($failed -join ", "))
}
Write-Output ("raise retries: {0}" -f $script:raiseRetries)
Write-Output "log: $logPath"
Write-Output "=============================================="
if ($failed.Count -ne 0) { exit 1 }
