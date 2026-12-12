# Seen Windows capture agent - shared library.
# PowerShell 5.1 compatible. ASCII only, no BOM. Dot-source from capture.ps1,
# preview.ps1 or install.ps1 when needed.
#
# The library reads text, never pixels. Password controls are excluded here;
# the daemon's redaction remains authoritative for everything else.

if (-not ('Seen.Win32' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

namespace Seen {
    public static class Win32 {
        [DllImport("user32.dll")]
        public static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);

        [DllImport("user32.dll")]
        public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int count);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool IsIconic(IntPtr hWnd);

        public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        public static IntPtr[] FindVisibleWindowsContainingTitle(string part) {
            System.Collections.Generic.List<IntPtr> found = new System.Collections.Generic.List<IntPtr>();
            EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
                if (!IsWindowVisible(hWnd)) return true;
                StringBuilder sb = new StringBuilder(1024);
                GetWindowText(hWnd, sb, 1024);
                if (sb.Length > 0 && sb.ToString().IndexOf(part, StringComparison.OrdinalIgnoreCase) >= 0) {
                    found.Add(hWnd);
                }
                return true;
            }, IntPtr.Zero);
            return found.ToArray();
        }
    }
}
'@
}

try {
    Add-Type -AssemblyName UIAutomationClient -ErrorAction Stop
    Add-Type -AssemblyName UIAutomationTypes -ErrorAction Stop
} catch {
    throw ('UI Automation assemblies are unavailable: ' + $_.Exception.Message)
}

$global:SeenDefaultDepthCap = 12
$global:SeenTreeTimeBudgetMs = 5000

function ConvertTo-SeenCleanText {
    param([string]$Text)
    if (-not $Text) { return '' }
    $clean = [regex]::Replace($Text, '[\x00-\x1F\x7F]', ' ')
    $clean = [regex]::Replace($clean, '[\u200B-\u200D\uFEFF]', '')
    $clean = [regex]::Replace($clean, '\s+', ' ')
    return $clean.Trim()
}

function Write-SeenAgentLog {
    param(
        [ValidateSet('DEBUG', 'INFO', 'WARN', 'ERROR')][string]$Level = 'INFO',
        [string]$Message = ''
    )
    if ($Level -eq 'DEBUG' -and -not $global:SeenAgentDebug) { return }
    try {
        $dir = Join-Path $env:LOCALAPPDATA 'Seen\logs'
        if (-not [System.IO.Directory]::Exists($dir)) {
            [void][System.IO.Directory]::CreateDirectory($dir)
        }
        $one = [regex]::Replace([string]$Message, '\s+', ' ').Trim()
        if ($one.Length -gt 500) { $one = $one.Substring(0, 500) }
        $line = '{0} {1} {2}' -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $Level.ToUpperInvariant(), $one
        $encoding = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::AppendAllText((Join-Path $dir 'agent.log'), $line + [Environment]::NewLine, $encoding)
    } catch {
        # Logging must never break capture.
    }
}

function Get-SeenClientId {
    # Stable per-machine id, used only by the local daemon.
    $guid = ''
    try {
        $item = Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Cryptography' -Name 'MachineGuid' -ErrorAction Stop
        $guid = [string]$item.MachineGuid
    } catch {
        $guid = ''
    }
    if ($guid.Trim()) { return $guid.Trim() }

    $file = Join-Path $env:LOCALAPPDATA 'Seen\client-id'
    try {
        if ([System.IO.File]::Exists($file)) {
            $saved = [System.IO.File]::ReadAllText($file).Trim()
            if ($saved) { return $saved }
        }
        $created = [guid]::NewGuid().ToString()
        $dir = Split-Path -Parent $file
        if (-not [System.IO.Directory]::Exists($dir)) {
            [void][System.IO.Directory]::CreateDirectory($dir)
        }
        [System.IO.File]::WriteAllText($file, $created, (New-Object System.Text.UTF8Encoding($false)))
        return $created
    } catch {
        return [guid]::NewGuid().ToString()
    }
}

function Read-SeenAgentConfig {
    param([string]$Path = '')

    $cfg = [pscustomobject]@{
        endpoint         = 'http://127.0.0.1:7333'
        token            = ''
        intervalSec      = 8
        clipboard        = $false
        maxChars         = 40000
        blacklistApps    = @('Seen', 'Koi', 'Goldfish')
        blacklistDomains = @()
    }
    if (-not $Path) { return $cfg }
    if (-not [System.IO.File]::Exists($Path)) { return $cfg }

    $raw = [System.IO.File]::ReadAllText($Path)
    if (-not $raw.Trim()) { return $cfg }
    $obj = $raw | ConvertFrom-Json
    if ($null -eq $obj) { return $cfg }

    if ($obj.PSObject.Properties['endpoint'] -and ([string]$obj.endpoint).Trim()) {
        $cfg.endpoint = ([string]$obj.endpoint).Trim()
    }
    if ($obj.PSObject.Properties['token'] -and $null -ne $obj.token) {
        $cfg.token = ([string]$obj.token).Trim()
    }
    if ($obj.PSObject.Properties['intervalSec'] -and $null -ne $obj.intervalSec) {
        $cfg.intervalSec = [int]$obj.intervalSec
    }
    if ($obj.PSObject.Properties['clipboard'] -and $null -ne $obj.clipboard) {
        $cfg.clipboard = [bool]$obj.clipboard
    }
    if ($obj.PSObject.Properties['maxChars'] -and $null -ne $obj.maxChars) {
        $cfg.maxChars = [int]$obj.maxChars
    }
    if ($obj.PSObject.Properties['blacklistApps'] -and $null -ne $obj.blacklistApps) {
        $apps = @()
        foreach ($entry in @($obj.blacklistApps)) {
            if (($entry -is [string]) -and ($entry.Trim())) { $apps += $entry.Trim() }
        }
        $cfg.blacklistApps = $apps
    }
    if ($obj.PSObject.Properties['blacklistDomains'] -and $null -ne $obj.blacklistDomains) {
        $domains = @()
        foreach ($entry in @($obj.blacklistDomains)) {
            if (($entry -is [string]) -and ($entry.Trim())) { $domains += $entry.Trim() }
        }
        $cfg.blacklistDomains = $domains
    }
    return $cfg
}

