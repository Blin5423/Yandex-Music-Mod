# Yandex Music Mod - taskbar geometry & native Z-order / hit-region guard.
# IMPORTANT: Keep this file strictly ASCII so Windows PowerShell 5.1 parses it
# identically regardless of BOM or system codepage.

param(
    [int]$ParentPid = 0,
    [long]$PanelHwnd = 0,
    [int]$CollapsedDip = 170,
    [int]$ExpandedDip = 314
)

$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Threading;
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

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT
    {
        public int X;
        public int Y;
    }

    [DllImport("kernel32.dll")]
    public static extern ulong GetTickCount64();

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindow(string className, string windowName);

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr childAfter, string className, string windowName);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

    [DllImport("user32.dll")]
    public static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll")]
    public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

    [DllImport("user32.dll")]
    public static extern bool GetCursorPos(out POINT lpPoint);

    [DllImport("user32.dll")]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

    [DllImport("user32.dll")]
    public static extern int SetWindowRgn(IntPtr hWnd, IntPtr hRgn, bool bRedraw);

    [DllImport("gdi32.dll")]
    public static extern IntPtr CreateRectRgn(int x1, int y1, int x2, int y2);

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

    private static Thread _guardThread;
    private static volatile bool _running;
    private static readonly object _stdoutLock = new object();

    public static void WriteJsonLine(string json)
    {
        lock (_stdoutLock)
        {
            Console.WriteLine(json);
            Console.Out.Flush();
        }
    }

    private static bool IsCoveredByTaskbar(IntPtr panelHwnd, IntPtr trayHandle)
    {
        IntPtr cur = GetWindow(panelHwnd, 3); // GW_HWNDPREV
        int guard = 0;
        while (cur != IntPtr.Zero && guard < 160)
        {
            if (cur == trayHandle) return true;
            cur = GetWindow(cur, 3);
            guard++;
        }
        return false;
    }

    public static void StartFastGuard(long panelHwndVal, int collapsedDip, int expandedDip)
    {
        if (panelHwndVal <= 0 || _running) return;
        _running = true;

        IntPtr panelHwnd = new IntPtr(panelHwndVal);
        double ratio = (expandedDip > 0) ? ((double)collapsedDip / (double)expandedDip) : 0.54;

        _guardThread = new Thread(() =>
        {
            bool regionInitialized = false;
            bool isExpanded = false;
            int lastW = 0;
            int lastH = 0;
            ulong lastInsideTick = 0;
            ulong lastIpcRaiseTick = 0;

            const uint SWP_FLAGS = 0x0001 | 0x0002 | 0x0010 | 0x0400; // NOSIZE | NOMOVE | NOACTIVATE | NOSENDCHANGING
            IntPtr HWND_TOP = IntPtr.Zero;
            IntPtr HWND_TOPMOST = new IntPtr(-1);

            while (_running)
            {
                try
                {
                    if (IsWindow(panelHwnd) && IsWindowVisible(panelHwnd))
                    {
                        // 1. Instant Z-order restore above Shell_TrayWnd (< 12 ms, zero visible blink)
                        IntPtr tray = FindWindow("Shell_TrayWnd", null);
                        if (tray != IntPtr.Zero && IsCoveredByTaskbar(panelHwnd, tray))
                        {
                            SetWindowPos(panelHwnd, HWND_TOP, 0, 0, 0, 0, SWP_FLAGS);
                            SetWindowPos(panelHwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_FLAGS);

                            ulong nowRaise = GetTickCount64();
                            if (IsCoveredByTaskbar(panelHwnd, tray) && (nowRaise - lastIpcRaiseTick >= 350))
                            {
                                lastIpcRaiseTick = nowRaise;
                                WriteJsonLine("{\"action\":\"raise\"}");
                            }
                        }

                        // 2. Hit-test region (SetWindowRgn) without ever resizing or moving the window
                        RECT r;
                        if (GetWindowRect(panelHwnd, out r))
                        {
                            int w = r.Right - r.Left;
                            int h = r.Bottom - r.Top;
                            if (w > 20 && h > 10)
                            {
                                int collapsedPx = Math.Min(w, (int)Math.Round(w * ratio) + 2);
                                int leftCut = Math.Max(0, w - collapsedPx);

                                if (!regionInitialized || w != lastW || h != lastH)
                                {
                                    lastW = w;
                                    lastH = h;
                                    regionInitialized = true;
                                    if (!isExpanded)
                                    {
                                        IntPtr rgn = CreateRectRgn(leftCut, 0, w, h);
                                        SetWindowRgn(panelHwnd, rgn, false);
                                    }
                                }

                                POINT pt;
                                if (GetCursorPos(out pt))
                                {
                                    ulong now = GetTickCount64();
                                    if (!isExpanded)
                                    {
                                        bool overCollapsed =
                                            pt.X >= (r.Left + leftCut - 2) &&
                                            pt.X <= (r.Right + 2) &&
                                            pt.Y >= (r.Top - 2) &&
                                            pt.Y <= (r.Bottom + 2);

                                        if (overCollapsed)
                                        {
                                            isExpanded = true;
                                            lastInsideTick = now;
                                            SetWindowRgn(panelHwnd, IntPtr.Zero, false);
                                        }
                                    }
                                    else
                                    {
                                        bool overExpanded =
                                            pt.X >= (r.Left - 4) &&
                                            pt.X <= (r.Right + 4) &&
                                            pt.Y >= (r.Top - 4) &&
                                            pt.Y <= (r.Bottom + 4);

                                        if (overExpanded)
                                        {
                                            lastInsideTick = now;
                                        }
                                        else if (now - lastInsideTick >= 280)
                                        {
                                            isExpanded = false;
                                            WriteJsonLine("{\"action\":\"collapse\"}");
                                            IntPtr rgn = CreateRectRgn(leftCut, 0, w, h);
                                            SetWindowRgn(panelHwnd, rgn, false);
                                        }
                                    }
                                }
                            }
                        }
                    }
                    else
                    {
                        regionInitialized = false;
                        isExpanded = false;
                    }
                }
                catch
                {
                    // keep guard thread alive on transient WinAPI errors
                }

                Thread.Sleep(12);
            }
        });

        _guardThread.IsBackground = true;
        _guardThread.Start();
    }
}
"@ -Language CSharp

