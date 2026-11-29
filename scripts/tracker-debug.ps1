$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class YmmTaskbarNative {
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string className, string windowName);
    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr childAfter, string className, string windowName);
    [DllImport("user32.dll", SetLastError = true)] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder className, int maxCount);
    [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
    [DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int state);
}
"@
$null = [YmmTaskbarNative]::SetProcessDpiAwarenessContext([IntPtr](-4))

$tray = [YmmTaskbarNative]::FindWindow('Shell_TrayWnd', $null)
$rect = New-Object YmmTaskbarNative+RECT
$got = [YmmTaskbarNative]::GetWindowRect($tray, [ref]$rect)
"tray=$tray gotRect=$got visible=$([YmmTaskbarNative]::IsWindowVisible($tray)) rect=$($rect.Left),$($rect.Top),$($rect.Right),$($rect.Bottom)"
"screen=$([YmmTaskbarNative]::GetSystemMetrics(0))x$([YmmTaskbarNative]::GetSystemMetrics(1)) dpi=$([YmmTaskbarNative]::GetDpiForWindow($tray))"
$state = 0
$hr = [YmmTaskbarNative]::SHQueryUserNotificationState([ref]$state)
"notifState hr=$hr state=$state"
$fg = [YmmTaskbarNative]::GetForegroundWindow()
$sb = New-Object System.Text.StringBuilder 256
$null = [YmmTaskbarNative]::GetClassName($fg, $sb, $sb.Capacity)
$fgRect = New-Object YmmTaskbarNative+RECT
[void][YmmTaskbarNative]::GetWindowRect($fg, [ref]$fgRect)
"foreground=$fg class=$($sb.ToString()) rect=$($fgRect.Left),$($fgRect.Top),$($fgRect.Right),$($fgRect.Bottom)"

$el = [System.Windows.Automation.AutomationElement]::FromHandle($tray)
"uia el null? $($null -eq $el)"
$buttons = $el.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
"buttons count=$($buttons.Count)"
foreach ($b in $buttons) {
  try {
    $i = $b.Current
    if ($i.ClassName -like 'SystemTray.*') {
      "  btn id=$($i.AutomationId) cls=$($i.ClassName) type=$($i.ControlType.ProgrammaticName) name=$($i.Name -replace "\r?\n"," ") x=$([int]$i.BoundingRectangle.X) w=$([int]$i.BoundingRectangle.Width)"
    }
  } catch {}
}
