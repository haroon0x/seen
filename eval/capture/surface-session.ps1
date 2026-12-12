# One evaluated surface, one browser window, one bounded raw-journal run.
# Called by the corpus capture driver (src/eval/corpus-capture.ts) through
# powershell.exe. ASCII only, PowerShell 5.1 compatible.
#
# The browser window is launched without activation, restored without
# activation, and moved off the visible desktop. The journal then captures that
# window by handle. Nothing is ever brought to the foreground, so a capture
# session does not steal focus or read the desktop user's foreground window.
# (A truly headless Chromium has no OS window and no UI Automation tree, so the
# agent could not see it; an off-screen window is the headless equivalent that
# keeps the real UIA path intact.)
#
# Privacy guards live in capture.ps1: only windows whose process name and
# title match the allowlists are ever walked, and only URLs whose host matches
# the URL allowlist are journaled. This wrapper additionally passes an eval-only
# agent config so a live install's blacklists cannot change the run.

[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$BrowserExe,
    [Parameter(Mandatory = $true)][string]$BrowserName,
    [Parameter(Mandatory = $true)][string]$Url,
    [Parameter(Mandatory = $true)][string]$Marker,
    [Parameter(Mandatory = $true)][string]$JournalDir,
    [Parameter(Mandatory = $true)][string]$ProfileDir,
    [Parameter(Mandatory = $true)][string]$AgentDir,
    [int]$Frames = 10,
    [int]$IntervalSec = 3,
    [int]$MaxNodes = 400,
    [int]$MaxChars = 40000,
    [int]$WaitSec = 25,
    [string]$LaunchMode = 'offscreen',
    [string[]]$UrlFilter = @('localhost', '127.0.0.1')
)

$ErrorActionPreference = 'Stop'

$libraryPath = Join-Path $AgentDir 'lib.ps1'
$capturePath = Join-Path $AgentDir 'capture.ps1'
if (-not (Test-Path -LiteralPath $libraryPath) -or -not (Test-Path -LiteralPath $capturePath)) {
    [Console]::Out.WriteLine('{"ok":false,"reason":"agent_scripts_missing"}')
    exit 4
}
. $libraryPath

if (-not ('SeenEval.Win' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

namespace SeenEval {
    public static class Win {
        public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        public struct STARTUPINFO {
            public int cb;
            public string lpReserved;
            public string lpDesktop;
            public string lpTitle;
            public int dwX;
            public int dwY;
            public int dwXSize;
            public int dwYSize;
            public int dwXCountChars;
            public int dwYCountChars;
            public int dwFillAttribute;
            public int dwFlags;
            public short wShowWindow;
            public short cbReserved2;
            public IntPtr lpReserved2;
            public IntPtr hStdInput;
            public IntPtr hStdOutput;
            public IntPtr hStdError;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct PROCESS_INFORMATION {
            public IntPtr hProcess;
            public IntPtr hThread;
            public int dwProcessId;
            public int dwThreadId;
        }

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        public static extern bool CreateProcess(string lpApplicationName, string lpCommandLine,
            IntPtr lpProcessAttributes, IntPtr lpThreadAttributes, bool bInheritHandles,
            uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory,
            ref STARTUPINFO lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);

        [DllImport("kernel32.dll")]
        public static extern bool CloseHandle(IntPtr handle);

        [DllImport("user32.dll")]
        public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int x, int y, int cx, int cy, uint flags);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);

        [DllImport("user32.dll")]
        public static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool SetForegroundWindow(IntPtr hWnd);

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

        public static int StartNoActivate(string exe, string args) {
            STARTUPINFO si = new STARTUPINFO();
            si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
            si.dwFlags = 0x00000001; // STARTF_USESHOWWINDOW
            si.wShowWindow = 7;      // SW_SHOWMINNOACTIVE
            PROCESS_INFORMATION pi = new PROCESS_INFORMATION();
            string commandLine = "\"" + exe + "\" " + args;
            bool ok = CreateProcess(exe, commandLine, IntPtr.Zero, IntPtr.Zero, false,
                0x00000200, IntPtr.Zero, null, ref si, out pi);
            if (!ok) return -1;
            CloseHandle(pi.hProcess);
            CloseHandle(pi.hThread);
            return pi.dwProcessId;
        }

        public static IntPtr[] FindVisibleWindowsContainingTitle(string part) {
            System.Collections.Generic.List<IntPtr> found = new System.Collections.Generic.List<IntPtr>();
            EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
                if (!IsWindowVisible(hWnd)) return true;
                StringBuilder sb = new StringBuilder(1024);
                GetWindowText(hWnd, sb, 1024);
                if (sb.Length > 0 && sb.ToString().IndexOf(part, StringComparison.OrdinalIgnoreCase) >= 0) found.Add(hWnd);
                return true;
            }, IntPtr.Zero);
            return found.ToArray();
        }
    }
}
'@
}

