$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class Diag {
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hWnd, ref POINT point);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT point);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder name, int maxCount);
    [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int index);
    [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hWnd, uint cmd);
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
}
"@

[void][Diag]::SetProcessDpiAwarenessContext([IntPtr](-4))

function ClassOf([IntPtr]$h) {
    if ($h -eq [IntPtr]::Zero) { return "<zero>" }
    $sb = New-Object System.Text.StringBuilder 256
    [void][Diag]::GetClassName($h, $sb, $sb.Capacity)
    return $sb.ToString()
}

$logPath = Join-Path (Split-Path -Parent $PSScriptRoot) ".preview\clicktest.log"
Remove-Item $logPath -Force -ErrorAction SilentlyContinue
$projectRoot = Split-Path -Parent $PSScriptRoot
$electron = Join-Path $env:APPDATA "npm\node_modules\electron\dist\electron.exe"
$cmdLine = 'set ELECTRON_RUN_AS_NODE=&& "' + $electron + '" "' + (Join-Path $projectRoot "scripts\panel-click-test.cjs") + '" > "' + $logPath + '" 2>&1'
$harness = Start-Process -FilePath "cmd.exe" -ArgumentList "/c", $cmdLine -PassThru -WindowStyle Hidden

$deadline = (Get-Date).AddSeconds(25)
while ((Get-Date) -lt $deadline) {
    if ((Test-Path $logPath) -and ((Get-Content $logPath -Raw -ErrorAction SilentlyContinue) -match "READY ")) { break }
    Start-Sleep -Milliseconds 150
}
Start-Sleep -Milliseconds 800

$text = Get-Content $logPath -Raw
$panelHwnd = [IntPtr][int64]([regex]::Match($text, "HWND_PANEL (\d+)").Groups[1].Value)
Write-Output ("panel hwnd = {0} class={1}" -f $panelHwnd, (ClassOf $panelHwnd))

$r = New-Object Diag+RECT
[void][Diag]::GetWindowRect($panelHwnd, [ref]$r)
$c = New-Object Diag+RECT
[void][Diag]::GetClientRect($panelHwnd, [ref]$c)
$o = New-Object Diag+POINT
[void][Diag]::ClientToScreen($panelHwnd, [ref]$o)
Write-Output ("window rect = {0},{1} {2}x{3}" -f $r.Left, $r.Top, ($r.Right-$r.Left), ($r.Bottom-$r.Top))
Write-Output ("client rect = {0},{1} {2}x{3}" -f $o.X, $o.Y, ($c.Right-$c.Left), ($c.Bottom-$c.Top))

$ex = [Diag]::GetWindowLong($panelHwnd, -20)
$style = [Diag]::GetWindowLong($panelHwnd, -16)
Write-Output ("exstyle=0x{0:X8} style=0x{1:X8}" -f $ex, $style)
Write-Output ("  WS_EX_TOPMOST=0x8 -> {0}" -f (($ex -band 0x8) -ne 0))
Write-Output ("  WS_EX_TOOLWINDOW=0x80 -> {0}" -f (($ex -band 0x80) -ne 0))
Write-Output ("  WS_EX_LAYERED=0x80000 -> {0}" -f (($ex -band 0x80000) -ne 0))
Write-Output ("  WS_EX_NOACTIVATE=0x8000000 -> {0}" -f (($ex -band 0x8000000) -ne 0))

Write-Output ""
Write-Output "hit test along y = panel center:"
$y = [int](($r.Top + $r.Bottom) / 2)
for ($x = $r.Left; $x -lt $r.Right; $x += 10) {
    $p = New-Object Diag+POINT
    $p.X = $x
    $p.Y = $y
    $hit = [Diag]::WindowFromPoint($p)
    $root = [Diag]::GetAncestor($hit, 2)
    $mark = if ($root -eq $panelHwnd) { "PANEL" } else { (ClassOf $root) }
    Write-Output ("  x={0} -> {1} (hwnd {2})" -f $x, $mark, $root)
}

Write-Output ""
Write-Output "topmost windows of our harness (by class Chrome_WidgetWin_1):"
$found = New-Object System.Collections.ArrayList
$callback = [Diag+EnumWindowsProc]{
    param($hWnd, $lParam)
    if ([Diag]::IsWindowVisible($hWnd)) {
        $cls = ClassOf $hWnd
        if ($cls -eq "Chrome_WidgetWin_1") {
            $rect = New-Object Diag+RECT
            [void][Diag]::GetWindowRect($hWnd, [ref]$rect)
            $exs = [Diag]::GetWindowLong($hWnd, -20)
            [void]$found.Add(("hwnd={0} rect={1},{2} {3}x{4} topmost={5} tool={6}" -f $hWnd, $rect.Left, $rect.Top, ($rect.Right-$rect.Left), ($rect.Bottom-$rect.Top), (($exs -band 0x8) -ne 0), (($exs -band 0x80) -ne 0)))
        }
    }
    return $true
}
[void][Diag]::EnumWindows($callback, [IntPtr]::Zero)
$found | ForEach-Object { Write-Output ("  " + $_) }

Write-Output ""
Write-Output "screenshot:"
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap 320, 90
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen(($r.Left - 30), ($r.Top - 20), 0, 0, (New-Object System.Drawing.Size 320, 90))
$g.Dispose()
$bmp.Save((Join-Path $projectRoot ".preview\diag-panel.png"), [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Output "  saved .preview\diag-panel.png"

Set-Content -Path (Join-Path $projectRoot ".preview\clicktest-control.json") -Value '{"cmd":"quit"}' -Encoding ASCII
Start-Sleep -Milliseconds 800
Get-Process | Where-Object { $_.ProcessName -eq "electron" } | Stop-Process -Force -ErrorAction SilentlyContinue
Stop-Process -Id $harness.Id -Force -ErrorAction SilentlyContinue
