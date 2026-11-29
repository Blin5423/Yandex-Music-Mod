$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class W {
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
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);
    [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int index);
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
"@
[void][W]::SetProcessDpiAwarenessContext([IntPtr](-4))

function Cls([IntPtr]$h) { if ($h -eq [IntPtr]::Zero) { return "<zero>" }; $sb = New-Object System.Text.StringBuilder 256; [void][W]::GetClassName($h, $sb, $sb.Capacity); return $sb.ToString() }
function Txt([IntPtr]$h) { $sb = New-Object System.Text.StringBuilder 256; [void][W]::GetWindowText($h, $sb, $sb.Capacity); return $sb.ToString() }

$projectRoot = Split-Path -Parent $PSScriptRoot
$logPath = Join-Path (Join-Path $projectRoot ".preview") "diag2.log"
$exe = (Get-ChildItem (Join-Path $projectRoot ".versions\5.129.0\mod\dist\win-unpacked") -Filter "*.exe" | Where-Object { $_.Name -notlike "Uninstall*" } | Select-Object -First 1).FullName
$cmdLine = 'set ELECTRON_RUN_AS_NODE=&& "' + $exe + '" > "' + $logPath + '" 2>&1'
Start-Process -FilePath "cmd.exe" -ArgumentList "/c", $cmdLine -WindowStyle Hidden | Out-Null

Start-Sleep -Seconds 12

# найти панель
$script:panel = [IntPtr]::Zero
$cb = [W+EnumWindowsProc]{
    param($h, $l)
    if (-not [W]::IsWindowVisible($h)) { return $true }
    if ((Cls $h) -ne "Chrome_WidgetWin_1") { return $true }
    $t = Txt $h
    if (-not $t.StartsWith("Yandex Music Mod")) { return $true }
    $r = New-Object W+RECT
    [void][W]::GetWindowRect($h, [ref]$r)
    if ((($r.Right-$r.Left) -ge 150) -and (($r.Right-$r.Left) -le 200)) { $script:panel = $h; return $false }
    return $true
}
[void][W]::EnumWindows($cb, [IntPtr]::Zero)
Write-Output ("panel={0} title='{1}'" -f $script:panel, (Txt $script:panel))
if ($script:panel -eq [IntPtr]::Zero) { exit 1 }

$wr = New-Object W+RECT
[void][W]::GetWindowRect($script:panel, [ref]$wr)
Write-Output ("panel window rect: {0},{1} {2}x{3}" -f $wr.Left, $wr.Top, ($wr.Right-$wr.Left), ($wr.Bottom-$wr.Top))
$fg = [W]::GetForegroundWindow()
Write-Output ("foreground: hwnd={0} class={1} title='{2}'" -f $fg, (Cls $fg), (Txt $fg))

Write-Output "hit tests:"
for ($x = $wr.Left; $x -lt $wr.Right; $x += 12) {
    $p = New-Object W+POINT
    $p.X = $x
    $p.Y = [int](($wr.Top + $wr.Bottom) / 2)
    $hit = [W]::WindowFromPoint($p)
    $root = [W]::GetAncestor($hit, 2)
    $mark = if ($root -eq $script:panel) { "PANEL" } else { "$(Cls $root)  '$((Txt $root))'" }
    Write-Output ("  x={0} -> {1}" -f $x, $mark)
}

Write-Output "visible top-level windows intersecting panel rect:"
$cb2 = [W+EnumWindowsProc]{
    param($h, $l)
    if (-not [W]::IsWindowVisible($h)) { return $true }
    $r = New-Object W+RECT
    if (-not [W]::GetWindowRect($h, [ref]$r)) { return $true }
    if (($r.Right -lt $wr.Left) -or ($r.Left -gt $wr.Right) -or ($r.Bottom -lt $wr.Top) -or ($r.Top -gt $wr.Bottom)) { return $true }
    $ex = [W]::GetWindowLong($h, -20)
    Write-Output ("  hwnd={0} class={1} rect={2},{3} {4}x{5} topmost={6} title='{7}'" -f $h, (Cls $h), $r.Left, $r.Top, ($r.Right-$r.Left), ($r.Bottom-$r.Top), (($ex -band 0x8) -ne 0), (Txt $h))
    return $true
}
[void][W]::EnumWindows($cb2, [IntPtr]::Zero)

Get-Process | ForEach-Object { try { if ($_.Path -and $_.Path -like "*\.versions\5.129.0\*") { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue } } catch {} }