function Get-SeenWindowTitle {
    param([IntPtr]$Handle)
    $buffer = New-Object System.Text.StringBuilder 2048
    [void][SeenEval.Win]::GetWindowText($Handle, $buffer, 2048)
    return $buffer.ToString()
}

function Find-SeenMarkerWindow {
    param([string]$TitlePart)
    try {
        $handles = [SeenEval.Win]::FindVisibleWindowsContainingTitle($TitlePart)
        if ($null -eq $handles -or $handles.Length -eq 0) { return [IntPtr]::Zero }
        return [IntPtr]$handles[0]
    } catch {
        return [IntPtr]::Zero
    }
}

function Move-SeenWindowOffscreen {
    param([IntPtr]$Handle)
    if ($Handle -eq [IntPtr]::Zero) { return $false }
    try {
        if ([SeenEval.Win]::IsIconic($Handle)) {
            [void][SeenEval.Win]::ShowWindow($Handle, 4) # SW_SHOWNOACTIVATE
        }
        # SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW
        $flags = 0x0004 -bor 0x0010 -bor 0x0040
        [void][SeenEval.Win]::SetWindowPos($Handle, [IntPtr]::Zero, -24000, 40, 1280, 900, $flags)
        Start-Sleep -Milliseconds 250
        $rect = New-Object SeenEval.Win+RECT
        if ([SeenEval.Win]::GetWindowRect($Handle, [ref]$rect)) {
            if ($rect.Left -gt -20000) {
                # Chromium sometimes clamps to the visible desktop; try once
                # more after it has created its compositor surface.
                [void][SeenEval.Win]::SetWindowPos($Handle, [IntPtr]::Zero, -24000, 40, 1280, 900, $flags)
            }
        }
        return $true
    } catch {
        return $false
    }
}

function Stop-SeenProfileProcesses {
    param([string]$Profile, [string]$Name)
    $needle = $Profile
    $stopped = 0
    try {
        $procs = Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object {
            $_.Name -and
            $_.Name.IndexOf($Name + '.exe', [System.StringComparison]::OrdinalIgnoreCase) -ge 0 -and
            $_.CommandLine -and
            $_.CommandLine.IndexOf($needle, [System.StringComparison]::OrdinalIgnoreCase) -ge 0
        }
        foreach ($p in $procs) {
            try {
                Stop-Process -Id ([int]$p.ProcessId) -Force -ErrorAction Stop
                $stopped++
            } catch { }
        }
    } catch { }
    return $stopped
}

function Get-SeenJournalLineCount {
    param([string]$Dir)
    $file = Join-Path $Dir 'raw-frames.jsonl'
    if (-not [System.IO.File]::Exists($file)) { return 0 }
    $count = 0
    $reader = [System.IO.File]::OpenText($file)
    try {
        while ($null -ne $reader.ReadLine()) { $count++ }
    } finally {
        $reader.Close()
    }
    return $count
}

function Quote-SeenArgument {
    param([string]$Value)
    return '"' + ($Value -replace '"', '\"') + '"'
}

$result = [pscustomobject][ordered]@{
    ok                = $false
    reason            = 'not_started'
    launchMode        = $LaunchMode
    browser           = $BrowserName
    marker            = $Marker
    framesRequested   = $Frames
    journaled         = 0
    attempts          = 0
    windowFound       = $false
    windowOffscreen   = $false
    windowIsForeground = $false
    refocusFailures   = 0
    launchPid         = 0
    profileDir        = $ProfileDir
    foregroundChecks  = 0
}

$launchPid = 0
$offscreenApplied = $false
$windowHandle = [IntPtr]::Zero