function Get-SeenForegroundInfo {
    $hwnd = [Seen.Win32]::GetForegroundWindow()
    if ($hwnd -eq [IntPtr]::Zero) {
        return [pscustomobject]@{ Ok = $false; Reason = 'no_foreground_window'; Handle = [IntPtr]::Zero; ProcessId = 0; App = ''; Title = '' }
    }
    $buffer = New-Object System.Text.StringBuilder 2048
    [void][Seen.Win32]::GetWindowText($hwnd, $buffer, 2048)
    $title = ConvertTo-SeenCleanText -Text $buffer.ToString()

    $processId = [uint32]0
    [void][Seen.Win32]::GetWindowThreadProcessId($hwnd, [ref]$processId)
    $app = ''
    if ($processId -gt 0) {
        try {
            $process = Get-Process -Id ([int]$processId) -ErrorAction Stop
            $app = [string]$process.ProcessName
        } catch {
            $app = ''
        }
    }
    if (-not $app) { $app = 'unknown' }

    return [pscustomobject]@{
        Ok        = $true
        Reason    = ''
        Handle    = $hwnd
        ProcessId = [int]$processId
        App       = $app
        Title     = $title
    }
}

function Test-SeenBrowserApp {
    param([string]$App)
    if (-not $App) { return $false }
    $name = $App.Trim().ToLowerInvariant()
    if ($name.EndsWith('.exe')) { $name = $name.Substring(0, $name.Length - 4) }
    $browsers = @(
        'chrome', 'msedge', 'brave', 'firefox', 'opera', 'vivaldi', 'arc', 'chromium',
        'iexplore', 'safari', 'zen', 'librewolf', 'waterfox', 'floorp', 'thorium'
    )
    return ($browsers -contains $name)
}

