# Live check of auto-raise: force Shell_TrayWnd above the mini-panel, then verify
# the mod raises the panel back (real Z-order check) and clicks/wheel still work.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify-zorder-live.ps1

$ErrorActionPreference = "Stop"

Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class Z {
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr l);
    [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, IntPtr e);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string w);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, IntPtr extra);
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);

    public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    public const uint MOUSEEVENTF_LEFTUP = 0x0004;
    public const uint MOUSEEVENTF_WHEEL = 0x0800;
    public const uint GA_ROOT = 2;
}
"@

[void][Z]::SetProcessDpiAwarenessContext([IntPtr](-4))

$projectRoot = Split-Path -Parent $PSScriptRoot
$previewDir = Join-Path $projectRoot ".preview"
$logPath = Join-Path $previewDir "zorder-live.log"
$appExe = (Get-ChildItem (Join-Path $projectRoot ".versions\5.129.0\mod\dist\win-unpacked") -Filter "*.exe" |
    Where-Object { $_.Name -notlike "Uninstall*" } | Select-Object -First 1).FullName
$electron = Join-Path $env:APPDATA "npm\node_modules\electron\dist\electron.exe"
New-Item -ItemType Directory -Force -Path $previewDir | Out-Null

function Get-AppProcs {
    $roots = @((Join-Path $projectRoot ".versions\5.129.0\mod\dist\win-unpacked"), "$env:LOCALAPPDATA\Programs\YandexMusicMod")
    $list = New-Object System.Collections.ArrayList
    foreach ($proc in (Get-Process)) {
        try {
            $p = $proc.Path
            if (-not $p) { continue }
            foreach ($root in $roots) { if ($root -and $p.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { [void]$list.Add($proc); break } }
        } catch { }
    }
    return $list
}

function Get-LogText {
    if (-not (Test-Path $logPath)) { return "" }
    $t = Get-Content $logPath -Raw -ErrorAction SilentlyContinue
    if ($null -eq $t) { return "" }
    return [string]$t
}

function Wait-Log([string]$pattern, [int]$ms = 40000) {
    $deadline = (Get-Date).AddMilliseconds($ms)
    while ((Get-Date) -lt $deadline) {
        if ([regex]::IsMatch((Get-LogText), $pattern)) { return $true }
        Start-Sleep -Milliseconds 200
    }
    return $false
}

function Find-ByTitle([string]$prefix, [int]$minW = 0, [int]$maxW = 99999) {
    $script:fw = [IntPtr]::Zero
    $cb = [Z+EnumWindowsProc]{
        param($h, $l)
        $t = New-Object System.Text.StringBuilder 256
        [void][Z]::GetWindowText($h, $t, $t.Capacity)
        if ($t.ToString().StartsWith($prefix)) {
            $r = New-Object Z+RECT
            [void][Z]::GetClientRect($h, [ref]$r)
            $w = $r.Right - $r.Left
            if ($w -ge $minW -and $w -le $maxW) { $script:fw = $h; return $false }
        }
        return $true
    }
    [void][Z]::EnumWindows($cb, [IntPtr]::Zero)
    return $script:fw
}

function Get-ClientArea([IntPtr]$h) {
    $c = New-Object Z+RECT
    if (-not [Z]::GetClientRect($h, [ref]$c)) { return $null }
    $o = New-Object Z+POINT
    if (-not [Z]::ClientToScreen($h, [ref]$o)) { return $null }
    return @{ X = $o.X; Y = $o.Y; W = ($c.Right - $c.Left); H = ($c.Bottom - $c.Top) }
}

function Get-ButtonCenter([IntPtr]$h, [int]$i) {
    $a = Get-ClientArea $h
    if ($null -eq $a) { return $null }
    $scale = $a.W / 134.0
    $pad = [int][Math]::Round(4 * $scale)
    $cell = ($a.W - 2 * $pad) / 4.0
    return @{ X = [int][Math]::Round($a.X + $pad + $cell * ($i + 0.5)); Y = [int][Math]::Round($a.Y + $a.H / 2.0) }
}

function Test-OnPanel([IntPtr]$h, [int]$x, [int]$y) {
    $p = New-Object Z+POINT
    $p.X = $x
    $p.Y = $y
    $hit = [Z]::WindowFromPoint($p)
    if ($hit -eq [IntPtr]::Zero) { return $false }
    return (([Z]::GetAncestor($hit, [Z]::GA_ROOT)) -eq $h)
}

# 1. закрыть запущенные копии и стартовать собранное приложение
Get-AppProcs | ForEach-Object { try { $_.CloseMainWindow() | Out-Null } catch { } }
Start-Sleep -Seconds 2
Get-AppProcs | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
Get-Process electron -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 2

Remove-Item $logPath -Force -ErrorAction SilentlyContinue
$cmdLine = 'set ELECTRON_RUN_AS_NODE=&& "' + $appExe + '" > "' + $logPath + '" 2>&1'
$launcher = Start-Process cmd.exe -ArgumentList "/c", $cmdLine -PassThru -WindowStyle Hidden

# 2. обычное окно в фокус, чтобы полноэкранное видео не скрывало панель
$helperCmd = 'set ELECTRON_RUN_AS_NODE=&& "' + $electron + '" "' + (Join-Path $projectRoot "scripts\focus-helper.cjs") + '" 240000'
Start-Process cmd.exe -ArgumentList "/c", $helperCmd -WindowStyle Hidden | Out-Null
Start-Sleep -Seconds 4
$helper = Find-ByTitle "ymm-focus-helper"
if ($helper -ne [IntPtr]::Zero) {
    [Z]::keybd_event(0x12, 0, 0, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 60
    [void][Z]::SetForegroundWindow($helper)
    Start-Sleep -Milliseconds 60
    [Z]::keybd_event(0x12, 0, 2, [IntPtr]::Zero)
}
if (-not (Wait-Log "\[TaskbarControls\] started" 45000)) { Write-Output "FAIL: app did not start"; exit 1 }

$panel = [IntPtr]::Zero
$deadline = (Get-Date).AddSeconds(30)
while ((Get-Date) -lt $deadline -and $panel -eq [IntPtr]::Zero) {
    $panel = Find-ByTitle "Yandex Music Mod" 150 200
    if ($panel -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 300 }
}
if ($panel -eq [IntPtr]::Zero) { Write-Output "FAIL: panel window not found"; exit 1 }
$area = Get-ClientArea $panel
Write-Output ("Panel hwnd={0} client={1},{2} {3}x{4}" -f $panel, $area.X, $area.Y, $area.W, $area.H)

$volume = Get-ButtonCenter $panel 3
$panelAboveBefore = Test-OnPanel $panel $volume.X $volume.Y
Write-Output ("Panel above taskbar initially: {0}" -f $panelAboveBefore)

# 3. принудительно поднимаем Shell_TrayWnd выше мини-панели
$tray = [Z]::FindWindow("Shell_TrayWnd", $null)
[void][Z]::SetWindowPos($tray, [IntPtr]::Zero, 0, 0, 0, 0, 0x0001 -bor 0x0002 -bor 0x0010)
Start-Sleep -Milliseconds 400
$coveredImmediately = -not (Test-OnPanel $panel $volume.X $volume.Y)
Write-Output ("Panel covered right after taskbar raise: {0}" -f $coveredImmediately)

# 4. ждём авто-подъём панели (трекер -> main -> applyTopmost)
$raised = $false
$deadline = (Get-Date).AddSeconds(6)
while ((Get-Date) -lt $deadline) {
    if (Test-OnPanel $panel $volume.X $volume.Y) { $raised = $true; break }
    Start-Sleep -Milliseconds 200
}
Write-Output ("Panel auto-raised back above taskbar: {0}" -f $raised)

# скриншот области панели задач
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap 420, 90
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen(($area.X - 30), ($area.Y - 25), 0, 0, (New-Object System.Drawing.Size 420, 90))
$g.Dispose()
$bmp.Save((Join-Path $previewDir "zorder-after-raise.png"), [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()

# 5. реальные клики по всем 4 кнопкам + колесо
function Invoke-Click([int]$x, [int]$y) {
    if (-not (Test-OnPanel $panel $x $y)) { Start-Sleep -Milliseconds 250; if (-not (Test-OnPanel $panel $x $y)) { return $false } }
    [void][Z]::SetCursorPos($x, $y)
    Start-Sleep -Milliseconds 40
    [Z]::mouse_event([Z]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 40
    [Z]::mouse_event([Z]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 160
    return $true
}

$cmdBefore = ([regex]::Matches((Get-LogText), "\[TaskbarControls\] panel command:")).Count
$clicked = 0
for ($i = 0; $i -lt 4; $i++) {
    $c = Get-ButtonCenter $panel $i
    if (Invoke-Click $c.X $c.Y) { $clicked++ }
}
Start-Sleep -Milliseconds 600
$cmdAfter = ([regex]::Matches((Get-LogText), "\[TaskbarControls\] panel command:")).Count
$clicksOk = ($clicked -eq 4) -and (($cmdAfter - $cmdBefore) -eq 4)
Write-Output ("Clicks after auto-raise: clicked={0}/4 commands={1}/4 => {2}" -f $clicked, ($cmdAfter - $cmdBefore), $(if ($clicksOk) { "PASS" } else { "FAIL" }))

$setVolumeBefore = ([regex]::Matches((Get-LogText), "panel command: setVolume")).Count
$vc = Get-ButtonCenter $panel 3
if (Test-OnPanel $panel $vc.X $vc.Y) {
    [void][Z]::SetCursorPos($vc.X, $vc.Y)
    Start-Sleep -Milliseconds 150
    [Z]::mouse_event([Z]::MOUSEEVENTF_WHEEL, 0, 0, 120, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 700
}
$setVolumeAfter = ([regex]::Matches((Get-LogText), "panel command: setVolume")).Count
$popup = [IntPtr]::Zero
$deadline = (Get-Date).AddSeconds(3)
while ((Get-Date) -lt $deadline -and $popup -eq [IntPtr]::Zero) {
    $popup = Find-ByTitle "Yandex Music Mod" 250 400
    if ($popup -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 200 }
}
$wheelOk = ($setVolumeAfter -gt $setVolumeBefore) -and ($popup -ne [IntPtr]::Zero)
Write-Output ("Wheel after auto-raise: setVolume+={0} popup={1} => {2}" -f ($setVolumeAfter - $setVolumeBefore), ($popup -ne [IntPtr]::Zero), $(if ($wheelOk) { "PASS" } else { "FAIL" }))

# 6. завершение
Get-AppProcs | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 2
Get-AppProcs | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
Get-Process electron -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
Stop-Process -Id $launcher.Id -Force -ErrorAction SilentlyContinue

Write-Output ""
Write-Output "=============================================="
if ($coveredImmediately -and $raised -and $clicksOk -and $wheelOk) {
    Write-Output "Z-ORDER LIVE RESULT: PASS (panel auto-raised, clicks and wheel work)"
} else {
    Write-Output ("Z-ORDER LIVE RESULT: FAIL (covered={0} raised={1} clicks={2} wheel={3})" -f $coveredImmediately, $raised, $clicksOk, $wheelOk)
    exit 1
}
Write-Output "screenshot: .preview\zorder-after-raise.png"
Write-Output "log: $logPath"