try {
    if ([System.IO.Directory]::Exists($ProfileDir)) {
        try { Remove-Item -LiteralPath $ProfileDir -Recurse -Force } catch { }
    }
    [void][System.IO.Directory]::CreateDirectory($ProfileDir)
    [void][System.IO.Directory]::CreateDirectory($JournalDir)

    $browserArgList = @(
        ('--user-data-dir=' + $ProfileDir),
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-sync',
        '--disable-extensions',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-features=msEdgeFirstRunExperience,BraveWelcome,Translate',
        '--force-renderer-accessibility',
        '--disable-backgrounding-occluded-windows',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--window-size=1280,900',
        '--new-window',
        $Url
    )
    $browserArgs = ($browserArgList | ForEach-Object { Quote-SeenArgument ([string]$_) }) -join ' '

    $usedNoActivate = $false
    if ($LaunchMode -eq 'offscreen') {
        try {
            $launchPid = [SeenEval.Win]::StartNoActivate($BrowserExe, $browserArgs)
            $usedNoActivate = ($launchPid -gt 0)
        } catch {
            $launchPid = -1
        }
    }
    $result.launchPid = $launchPid
    if (-not $usedNoActivate) {
        # Fallback for hosts where CreateProcess is blocked: the window may
        # activate once, then is moved off-screen immediately.
        $result.launchMode = 'fallback_start_process'
        $launched = Start-Process -FilePath $BrowserExe -ArgumentList $browserArgList -PassThru
        $launchPid = $launched.Id
        $result.launchPid = $launchPid
    }

    $serverConfig = Join-Path $ProfileDir 'agent-eval.json'
    $serverConfigBody = '{"endpoint":"http://127.0.0.1:1","token":"","intervalSec":8,"clipboard":false,"maxChars":40000,"blacklistApps":["Seen","Koi","Goldfish"],"blacklistDomains":[]}'
    [System.IO.File]::WriteAllText($serverConfig, $serverConfigBody, (New-Object System.Text.UTF8Encoding($false)))

    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    while ($sw.ElapsedMilliseconds -lt ($WaitSec * 1000)) {
        Start-Sleep -Milliseconds 300
        $windowHandle = Find-SeenMarkerWindow -TitlePart $Marker
        if ($windowHandle -ne [IntPtr]::Zero) { break }
    }
    $result.foregroundChecks = [int]($sw.ElapsedMilliseconds / 300)
    if ($windowHandle -eq [IntPtr]::Zero) {
        $result.reason = 'window_not_found'
        [Console]::Out.WriteLine((ConvertTo-SeenJson -InputObject $result -Compress))
        exit 0
    }
    $result.windowFound = $true
    $result.windowOffscreen = Move-SeenWindowOffscreen -Handle $windowHandle
    $offscreenApplied = $result.windowOffscreen
    Start-Sleep -Milliseconds 1200

    $env:SEEN_AGENT_DEBUG = '1'
    $before = Get-SeenJournalLineCount -Dir $JournalDir
    $maxAttempts = [Math]::Max($Frames * 3, 6)
    $attempts = 0
    $journaled = 0
    while ($journaled -lt $Frames -and $attempts -lt $maxAttempts) {
        # The target window is addressed by title; the actual foreground window
        # is never read or changed.
        $lineBefore = Get-SeenJournalLineCount -Dir $JournalDir
        $captureArgs = @{
            Once                  = $true
            JournalOnly           = $true
            RawJournalPath        = $JournalDir
            RawJournalWindowTitle = $Marker
            RawJournalAppFilter   = @($BrowserName)
            RawJournalTitleFilter = @($Marker)
            MaxNodes              = $MaxNodes
            MaxChars              = $MaxChars
            ConfigPath            = $serverConfig
            Quiet                 = $true
        }
        & $capturePath @captureArgs
        $lineAfter = Get-SeenJournalLineCount -Dir $JournalDir
        if ($lineAfter -gt $lineBefore) { $journaled++ }
        $attempts++
        if ($journaled -lt $Frames) { Start-Sleep -Seconds $IntervalSec }
    }

    $after = Get-SeenJournalLineCount -Dir $JournalDir
    $journaled = $after - $before
    $result.journaled = $journaled
    $result.attempts = $attempts
    $result.reason = $(if ($journaled -ge $Frames) { 'ok' } elseif ($journaled -gt 0) { 'partial' } else { 'no_frames' })
    $result.ok = ($journaled -gt 0)
} catch {
    $result.reason = 'error'
    $result | Add-Member -NotePropertyName error -NotePropertyValue ([string]$_.Exception.Message) -Force
} finally {
    try { [void](Stop-SeenProfileProcesses -Profile $ProfileDir -Name $BrowserName) } catch { }
    Start-Sleep -Milliseconds 400
}

[Console]::Out.WriteLine((ConvertTo-SeenJson -InputObject $result -Compress))