function Test-SeenAppBlacklisted {
    param([string]$App, $Patterns)
    if (-not $App) { return $false }
    foreach ($entry in @($Patterns)) {
        if ($entry -isnot [string]) { continue }
        $needle = $entry.Trim()
        if (-not $needle) { continue }
        if ($App.Equals($needle, [System.StringComparison]::OrdinalIgnoreCase)) { return $true }
        if ($App.IndexOf($needle, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true }
    }
    return $false
}

function Test-SeenDomainBlacklisted {
    param([string]$Domain, $Patterns)
    if (-not $Domain) { return $false }
    $name = $Domain.Trim().ToLowerInvariant().TrimEnd('.')
    foreach ($entry in @($Patterns)) {
        if ($entry -isnot [string]) { continue }
        $needle = $entry.Trim().ToLowerInvariant().TrimStart('*').TrimStart('.').TrimEnd('.')
        if (-not $needle) { continue }
        if ($name -eq $needle) { return $true }
        if ($name.EndsWith('.' + $needle)) { return $true }
    }
    return $false
}

function ConvertTo-SeenHttpUrl {
    param([string]$Raw)
    if (-not $Raw) { return $null }
    $value = ConvertTo-SeenCleanText -Text $Raw
    if (-not $value) { return $null }
    if ($value.Length -gt 4096) { return $null }
    if ($value.IndexOf(' ') -ge 0) { return $null }

    $candidate = $null
    if ($value -match '^(?i)https?://') {
        $candidate = $value
    } elseif ($value -match '^(?i)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(:[0-9]+)?([/?#].*)?$') {
        # Browsers often omit the scheme in the address bar value.
        $candidate = 'https://' + $value
    }
    if (-not $candidate) { return $null }

    try {
        $uri = [System.Uri]$candidate
        if (-not $uri.IsAbsoluteUri) { return $null }
        if ($uri.Scheme -ne 'http' -and $uri.Scheme -ne 'https') { return $null }
        if (-not $uri.Host) { return $null }
        return $uri.AbsoluteUri
    } catch {
        return $null
    }
}

function Get-SeenDomainFromUrl {
    param([string]$Url)
    if (-not $Url) { return $null }
    try {
        $uri = [System.Uri]$Url
        if (-not $uri.IsAbsoluteUri) { return $null }
        $hostName = $uri.Host.ToLowerInvariant().TrimEnd('.')
        if ($hostName.StartsWith('www.')) { $hostName = $hostName.Substring(4) }
        if ($hostName) { return $hostName }
        return $null
    } catch {
        return $null
    }
}

function Test-SeenAddressBarName {
    param([string]$Name)
    if (-not $Name) { return $false }
    return ($Name -match '(?i)(address|search|url|omni|location)')
}

function Get-SeenUiaTreeData {
    param(
        [Parameter(Mandatory = $true)]$Root,
        [Parameter(Mandatory = $true)]$Walker,
        [int]$MaxNodes = 400,
        [int]$MaxChars = 40000,
        [int]$DepthCap = 12,
        [int]$TimeBudgetMs = 5000
    )

    $lines = @()
    $seen = @{}
    $urls = @()
    $chars = 0
    $nodeCount = 0
    $capped = $false
    $timedOut = $false
    $watch = [System.Diagnostics.Stopwatch]::StartNew()

    $stack = New-Object System.Collections.Stack
    $stack.Push([pscustomobject]@{ Element = $Root; Depth = 0 })

    while ($stack.Count -gt 0) {
        if ($nodeCount -ge $MaxNodes) { break }
        if ($watch.ElapsedMilliseconds -gt $TimeBudgetMs) {
            $timedOut = $true
            break
        }

        $node = $stack.Pop()
        $element = $node.Element
        $depth = [int]$node.Depth
        $nodeCount++

        $name = ''
        $role = ''
        $isPassword = $false
        $value = ''
        $readable = $false

        try {
            $current = $element.Current
            $name = ConvertTo-SeenCleanText -Text ([string]$current.Name)
            $role = ([string]$current.ControlType.ProgrammaticName).Replace('ControlType.', '')
            $isPassword = [bool]$current.IsPassword
            $readable = $true
        } catch {
            $readable = $false
        }
        if (-not $readable) { continue }
        # Skip password controls and their whole subtree.
        if ($isPassword) { continue }

        if ($role -eq 'Edit' -or $role -eq 'Document' -or $role -eq 'ComboBox') {
            $pattern = $null
            try {
                if ($element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
                    $value = ConvertTo-SeenCleanText -Text ([string]([System.Windows.Automation.ValuePattern]$pattern).Current.Value)
                }
            } catch {
                $value = ''
            }
        }

        if ($value) {
            if (($role -eq 'Edit' -or $role -eq 'ComboBox') -and (Test-SeenAddressBarName -Name $name)) {
                $urls += [pscustomobject]@{ Kind = 'address'; Value = $value }
            }
            if ($role -eq 'Document' -and $null -ne (ConvertTo-SeenHttpUrl -Raw $value)) {
                $urls += [pscustomobject]@{ Kind = 'document'; Value = $value }
            }
        }

        $text = $name
        if ($value) {
            if (-not $text) {
                $text = $value
            } elseif ($value -ne $name) {
                $text = $name + ': ' + $value
            }
        }

        if ($text.Length -ge 2) {
            $key = $text.ToLowerInvariant()
            if (-not $seen.ContainsKey($key)) {
                $seen[$key] = $true
                if (-not $capped) {
                    $remaining = $MaxChars - $chars
                    if ($remaining -le 0) {
                        $capped = $true
                    } else {
                        if ($text.Length -gt $remaining) {
                            $text = $text.Substring(0, $remaining)
                            $capped = $true
                        }
                        $lines += $text
                        $chars += $text.Length + 1
                    }
                }
            }
        }

        if ($depth -ge $DepthCap) { continue }

        $children = @()
        $child = $null
        try {
            $child = $Walker.GetFirstChild($element)
        } catch {
            $child = $null
        }
        while ($null -ne $child) {
            $children += $child
            try {
                $child = $Walker.GetNextSibling($child)
            } catch {
                $child = $null
            }
        }
        for ($i = $children.Count - 1; $i -ge 0; $i--) {
            $stack.Push([pscustomobject]@{ Element = $children[$i]; Depth = $depth + 1 })
        }
    }

    return [pscustomobject]@{
        Lines         = $lines
        UrlCandidates = $urls
        NodeCount     = $nodeCount
        CharCount     = $chars
        Capped        = $capped
        TimedOut      = $timedOut
    }
}

function Get-SeenUiaFocusedInfo {
    # Shared by the normal frame path and the raw journal path so both see
    # the same focused element, ancestor path and password guard.
    param(
        [Parameter(Mandatory = $true)]$Walker
    )

    $focused = $null
    $focusedIsPassword = $false

    try {
        $focusedElement = [System.Windows.Automation.AutomationElement]::FocusedElement
        if ($null -ne $focusedElement) {
            $focusedCurrent = $focusedElement.Current
            if ([bool]$focusedCurrent.IsPassword) {
                $focusedIsPassword = $true
            } else {
                $focusedName = ConvertTo-SeenCleanText -Text ([string]$focusedCurrent.Name)
                $focusedRole = ([string]$focusedCurrent.ControlType.ProgrammaticName).Replace('ControlType.', '')

                $ancestorNames = @()
                $parent = $null
                try { $parent = $Walker.GetParent($focusedElement) } catch { $parent = $null }
                $guard = 0
                while ($null -ne $parent -and $ancestorNames.Count -lt 3 -and $guard -lt 8) {
                    $guard++
                    try {
                        $parentCurrent = $parent.Current
                        if ([bool]$parentCurrent.IsPassword) {
                            $focusedIsPassword = $true
                            break
                        }
                        $parentName = ConvertTo-SeenCleanText -Text ([string]$parentCurrent.Name)
                        if ($parentName -and $parentName -ne $focusedName) {
                            $ancestorNames += $parentName
                        }
                    } catch {
                        break
                    }
                    try { $parent = $Walker.GetParent($parent) } catch { $parent = $null }
                }

                if (-not $focusedIsPassword) {
                    $path = @()
                    for ($i = $ancestorNames.Count - 1; $i -ge 0; $i--) {
                        $path += $ancestorNames[$i]
                    }
                    $focused = [pscustomobject]@{
                        Name = $focusedName
                        Role = $focusedRole
                        Path = $path
                    }
                }
            }
        }
    } catch {
        $focused = $null
    }

    return [pscustomobject]@{
        Focused           = $focused
        FocusedIsPassword = $focusedIsPassword
    }
}

function Get-SeenUiaFrame {
    param(
        [Parameter(Mandatory = $true)]$Root,
        [int]$MaxNodes = 400,
        [int]$MaxChars = 40000,
        [switch]$IsBrowser
    )

    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $focusedInfo = Get-SeenUiaFocusedInfo -Walker $walker
    $focused = $focusedInfo.Focused
    $focusedIsPassword = $focusedInfo.FocusedIsPassword

    if ($focusedIsPassword) {
        return [pscustomobject]@{
            Ok        = $false
            Reason    = 'password_field'
            Content   = ''
            NodeCount = 0
            CharCount = 0
            Capped    = $false
            TimedOut  = $false
            Url       = $null
            Domain    = $null
            Focused   = $null
        }
    }

    $tree = $null
    try {
        $tree = Get-SeenUiaTreeData -Root $Root -Walker $walker -MaxNodes $MaxNodes -MaxChars $MaxChars -DepthCap $global:SeenDefaultDepthCap -TimeBudgetMs $global:SeenTreeTimeBudgetMs
    } catch {
        $tree = $null
    }
    if ($null -eq $tree) {
        return [pscustomobject]@{
            Ok        = $false
            Reason    = 'ax_read_failed'
            Content   = ''
            NodeCount = 0
            CharCount = 0
            Capped    = $false
            TimedOut  = $false
            Url       = $null
            Domain    = $null
            Focused   = $focused
        }
    }

    # Some hosts expose no control-view children but do expose raw children.
    if ($tree.NodeCount -le 1) {
        try {
            $rawWalker = [System.Windows.Automation.TreeWalker]::RawViewWalker
            $rawTree = Get-SeenUiaTreeData -Root $Root -Walker $rawWalker -MaxNodes $MaxNodes -MaxChars $MaxChars -DepthCap $global:SeenDefaultDepthCap -TimeBudgetMs $global:SeenTreeTimeBudgetMs
            if ($rawTree.NodeCount -gt $tree.NodeCount) { $tree = $rawTree }
        } catch {
            # Keep the control-view result.
        }
    }

    $url = $null
    $domain = $null
    if ($IsBrowser) {
        foreach ($candidate in $tree.UrlCandidates) {
            if ($candidate.Kind -ne 'address') { continue }
            $parsed = ConvertTo-SeenHttpUrl -Raw $candidate.Value
            if ($parsed) { $url = $parsed; break }
        }
        if (-not $url) {
            foreach ($candidate in $tree.UrlCandidates) {
                if ($candidate.Kind -ne 'document') { continue }
                $parsed = ConvertTo-SeenHttpUrl -Raw $candidate.Value
                if ($parsed) { $url = $parsed; break }
            }
        }
        if ($url) { $domain = Get-SeenDomainFromUrl -Url $url }
    }

    return [pscustomobject]@{
        Ok        = $true
        Reason    = ''
        Content   = (($tree.Lines -join "`n").Trim())
        NodeCount = $tree.NodeCount
        CharCount = $tree.CharCount
        Capped    = $tree.Capped
        TimedOut  = $tree.TimedOut
        Url       = $url
        Domain    = $domain
        Focused   = $focused
    }
}

function Get-SeenClipboardText {
    try {
        $raw = Get-Clipboard -Raw -ErrorAction Stop
    } catch {
        return $null
    }
    if (-not $raw) { return $null }
    $text = ConvertTo-SeenCleanText -Text ([string]$raw)
    if ($text.Length -lt 2) { return $null }
    if ($text.Length -gt 2000) { $text = $text.Substring(0, 2000) }
    return $text
}

function Test-SeenLooksSecret {
    param([string]$Text)
    if (-not $Text) { return $true }
    if ($Text -match '(?i)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----') { return $true }
    if ($Text -match '(?i)\b(password|passwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*\S+') { return $true }
    if ($Text -match '^eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}$') { return $true }

    # A single opaque token with mixed character classes is more likely a
    # credential than prose. URLs and paths are copied often and stay allowed.
    if ($Text -notmatch '\s' -and $Text.Length -ge 12 -and $Text.Length -le 200) {
        if ($Text -match '^(?i)(https?://|www\.)') { return $false }
        if ($Text -match '[/\\]') { return $false }
        $classes = 0
        if ($Text -cmatch '[a-z]') { $classes++ }
        if ($Text -cmatch '[A-Z]') { $classes++ }
        if ($Text -cmatch '[0-9]') { $classes++ }
        if ($Text -cmatch '[^A-Za-z0-9]') { $classes++ }
        if ($classes -ge 3) { return $true }
    }
    return $false
}

function ConvertTo-SeenCaptureElements {
    # Compact the raw UIA node list for the production frame. The evidence
    # canvas redraws these rects, so only nodes with a drawable rectangle are
    # useful and geometry stays absolute screen pixels. The raw journal keeps
    # the full node list; this is the deliberately small copy the daemon stores.
    param(
        $Nodes = $null,
        [int]$MaxElements = 200
    )

    $elements = New-Object System.Collections.ArrayList
    if ($null -eq $Nodes) { return @() }
    if ($MaxElements -lt 1) { return @() }

    foreach ($node in @($Nodes)) {
        if ($elements.Count -ge $MaxElements) { break }
        if ($null -eq $node) { continue }
        $rect = $node.rect
        if ($null -eq $rect) { continue }
        $width = [int]$rect.w
        $height = [int]$rect.h
        if ($width -le 0 -or $height -le 0) { continue }
        [void]$elements.Add([pscustomobject][ordered]@{
            index     = [int]$node.index
            role      = [string]$node.controlType
            name      = [string]$node.name
            value     = [string]$node.value
            x         = [int]$rect.x
            y         = [int]$rect.y
            width     = $width
            height    = $height
            depth     = [int]$node.depth
            focused   = [bool]$node.focused
            offscreen = [bool]$node.offscreen
        })
    }
    return @($elements.ToArray())
}

function New-SeenCaptureFrame {
    param(
        [string]$App = '',
        [string]$WindowTitle = '',
        $Url = $null,
        $Domain = $null,
        [string]$Content = '',
        $Focused = $null,
        [string]$ClientId = '',
        # Absent ($null) tells the daemon to keep any stored control map; an
        # empty array is an explicit "this frame has no geometry".
        $Elements = $null
    )

    $focusedOut = $null
    if ($null -ne $Focused) {
        $path = @()
        if ($null -ne $Focused.Path) { $path = @($Focused.Path) }
        $focusedOut = [pscustomobject][ordered]@{
            name = $Focused.Name
            role = $Focused.Role
            path = $path
        }
    }

    $frame = [pscustomobject][ordered]@{
        app         = $App
        windowTitle = $WindowTitle
        url         = $Url
        domain      = $Domain
        content     = $Content
        capturedAt  = [long]([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())
        focused     = $focusedOut
        source      = 'windows-uia'
        clientId    = $ClientId
        trust       = 'untrusted'
    }
    if ($null -ne $Elements) {
        $frame | Add-Member -NotePropertyName elements -NotePropertyValue @($Elements)
    }
    return $frame
}

function ConvertTo-SeenJson {
    param(
        $InputObject,
        [switch]$Compress,
        [int]$Depth = 8
    )
    if ($Compress) {
        $json = ConvertTo-Json -InputObject $InputObject -Depth $Depth -Compress
    } else {
        $json = ConvertTo-Json -InputObject $InputObject -Depth $Depth
    }
    # Keep stdout and HTTP bodies ASCII-safe regardless of the console code page.
    return [regex]::Replace($json, '[^\x00-\x7F]', { param($match) '\u' + ([int][char]$match.Value).ToString('x4') })
}

function Send-SeenFrame {
    param(
        [string]$Endpoint,
        [string]$Token,
        $Frame,
        [int]$TimeoutSec = 10
    )

    $json = ConvertTo-SeenJson -InputObject $Frame -Compress
    $body = [System.Text.Encoding]::UTF8.GetBytes($json)
    $uri = $Endpoint.TrimEnd('/') + '/api/ingest'

    try {
        $response = Invoke-WebRequest -Uri $uri -Method Post -UseBasicParsing -TimeoutSec $TimeoutSec `
            -Headers @{ Authorization = 'Bearer ' + $Token } `
            -ContentType 'application/json; charset=utf-8' `
            -Body $body
        $parsed = $null
        try { $parsed = $response.Content | ConvertFrom-Json } catch { $parsed = $null }
        return [pscustomobject]@{
            Ok       = $true
            Status   = [int]$response.StatusCode
            Response = $parsed
            Error    = $null
        }
    } catch {
        $status = 0
        $message = [string]$_.Exception.Message
        try {
            if ($null -ne $_.Exception.Response) {
                $status = [int]$_.Exception.Response.StatusCode
            }
        } catch {
            $status = 0
        }
        if ($message.Length -gt 400) { $message = $message.Substring(0, 400) }
        return [pscustomobject]@{
            Ok       = $false
            Status   = $status
            Response = $null
            Error    = $message
        }
    }
}

# ---------------------------------------------------------------------------
# Raw UIA journal (opt-in, eval only)
#
# Records the full control-view node list of one capture before the daemon
# normalizes anything. It is opt-in because it is the most sensitive artifact
# the agent can produce: every visible control name and value of the captured
# window. Secrets are stripped with a conservative subset of the daemon's rule
# bank, password controls and their subtrees are never collected, and the file
# only goes to a caller-provided temp directory with a restrictive ACL.
# ---------------------------------------------------------------------------

$global:SeenRawNameChars = 1000
$global:SeenRawValueChars = 2000
if ($null -eq $global:SeenJournalRowsWritten) { $global:SeenJournalRowsWritten = 0 }
if ($null -eq $global:SeenJournalDir) { $global:SeenJournalDir = '' }

function Get-SeenWindowClass {
    param($Handle)
    if ($null -eq $Handle) { return '' }
    try {
        $buffer = New-Object System.Text.StringBuilder 256
        [void][Seen.Win32]::GetClassName([IntPtr]$Handle, $buffer, 256)
        return ConvertTo-SeenCleanText -Text $buffer.ToString()
    } catch {
        return ''
    }
}

function Get-SeenForegroundBreadcrumb {
    param($Foreground, [bool]$IsForeground = $true)
    if ($null -eq $Foreground) { return $null }
    $handle = [IntPtr]$Foreground.Handle
    $processId = [uint32][int]$Foreground.ProcessId
    $threadId = 0
    try {
        $processId = [uint32]0
        $threadId = [Seen.Win32]::GetWindowThreadProcessId($handle, [ref]$processId)
    } catch {
        $threadId = 0
    }
    return [pscustomobject][ordered]@{
        handle       = ('0x{0:X}' -f $handle.ToInt64())
        processId    = [int]$processId
        app          = [string]$Foreground.App
        windowClass  = Get-SeenWindowClass -Handle $handle
        threadId     = [int]$threadId
        isForeground = $IsForeground
    }
}

function Protect-SeenRawText {
    # Conservative subset of src/memory/redact.ts. Precision over recall would
    # leak credentials from the raw tree, so this errs toward redacting.
    param(
        [string]$Text,
        [int]$MaxChars = 0
    )
    if (-not $Text) { return [pscustomobject]@{ Text = ''; Count = 0 } }
    $value = ConvertTo-SeenCleanText -Text $Text
    if (-not $value) { return [pscustomobject]@{ Text = ''; Count = 0 } }

    if (Test-SeenLooksSecret -Text $value) {
        return [pscustomobject]@{ Text = '[REDACTED:agent_heuristic]'; Count = 1 }
    }

    $count = 0
    $rules = @(
        @('-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,4000}?-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----', '[REDACTED:private_key]'),
        @('\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b', '[REDACTED:jwt]'),
        @('\b(?:AKIA|ASIA)[0-9A-Z]{16}\b', '[REDACTED:aws_key]'),
        @('\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b', '[REDACTED:github_token]'),
        @('\b(?:sk-ant|sk-proj|sk-svcacct|sk-admin)-[A-Za-z0-9_-]{20,}\b', '[REDACTED:api_key]'),
        @('\bxox[baprs]-[A-Za-z0-9-]{10,}\b', '[REDACTED:slack_token]'),
        @('\b(?:rk|sk)_(?:live|test)_[A-Za-z0-9]{16,}\b', '[REDACTED:stripe_key]'),
        @('\bAIza[0-9A-Za-z_-]{35}\b', '[REDACTED:google_key]'),
        @('\bnpm_[A-Za-z0-9]{36}\b', '[REDACTED:npm_token]'),
        @('\bhf_[A-Za-z0-9]{30,}\b', '[REDACTED:huggingface_token]'),
        @('\b(?:https?|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?)://[^\s/:@]+:[^\s/@]+@[^\s"'']{3,}', '[REDACTED:connection_string]'),
        @('(?i)\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]{12,}={0,2}', '[REDACTED:$1_credential]'),
        @('(?i)\b[\w.-]*(?:password|passwd|pwd|passphrase|token|secret|api[_-]?key|private[_-]?key|access[_-]?key|client[_-]?secret|auth[_-]?key)[\w.-]*\s*[:=]\s*(?:"[^"\r\n]{2,200}"|''[^''\r\n]{2,200}''|[^\s;,]{4,200})', '[REDACTED:secret]'),
        @('(?i)([?&](?:token|access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|apikey|secret|client[_-]?secret|password|pwd|sig|signature|session(?:[_-]?id)?|[a-z0-9_-]*(?:token|secret|key|sig))=)[^&\s#]+', '$1[REDACTED:url_token]'),
        @('\b(?:\d[ -]?){13,19}\b', '[REDACTED:card]'),
        @('\b\d{3}-\d{2}-\d{4}\b', '[REDACTED:ssn]')
    )
    foreach ($rule in $rules) {
        $pattern = [string]$rule[0]
        $marker = [string]$rule[1]
        try {
            $hits = [regex]::Matches($value, $pattern)
            if ($hits.Count -gt 0) {
                $value = [regex]::Replace($value, $pattern, $marker)
                $count += $hits.Count
            }
        } catch {
            # A malformed rule must not stop the capture.
        }
    }

    if ($MaxChars -gt 0 -and $value.Length -gt $MaxChars) {
        $value = $value.Substring(0, [Math]::Max(0, $MaxChars - 1)).TrimEnd() + [char]0x2026
    }
    return [pscustomobject]@{ Text = $value; Count = $count }
}

function Get-SeenWindowInfoFromHandle {
    # Window identity for a handle we chose ourselves (journal target-window
    # mode). It never consults the actual foreground window.
    param(
        [Parameter(Mandatory = $true)][IntPtr]$Handle,
        [bool]$IsForeground = $false
    )
    if ($Handle -eq [IntPtr]::Zero) {
        return [pscustomobject]@{ Ok = $false; Reason = 'no_window'; Handle = [IntPtr]::Zero; ProcessId = 0; App = ''; Title = ''; IsForeground = $false }
    }
    $buffer = New-Object System.Text.StringBuilder 2048
    [void][Seen.Win32]::GetWindowText($Handle, $buffer, 2048)
    $title = ConvertTo-SeenCleanText -Text $buffer.ToString()
    $processId = [uint32]0
    [void][Seen.Win32]::GetWindowThreadProcessId($Handle, [ref]$processId)
    $app = ''
    if ($processId -gt 0) {
        try {
            $process = Get-Process -Id ([int]$processId) -ErrorAction Stop
            $app = [string]$process.ProcessName
        } catch {
            $app = ''
        }
    }
    if (-not $app) { $app = 'unknown' }
    return [pscustomobject]@{
        Ok          = $true
        Reason      = ''
        Handle      = $Handle
        ProcessId   = [int]$processId
        App         = $app
        Title       = $title
        IsForeground = $IsForeground
    }
}

function Find-SeenJournalTargetWindow {
    # Pick one visible top-level window whose title contains TitlePart, whose
    # process name matches AppFilter (when set) and whose title matches
    # TitleFilter (when set). Used by journal-only eval capture so the desktop
    # user's foreground window is never read and never changed.
    param(
        [Parameter(Mandatory = $true)][string]$TitlePart,
        $AppFilter = @(),
        $TitleFilter = @()
    )
    if (-not $TitlePart) { return $null }
    $handles = @()
    try { $handles = [Seen.Win32]::FindVisibleWindowsContainingTitle($TitlePart) } catch { $handles = @() }
    foreach ($handle in $handles) {
        $info = Get-SeenWindowInfoFromHandle -Handle ([IntPtr]$handle) -IsForeground $false
        if (-not $info.Ok) { continue }
        if ($AppFilter.Count -gt 0 -and -not (Test-SeenFilterMatch -App $info.App -Patterns $AppFilter)) { continue }
        if ($TitleFilter.Count -gt 0 -and -not (Test-SeenTitleFilterMatch -Title $info.Title -Patterns $TitleFilter)) { continue }
        return $info
    }
    return $null
}

function Test-SeenFilterMatch {
    # Foreground app allowlist for the raw journal: exact or substring match,
    # same semantics as Test-SeenAppBlacklisted but with inverted intent.
    param([string]$App, $Patterns)
    if (-not $App) { return $false }
    if ($null -eq $Patterns) { return $false }
    foreach ($entry in @($Patterns)) {
        if ($entry -isnot [string]) { continue }
        $needle = $entry.Trim()
        if (-not $needle) { continue }
        if ($App.Equals($needle, [System.StringComparison]::OrdinalIgnoreCase)) { return $true }
        if ($App.IndexOf($needle, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true }
    }
    return $false
}

function Test-SeenTitleFilterMatch {
    param([string]$Title, $Patterns)
    if (-not $Title) { return $false }
    if ($null -eq $Patterns) { return $false }
    foreach ($entry in @($Patterns)) {
        if ($entry -isnot [string]) { continue }
        $needle = $entry.Trim()
        if (-not $needle) { continue }
        if ($Title.IndexOf($needle, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true }
    }
    return $false
}

function Test-SeenDomainAllowed {
    param([string]$Domain, $Patterns)
    if (-not $Domain) { return $false }
    if ($null -eq $Patterns) { return $false }
    $name = $Domain.Trim().ToLowerInvariant().TrimEnd('.')
    foreach ($entry in @($Patterns)) {
        if ($entry -isnot [string]) { continue }
        $needle = $entry.Trim().ToLowerInvariant().TrimStart('*').TrimStart('.').TrimEnd('.')
        if (-not $needle) { continue }
        if ($name -eq $needle) { return $true }
        if ($name.EndsWith('.' + $needle)) { return $true }
    }
    return $false
}

function Initialize-SeenRawJournalDir {
    param([Parameter(Mandatory = $true)][string]$Path)
    $resolved = [System.IO.Path]::GetFullPath($Path)
    if (-not [System.IO.Directory]::Exists($resolved)) {
        [void][System.IO.Directory]::CreateDirectory($resolved)
    }
    # Best effort current-user-only ACL. A failure is logged without the path.
    try {
        $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
        $grant = '{0}:(OI)(CI)F' -f $identity
        $null = & icacls.exe $resolved /inheritance:r /grant:r $grant 2>&1
        if ($LASTEXITCODE -ne 0) {
            Write-SeenAgentLog WARN 'raw journal dir ACL could not be restricted'
        }
    } catch {
        Write-SeenAgentLog WARN 'raw journal dir ACL could not be restricted'
    }
    return $resolved
}

function Write-SeenRawJournalRow {
    param(
        [Parameter(Mandatory = $true)][string]$Dir,
        [Parameter(Mandatory = $true)]$Row
    )
    if (-not $Dir) { return $false }
    if (-not $global:SeenJournalDir) { $global:SeenJournalDir = Initialize-SeenRawJournalDir -Path $Dir }
    $file = Join-Path $global:SeenJournalDir 'raw-frames.jsonl'
    $json = ConvertTo-SeenJson -InputObject $Row -Compress -Depth 12
    $encoding = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::AppendAllText($file, $json + [Environment]::NewLine, $encoding)
    $global:SeenJournalRowsWritten++
    return $true
}

function Get-SeenUiaRawTree {
    # One control-view walk that keeps every readable node as structured data.
    # Mirrors Get-SeenUiaTreeData's traversal order and caps so the two views of
    # one frame agree, but nodes carry type, value, flags and rectangle.
    param(
        [Parameter(Mandatory = $true)]$Root,
        [Parameter(Mandatory = $true)]$Walker,
        [int]$MaxNodes = 400,
        [int]$DepthCap = 12,
        [int]$TimeBudgetMs = 5000,
        $FocusedElement = $null,
        [switch]$UseLocalFocus
    )

    $nodes = New-Object System.Collections.ArrayList
    $lines = @()
    $seen = @{}
    $urls = @()
    $chars = 0
    $nodeCount = 0
    $capped = $false
    $nodeCapped = $false
    $timedOut = $false
    $redactions = 0
    $focusedSeen = $false
    $localFocus = $null
    $localPasswordFocused = $false
    $pathNames = @()
    $index = 0
    $watch = [System.Diagnostics.Stopwatch]::StartNew()

    $stack = New-Object System.Collections.Stack
    $stack.Push([pscustomobject]@{ Element = $Root; Depth = 0 })

    while ($stack.Count -gt 0) {
        if ($nodeCount -ge $MaxNodes) { $nodeCapped = $true; break }
        if ($watch.ElapsedMilliseconds -gt $TimeBudgetMs) { $timedOut = $true; break }

        $node = $stack.Pop()
        $element = $node.Element
        $depth = [int]$node.Depth
        $nodeCount++

        $name = ''
        $role = ''
        $isPassword = $false
        $value = ''
        $readable = $false
        try {
            $current = $element.Current
            $name = ConvertTo-SeenCleanText -Text ([string]$current.Name)
            $role = ([string]$current.ControlType.ProgrammaticName).Replace('ControlType.', '')
            $isPassword = [bool]$current.IsPassword
            $readable = $true
        } catch {
            $readable = $false
        }
        if (-not $readable) { continue }
        # Password controls are never collected, and neither is their subtree.
        if ($isPassword) {
            if ($UseLocalFocus) {
                try {
                    if ([bool]$current.HasKeyboardFocus) { $localPasswordFocused = $true }
                } catch { }
            }
            continue
        }
        # Track names by depth so a locally focused node can report a path
        # without ever touching the system-wide focused element.
        if ($UseLocalFocus) {
            while ($pathNames.Count -le $depth) { $pathNames += '' }
            $pathNames[$depth] = $name
        }

        if ($role -eq 'Edit' -or $role -eq 'Document' -or $role -eq 'ComboBox') {
            $pattern = $null
            try {
                if ($element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
                    $value = ConvertTo-SeenCleanText -Text ([string]([System.Windows.Automation.ValuePattern]$pattern).Current.Value)
                }
            } catch {
                $value = ''
            }
        }

        $nameProtected = Protect-SeenRawText -Text $name -MaxChars $global:SeenRawNameChars
        $valueProtected = Protect-SeenRawText -Text $value -MaxChars $global:SeenRawValueChars
        $name = [string]$nameProtected.Text
        $value = [string]$valueProtected.Text
        $redactions += [int]$nameProtected.Count + [int]$valueProtected.Count

        if ($value) {
            if (($role -eq 'Edit' -or $role -eq 'ComboBox') -and (Test-SeenAddressBarName -Name $name)) {
                $urls += [pscustomobject]@{ Kind = 'address'; Value = $value }
            }
            if ($role -eq 'Document' -and $null -ne (ConvertTo-SeenHttpUrl -Raw $value)) {
                $urls += [pscustomobject]@{ Kind = 'document'; Value = $value }
            }
        }

        $text = $name
        if ($value) {
            if (-not $text) {
                $text = $value
            } elseif ($value -ne $name) {
                $text = $name + ': ' + $value
            }
        }
        if ($text.Length -ge 2) {
            $key = $text.ToLowerInvariant()
            if (-not $seen.ContainsKey($key)) {
                $seen[$key] = $true
                if (-not $capped) {
                    $remaining = 40000 - $chars
                    if ($remaining -le 0) {
                        $capped = $true
                    } else {
                        if ($text.Length -gt $remaining) {
                            $text = $text.Substring(0, $remaining)
                            $capped = $true
                        }
                        $lines += $text
                        $chars += $text.Length + 1
                    }
                }
            }
        }

        $isFocused = $false
        if ($UseLocalFocus) {
            try { $isFocused = [bool]$current.HasKeyboardFocus } catch { $isFocused = $false }
            if ($isFocused -and -not $focusedSeen) {
                $focusedSeen = $true
                $ancestors = @()
                for ($d = $depth - 1; $d -ge 0 -and $ancestors.Count -lt 3; $d--) {
                    $pathName = ''
                    if ($d -lt $pathNames.Count) { $pathName = [string]$pathNames[$d] }
                    if ($pathName -and $pathName -ne $name) { $ancestors += $pathName }
                }
                $path = @()
                for ($a = $ancestors.Count - 1; $a -ge 0; $a--) { $path += $ancestors[$a] }
                $localFocus = [pscustomobject]@{ Name = $name; Role = $role; Path = $path }
            }
        } elseif (-not $focusedSeen -and $null -ne $FocusedElement) {
            try {
                if ($element.Equals($FocusedElement)) {
                    $isFocused = $true
                    $focusedSeen = $true
                }
            } catch {
                $isFocused = $false
            }
        }

        $offscreen = $false
        $rect = $null
        $className = ''
        $automationId = ''
        try { $offscreen = [bool]$current.IsOffscreen } catch { $offscreen = $false }
        try {
            $bounds = $current.BoundingRectangle
            if ($null -ne $bounds -and -not $bounds.IsEmpty) {
                $rect = [pscustomobject][ordered]@{
                    x = [int]$bounds.X
                    y = [int]$bounds.Y
                    w = [int]$bounds.Width
                    h = [int]$bounds.Height
                }
            }
        } catch {
            $rect = $null
        }
        try { $className = ConvertTo-SeenCleanText -Text ([string]$current.ClassName) } catch { $className = '' }
        try { $automationId = ConvertTo-SeenCleanText -Text ([string]$current.AutomationId) } catch { $automationId = '' }
        if ($className.Length -gt 120) { $className = $className.Substring(0, 120) }
        if ($automationId.Length -gt 120) { $automationId = $automationId.Substring(0, 120) }

        [void]$nodes.Add([pscustomobject][ordered]@{
            index        = $index
            depth        = $depth
            controlType  = $role
            name         = $name
            value        = $value
            focused      = $isFocused
            offscreen    = $offscreen
            rect         = $rect
            className    = (Protect-SeenRawText -Text $className -MaxChars 120).Text
            automationId = (Protect-SeenRawText -Text $automationId -MaxChars 120).Text
        })
        $index++

        if ($depth -ge $DepthCap) { continue }

        $children = @()
        $child = $null
        try {
            $child = $Walker.GetFirstChild($element)
        } catch {
            $child = $null
        }
        while ($null -ne $child) {
            $children += $child
            try {
                $child = $Walker.GetNextSibling($child)
            } catch {
                $child = $null
            }
        }
        for ($i = $children.Count - 1; $i -ge 0; $i--) {
            $stack.Push([pscustomobject]@{ Element = $children[$i]; Depth = $depth + 1 })
        }
    }

    return [pscustomobject]@{
        Nodes          = @($nodes.ToArray())
        Lines          = $lines
        UrlCandidates  = $urls
        NodeCount      = $nodeCount
        CharCount      = $chars
        Capped         = $capped
        NodeCapped     = $nodeCapped
        TimedOut       = $timedOut
        WalkDurationMs = [long]$watch.ElapsedMilliseconds
        Redactions     = $redactions
        LocalFocus     = $localFocus
        LocalPasswordFocused = $localPasswordFocused
    }
}

function Get-SeenUiaRawFrame {
    param(
        [Parameter(Mandatory = $true)]$Root,
        [int]$MaxNodes = 400,
        [int]$MaxChars = 40000,
        [switch]$IsBrowser,
        # Target-window journal mode must never read the system-wide focused
        # element: it belongs to whatever the user has in front. Local keyboard
        # focus inside the target window's own tree is the honest equivalent.
        [switch]$UseTargetWindowFocus
    )

    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $focusedInfo = [pscustomobject]@{ Focused = $null; FocusedIsPassword = $false }
    $focusedElement = $null
    if (-not $UseTargetWindowFocus) {
        $focusedInfo = Get-SeenUiaFocusedInfo -Walker $walker
        try { $focusedElement = [System.Windows.Automation.AutomationElement]::FocusedElement } catch { $focusedElement = $null }
    }
    $focused = $focusedInfo.Focused
    if ($focusedInfo.FocusedIsPassword) {
        return [pscustomobject]@{
            Ok           = $false
            Reason       = 'password_field'
            Content      = ''
            Url          = $null
            Domain       = $null
            Focused      = $null
            Nodes        = @()
            NodeCount    = 0
            NodeCapped   = $false
            TimedOut     = $false
            WalkDurationMs = 0
            Redactions   = 0
            DepthCap     = $global:SeenDefaultDepthCap
            TimeBudgetMs = $global:SeenTreeTimeBudgetMs
        }
    }

    $tree = $null
    $treeArgs = @{
        Root         = $Root
        Walker       = $walker
        MaxNodes     = $MaxNodes
        DepthCap     = $global:SeenDefaultDepthCap
        TimeBudgetMs = $global:SeenTreeTimeBudgetMs
        FocusedElement = $focusedElement
    }
    if ($UseTargetWindowFocus) { $treeArgs['UseLocalFocus'] = $true }
    try {
        $tree = Get-SeenUiaRawTree @treeArgs
    } catch {
        $tree = $null
    }
    if ($null -eq $tree) {
        return [pscustomobject]@{
            Ok           = $false
            Reason       = 'ax_read_failed'
            Content      = ''
            Url          = $null
            Domain       = $null
            Focused      = $focused
            Nodes        = @()
            NodeCount    = 0
            NodeCapped   = $false
            TimedOut     = $false
            WalkDurationMs = 0
            Redactions   = 0
            DepthCap     = $global:SeenDefaultDepthCap
            TimeBudgetMs = $global:SeenTreeTimeBudgetMs
        }
    }

    if ($tree.NodeCount -le 1) {
        try {
            $rawWalker = [System.Windows.Automation.TreeWalker]::RawViewWalker
            $rawArgs = @{
                Root         = $Root
                Walker       = $rawWalker
                MaxNodes     = $MaxNodes
                DepthCap     = $global:SeenDefaultDepthCap
                TimeBudgetMs = $global:SeenTreeTimeBudgetMs
                FocusedElement = $focusedElement
            }
            if ($UseTargetWindowFocus) { $rawArgs['UseLocalFocus'] = $true }
            $rawTree = Get-SeenUiaRawTree @rawArgs
            if ($rawTree.NodeCount -gt $tree.NodeCount) { $tree = $rawTree }
        } catch {
            # Keep the control-view result.
        }
    }

    if ($UseTargetWindowFocus) {
        if ($tree.LocalPasswordFocused) {
            return [pscustomobject]@{
                Ok = $false; Reason = 'password_field'; Content = ''; Url = $null; Domain = $null
                Focused = $null; Nodes = @(); NodeCount = 0; NodeCapped = $false; TimedOut = $false
                WalkDurationMs = 0; Redactions = 0; DepthCap = $global:SeenDefaultDepthCap
                TimeBudgetMs = $global:SeenTreeTimeBudgetMs; FocusSource = 'target-window-local'
            }
        }
        $focused = $tree.LocalFocus
    }

    $lines = $tree.Lines
    $chars = 0
    $capped = $false
    $kept = @()
    foreach ($line in $lines) {
        $remaining = $MaxChars - $chars
        if ($remaining -le 0) { $capped = $true; break }
        $text = [string]$line
        if ($text.Length -gt $remaining) {
            $text = $text.Substring(0, $remaining)
            $capped = $true
        }
        $kept += $text
        $chars += $text.Length + 1
    }
    $content = (($kept -join "`n").Trim())

    $url = $null
    $domain = $null
    if ($IsBrowser) {
        foreach ($candidate in $tree.UrlCandidates) {
            if ($candidate.Kind -ne 'address') { continue }
            $parsed = ConvertTo-SeenHttpUrl -Raw $candidate.Value
            if ($parsed) { $url = $parsed; break }
        }
        if (-not $url) {
            foreach ($candidate in $tree.UrlCandidates) {
                if ($candidate.Kind -ne 'document') { continue }
                $parsed = ConvertTo-SeenHttpUrl -Raw $candidate.Value
                if ($parsed) { $url = $parsed; break }
            }
        }
        if ($url) { $domain = Get-SeenDomainFromUrl -Url $url }
    }

    return [pscustomobject]@{
        Ok             = $true
        Reason         = ''
        Content        = $content
        Url            = $url
        Domain         = $domain
        Focused        = $focused
        Nodes          = $tree.Nodes
        NodeCount      = $tree.NodeCount
        NodeCapped     = $tree.NodeCapped
        Capped         = $capped
        TimedOut       = $tree.TimedOut
        WalkDurationMs = $tree.WalkDurationMs
        Redactions     = $tree.Redactions
        DepthCap       = $global:SeenDefaultDepthCap
        TimeBudgetMs   = $global:SeenTreeTimeBudgetMs
        FocusSource    = $(if ($UseTargetWindowFocus) { 'target-window-local' } else { 'system-focused-element' })
    }
}