$null = [YmmTaskbarNative]::SetProcessDpiAwarenessContext([IntPtr](-4))

if ($PanelHwnd -gt 0) {
    [YmmTaskbarNative]::StartFastGuard($PanelHwnd, $CollapsedDip, $ExpandedDip)
}

function Get-WindowClassName([IntPtr]$hWnd) {
    if ($hWnd -eq [IntPtr]::Zero) { return '' }
    $builder = New-Object System.Text.StringBuilder 256
    $null = [YmmTaskbarNative]::GetClassName($hWnd, $builder, $builder.Capacity)
    return $builder.ToString()
}

# Windows 11 shell classes (including Tray overflow, Calendar, Quick Settings, Start, Search)
# that must NEVER hide the music panel as if a fullscreen game were running.
$script:ShellClasses = @(
    'Progman',
    'WorkerW',
    'Shell_TrayWnd',
    'Shell_SecondaryTrayWnd',
    'MultitaskingViewFrame',
    'ForegroundStaging',
    'Windows.UI.Core.CoreWindow',
    'XamlExplorerHostIslandWindow',
    'TopLevelWindowForOverflowXamlIsland',
    'Windows.UI.Input.InputSite.WindowClass',
    'Shell_InputSwitchTopLevelWindow',
    'ControlCenterWindow'
)

$script:ShellProcesses = @(
    'explorer',
    'ShellExperienceHost',
    'StartMenuExperienceHost',
    'SearchHost',
    'SearchApp',
    'Widgets',
    'TextInputHost'
)

# Localized substrings for "Show hidden icons" button name built from Unicode code points (pure ASCII script):
# hidden | \u0441\u043A\u0440\u044B\u0442 (skryt) | versteck | masqu | ocult | \u043F\u0440\u0438\u0445\u043E\u0432 (prykhov) | ukryt | verborgen
$script:ChevronNameRegex = '(?i)hidden|\u0441\u043A\u0440\u044B\u0442|versteck|masqu|ocult|\u043F\u0440\u0438\u0445\u043E\u0432|ukryt|verborgen'

function Test-FullscreenBlocked {
    # Do NOT block on QUNS_BUSY (2) because Windows 11 reports QUNS_BUSY for Calendar / Notification Center!
    # Block only on: 1 = QUNS_NOT_PRESENT (locked/off), 3 = QUNS_RUNNING_D3D_FULL_SCREEN, 4 = QUNS_PRESENTATION_MODE
    $state = 0
    $hr = [YmmTaskbarNative]::SHQueryUserNotificationState([ref]$state)
    if ($hr -eq 0 -and ($state -eq 1 -or $state -eq 3 -or $state -eq 4)) { return $true }

    $foreground = [YmmTaskbarNative]::GetForegroundWindow()
    if ($foreground -eq [IntPtr]::Zero) { return $false }
    if ($PanelHwnd -gt 0 -and $foreground -eq [IntPtr]$PanelHwnd) { return $false }

    $className = Get-WindowClassName $foreground
    if ($script:ShellClasses -contains $className) { return $false }

    [uint32]$fgPid = 0
    $null = [YmmTaskbarNative]::GetWindowThreadProcessId($foreground, [ref]$fgPid)
    if ($fgPid -gt 0) {
        $fgProc = Get-Process -Id $fgPid -ErrorAction SilentlyContinue
        if ($null -ne $fgProc -and ($script:ShellProcesses -contains $fgProc.ProcessName)) {
            return $false
        }
    }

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

                if ($info.Name -match $script:ChevronNameRegex) {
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

$lastKey = ''
$tick = 0
$cachedChevronLeft = $null
$lastTrayTop = $null
$lastTrayHeight = $null
$trayRect = New-Object YmmTaskbarNative+RECT

while ($true) {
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
            [YmmTaskbarNative]::WriteJsonLine($line)
        }
    } else {
        if ($lastKey -ne 'hidden') {
            $lastKey = 'hidden'
            $cachedChevronLeft = $null
            [YmmTaskbarNative]::WriteJsonLine('{"visible":false}')
        }
    }

    Start-Sleep -Milliseconds 600
}
