# Seen Windows capture agent.
# PowerShell 5.1 compatible. ASCII only, no BOM.
#
# Reads the foreground window's UI Automation tree as text and posts one
# CaptureFrame per capture to the local Seen daemon. Never screenshots.
# See README.md for install and config.

[CmdletBinding()]
param(
    [switch]$Once,
    [int]$IntervalSec = 8,
    [string]$Endpoint = 'http://127.0.0.1:7333',
    [string]$Token = '',
    [string]$ConfigPath = '',
    [switch]$Clipboard,
    [int]$MaxChars = 40000,
    [int]$MaxNodes = 400,
    [switch]$DryRun,
    [switch]$Quiet,
    # --- Opt-in raw UIA journal (eval only). See README.md. ---
    [string]$RawJournalPath = '',
    [string]$RawJournalWindowTitle = '',
    [string[]]$RawJournalAppFilter = @(),
    [string[]]$RawJournalTitleFilter = @(),
    [string[]]$RawJournalUrlFilter = @(),
    [int]$RawJournalFrames = 0,
    [switch]$JournalOnly
)

$ErrorActionPreference = 'Stop'
$global:SeenAgentDebug = ($env:SEEN_AGENT_DEBUG -eq '1' -or $env:KOI_AGENT_DEBUG -eq '1')

$libraryPath = Join-Path $PSScriptRoot 'lib.ps1'
if (-not (Test-Path -LiteralPath $libraryPath)) {
    [Console]::Error.WriteLine('seen capture: lib.ps1 is missing next to capture.ps1')
    exit 2
}
try {
    . $libraryPath
} catch {
    [Console]::Error.WriteLine('seen capture: failed to load lib.ps1: ' + $_.Exception.Message)
    exit 2
}

try {
    [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor [System.Net.SecurityProtocolType]::Tls12
} catch {
    # Local HTTP needs no TLS; keep going.
}

# --- Config and parameter resolution -----------------------------------------

$configFile = Join-Path $env:LOCALAPPDATA 'Seen\agent.json'
if ($ConfigPath) {
    if (-not (Test-Path -LiteralPath $ConfigPath)) {
        Write-SeenAgentLog ERROR 'config file not found; exiting'
        if (-not $Quiet) { [Console]::Error.WriteLine('seen capture: config file not found: ' + $ConfigPath) }
        exit 2
    }
    $configFile = $ConfigPath
}

try {
    $config = Read-SeenAgentConfig -Path $configFile
} catch {
    # Do not log parser text: it can include config values such as the token.
    Write-SeenAgentLog ERROR 'config parse failed; exiting'
    if (-not $Quiet) { [Console]::Error.WriteLine('seen capture: config parse failed') }
    exit 2
}

if (-not $PSBoundParameters.ContainsKey('Endpoint')) { $Endpoint = [string]$config.endpoint }
if (-not $PSBoundParameters.ContainsKey('Token')) { $Token = [string]$config.token }
if (-not $PSBoundParameters.ContainsKey('IntervalSec')) { $IntervalSec = [int]$config.intervalSec }
if (-not $PSBoundParameters.ContainsKey('MaxChars')) { $MaxChars = [int]$config.maxChars }

if ($PSBoundParameters.ContainsKey('Clipboard')) {
    $clipEnabled = $Clipboard.IsPresent
} else {
    $clipEnabled = [bool]$config.clipboard
}

$Endpoint = $Endpoint.Trim()
while ($Endpoint.EndsWith('/')) {
    $Endpoint = $Endpoint.Substring(0, $Endpoint.Length - 1)
}
if ($Endpoint -notmatch '^(?i)https?://') {
    Write-SeenAgentLog ERROR 'endpoint must be an http(s) URL; exiting'
    if (-not $Quiet) { [Console]::Error.WriteLine('seen capture: endpoint must be an http(s) URL') }
    exit 2
}
if ($IntervalSec -lt 1) { $IntervalSec = 1 }
if ($IntervalSec -gt 3600) { $IntervalSec = 3600 }
if ($MaxChars -lt 200) { $MaxChars = 200 }
if ($MaxChars -gt 400000) { $MaxChars = 400000 }
if ($MaxNodes -lt 1) { $MaxNodes = 1 }
if ($MaxNodes -gt 5000) { $MaxNodes = 5000 }

$Token = $Token.Trim()
if (-not $DryRun -and -not $JournalOnly -and -not $Token) {
    Write-SeenAgentLog ERROR 'no API token configured; exiting'
    if (-not $Quiet) { [Console]::Error.WriteLine('seen capture: no API token (pass -Token or set it in agent.json)') }
    exit 2
}
if ($Token -match '\s') {
    Write-SeenAgentLog ERROR 'API token contains whitespace; exiting'
    if (-not $Quiet) { [Console]::Error.WriteLine('seen capture: API token contains whitespace') }
    exit 2
}

# --- Raw journal mode ---------------------------------------------------------
# Off by default. When on, every accepted capture writes one JSONL row with the
# full redacted UIA node list before the daemon sees the frame. It is meant for
# a caller-provided temp directory and for offline replay, never for a normal
# install.
$journalEnabled = [bool]($RawJournalPath.Trim())
$rawJournalDir = ''
if ($journalEnabled) {
    if ($RawJournalFrames -lt 0) { $RawJournalFrames = 0 }
    if ($RawJournalFrames -gt 10000) { $RawJournalFrames = 10000 }
    try {
        $rawJournalDir = Initialize-SeenRawJournalDir -Path $RawJournalPath.Trim()
    } catch {
        Write-SeenAgentLog ERROR 'raw journal directory could not be created; exiting'
        if (-not $Quiet) { [Console]::Error.WriteLine('seen capture: raw journal directory could not be created') }
        exit 2
    }
    if (-not $RawJournalWindowTitle.Trim() -and $RawJournalAppFilter.Count -eq 0 -and $RawJournalTitleFilter.Count -eq 0) {
        # Without a target window or either guard a journal would record
        # whatever window happened to be in front. Refuse rather than leak a
        # private screen.
        Write-SeenAgentLog ERROR 'journal mode needs -RawJournalWindowTitle, -RawJournalAppFilter or -RawJournalTitleFilter; exiting'
        if (-not $Quiet) { [Console]::Error.WriteLine('seen capture: journal mode needs -RawJournalWindowTitle, -RawJournalAppFilter or -RawJournalTitleFilter') }
        exit 2
    }
}

$clientId = Get-SeenClientId
$hardBlacklistApps = @('Seen', 'Koi', 'Goldfish', 'LockApp', 'LogonUI', 'Windows Security')
$configBlacklistApps = @($config.blacklistApps)
$configBlacklistDomains = @($config.blacklistDomains)

# --- One capture --------------------------------------------------------------

function Write-SeenSkip {
    param([string]$Reason, [string]$App = '')
    if ($App) {
        Write-SeenAgentLog DEBUG ('skip reason=' + $Reason + ' app=' + $App)
    } else {
        Write-SeenAgentLog DEBUG ('skip reason=' + $Reason)
    }
    if ($DryRun) {
        $payload = [pscustomobject][ordered]@{ skipped = $true; reason = $Reason }
        [Console]::Out.WriteLine((ConvertTo-SeenJson -InputObject $payload))
    }
}

function Invoke-SeenCaptureOnce {
    $captureWatch = [System.Diagnostics.Stopwatch]::StartNew()

    # Journal-only modes can name a target window instead of reading the
    # foreground window. The live capture path (no journal) always uses the
    # foreground window.
    $isForegroundCapture = $true
    if ($journalEnabled -and $RawJournalWindowTitle.Trim()) {
        $isForegroundCapture = $false
        $foreground = Find-SeenJournalTargetWindow -TitlePart $RawJournalWindowTitle.Trim() -AppFilter $RawJournalAppFilter -TitleFilter $RawJournalTitleFilter
        if ($null -eq $foreground) {
            Write-SeenSkip -Reason 'target_window_not_found'
            return
        }
    } else {
        $foreground = Get-SeenForegroundInfo
        if (-not $foreground.Ok) {
            Write-SeenSkip -Reason $foreground.Reason
            return
        }
    }

    $app = [string]$foreground.App
    if (-not $app) { $app = 'unknown' }

    if ($foreground.ProcessId -eq $PID) {
        Write-SeenSkip -Reason 'own_agent' -App $app
        return
    }
    if (Test-SeenAppBlacklisted -App $app -Patterns $hardBlacklistApps) {
        Write-SeenSkip -Reason 'seen_or_goldfish_window' -App $app
        return
    }
    if (Test-SeenAppBlacklisted -App $app -Patterns $configBlacklistApps) {
        Write-SeenSkip -Reason 'blacklisted_app' -App $app
        return
    }

    # Journal privacy guards run before the window is read at all: only windows
    # that match the caller's app and title allowlists are ever walked.
    if ($journalEnabled) {
        if ($RawJournalAppFilter.Count -gt 0 -and -not (Test-SeenFilterMatch -App $app -Patterns $RawJournalAppFilter)) {
            Write-SeenSkip -Reason 'journal_app_filter' -App $app
            return
        }
        if ($RawJournalTitleFilter.Count -gt 0 -and -not (Test-SeenTitleFilterMatch -Title $foreground.Title -Patterns $RawJournalTitleFilter)) {
            Write-SeenSkip -Reason 'journal_title_filter' -App $app
            return
        }
    }

    $root = $null
    try {
        $root = [System.Windows.Automation.AutomationElement]::FromHandle($foreground.Handle)
    } catch {
        $root = $null
    }
    if ($null -eq $root) {
        Write-SeenSkip -Reason 'ax_read_failed' -App $app
        return
    }

    $isBrowser = Test-SeenBrowserApp -App $app

    if ($journalEnabled) {
        $raw = Get-SeenUiaRawFrame -Root $root -MaxNodes $MaxNodes -MaxChars $MaxChars -IsBrowser:$isBrowser -UseTargetWindowFocus:(-not $isForegroundCapture)
        if (-not $raw.Ok) {
            Write-SeenSkip -Reason $raw.Reason -App $app
            return
        }
        if ($RawJournalUrlFilter.Count -gt 0 -and -not (Test-SeenDomainAllowed -Domain $raw.Domain -Patterns $RawJournalUrlFilter)) {
            Write-SeenSkip -Reason 'journal_url_filter' -App $app
            return
        }

        $clipboardLine = ''
        $clipboardRedacted = ''
        if ($clipEnabled) {
            $clipboardText = Get-SeenClipboardText
            if ($clipboardText) {
                $protected = Protect-SeenRawText -Text $clipboardText -MaxChars 2000
                if ([int]$protected.Count -gt 0) {
                    Write-SeenAgentLog DEBUG 'clipboard skipped reason=looks_like_secret'
                } else {
                    $clipboardRedacted = [string]$protected.Text
                    $clipboardLine = 'Clipboard: ' + $clipboardRedacted
                }
            }
        }

        $content = [string]$raw.Content
        if ($clipboardLine) {
            if ($content) { $content = $clipboardLine + "`n" + $content } else { $content = $clipboardLine }
        }
        if ($content.Length -gt $MaxChars) { $content = $content.Substring(0, $MaxChars) }
        $content = $content.Trim()
        if (-not $content) {
            Write-SeenSkip -Reason 'empty' -App $app
            return
        }

        $elements = ConvertTo-SeenCaptureElements -Nodes $raw.Nodes
        $frame = New-SeenCaptureFrame -App $app -WindowTitle $foreground.Title -Url $raw.Url -Domain $raw.Domain -Content $content -Focused $raw.Focused -ClientId $clientId -Elements $elements
        $breadcrumb = Get-SeenForegroundBreadcrumb -Foreground $foreground -IsForeground $isForegroundCapture
        $journaledAt = [DateTimeOffset]::FromUnixTimeSeconds([long]$frame.capturedAt).UtcDateTime
        $rowId = 'raw-{0}-{1}-{2:D4}' -f $journaledAt.ToString('yyyyMMddTHHmmssZ'), $PID, ($global:SeenJournalRowsWritten + 1)
        $row = [pscustomobject][ordered]@{
            schemaVersion    = 1
            kind             = 'seen.uia.raw'
            rowId            = $rowId
            capturedAt       = [long]$frame.capturedAt
            capturedAtIso    = $journaledAt.ToString('yyyy-MM-ddTHH:mm:ssZ')
            captureDurationMs = [long]$captureWatch.ElapsedMilliseconds
            walkDurationMs   = [long]$raw.WalkDurationMs
            app              = $app
            processId        = [int]$foreground.ProcessId
            windowTitle      = [string]$foreground.Title
            windowHandle     = [string]$breadcrumb.handle
            captureSource    = $(if ($isForegroundCapture) { 'foreground-window' } else { 'target-window' })
            windowIsForeground = [bool]$isForegroundCapture
            url              = $raw.Url
            domain           = $raw.Domain
            isBrowser        = [bool]$isBrowser
            foreground       = $breadcrumb
            limits           = [pscustomobject][ordered]@{
                maxNodes     = $MaxNodes
                maxChars     = $MaxChars
                depthCap     = $raw.DepthCap
                timeBudgetMs = $raw.TimeBudgetMs
            }
            walk             = [pscustomobject][ordered]@{
                nodeCount  = [int]$raw.NodeCount
                nodeCapped = [bool]$raw.NodeCapped
                timedOut   = [bool]$raw.TimedOut
                redactions = [int]$raw.Redactions
            }
            focused          = $raw.Focused
            focusSource      = [string]$raw.FocusSource
            clipboard        = $clipboardRedacted
            nodes            = $raw.Nodes
            frame            = $frame
        }
        try {
            [void](Write-SeenRawJournalRow -Dir $rawJournalDir -Row $row)
            Write-SeenAgentLog DEBUG ('journaled app=' + $app + ' nodes=' + $raw.NodeCount + ' walkMs=' + $raw.WalkDurationMs)
        } catch {
            # A journal write failure must not lose a normal capture. It is an
            # error for journal mode because a silent gap corrupts the corpus.
            Write-SeenAgentLog ERROR 'raw journal write failed'
            if ($JournalOnly) {
                Write-SeenSkip -Reason 'journal_write_failed' -App $app
                return
            }
        }

        if ($DryRun) {
            $preview = $frame.PSObject.Copy()
            if ($preview.content.Length -gt 500) { $preview.content = $preview.content.Substring(0, 500) }
            [Console]::Out.WriteLine((ConvertTo-SeenJson -InputObject $preview))
            return
        }
        if ($JournalOnly) { return }

        $result = Send-SeenFrame -Endpoint $Endpoint -Token $Token -Frame $frame -TimeoutSec 10
        if ($result.Ok) {
            Write-SeenAgentLog DEBUG ('post status=' + $result.Status)
        } else {
            Write-SeenAgentLog ERROR ('post failed status=' + $result.Status + ' error=' + $result.Error)
        }
        return
    }

    # Normal capture path (no raw journal). It reads the same raw walk the
    # journal uses so the posted frame can carry the control map without a
    # second UIA pass; the journal-specific fields above stay untouched.
    $frame = Get-SeenUiaRawFrame -Root $root -MaxNodes $MaxNodes -MaxChars $MaxChars -IsBrowser:$isBrowser
    if (-not $frame.Ok) {
        Write-SeenSkip -Reason $frame.Reason -App $app
        return
    }
    if ($frame.Domain -and (Test-SeenDomainBlacklisted -Domain $frame.Domain -Patterns $configBlacklistDomains)) {
        Write-SeenSkip -Reason 'blacklisted_domain' -App $app
        return
    }

    $clipboardLine = ''
    if ($clipEnabled) {
        $clipboardText = Get-SeenClipboardText
        if ($clipboardText) {
            if (Test-SeenLooksSecret -Text $clipboardText) {
                Write-SeenAgentLog DEBUG 'clipboard skipped reason=looks_like_secret'
            } else {
                $clipboardLine = 'Clipboard: ' + $clipboardText
            }
        }
    }

    $content = [string]$frame.Content
    if ($clipboardLine) {
        if ($content) {
            $content = $clipboardLine + "`n" + $content
        } else {
            $content = $clipboardLine
        }
    }
    if ($content.Length -gt $MaxChars) { $content = $content.Substring(0, $MaxChars) }
    $content = $content.Trim()
    if (-not $content) {
        Write-SeenSkip -Reason 'empty' -App $app
        return
    }

    if ($frame.Capped) { Write-SeenAgentLog DEBUG 'content hit max chars; frame truncated' }
    if ($frame.TimedOut) { Write-SeenAgentLog DEBUG 'tree walk hit time budget; partial frame' }

    $elements = ConvertTo-SeenCaptureElements -Nodes $frame.Nodes
    $frame = New-SeenCaptureFrame -App $app -WindowTitle $foreground.Title -Url $frame.Url -Domain $frame.Domain -Content $content -Focused $frame.Focused -ClientId $clientId -Elements $elements

    if ($DryRun) {
        $preview = $frame.PSObject.Copy()
        if ($preview.content.Length -gt 500) {
            $preview.content = $preview.content.Substring(0, 500)
        }
        [Console]::Out.WriteLine((ConvertTo-SeenJson -InputObject $preview))
        return
    }

    $result = Send-SeenFrame -Endpoint $Endpoint -Token $Token -Frame $frame -TimeoutSec 10
    if ($result.Ok) {
        $frameId = ''
        if ($null -ne $result.Response -and $result.Response.PSObject.Properties['frameId']) {
            $frameId = [string]$result.Response.frameId
        }
        Write-SeenAgentLog DEBUG ('post status=' + $result.Status + ' frameId=' + $frameId)
    } else {
        Write-SeenAgentLog ERROR ('post failed status=' + $result.Status + ' error=' + $result.Error)
    }
}

# --- Mutex and entry point ----------------------------------------------------

$mutex = $null
$haveMutex = $false
try {
    $mutex = New-Object System.Threading.Mutex($false, 'Local\Seen.Capture.Agent')
    $haveMutex = $mutex.WaitOne(0)
} catch [System.Threading.AbandonedMutexException] {
    $haveMutex = $true
} catch {
    Write-SeenAgentLog ERROR ('mutex failed: ' + $_.Exception.Message)
    if (-not $Quiet) { [Console]::Error.WriteLine('seen capture: could not acquire agent mutex') }
    exit 3
}

if (-not $haveMutex) {
    Write-SeenAgentLog ERROR 'another capture instance is running; exiting'
    if (-not $Quiet) { [Console]::Error.WriteLine('seen capture: another instance is already running') }
    exit 3
}

if ($journalEnabled) {
    Write-SeenAgentLog INFO ('agent started mode=journal intervalSec=' + $IntervalSec + ' maxNodes=' + $MaxNodes + ' frames=' + $RawJournalFrames + ' journalOnly=' + $JournalOnly.IsPresent)
} else {
    Write-SeenAgentLog DEBUG ('agent started mode=' + $(if ($Once) { 'once' } else { 'loop' }) + ' intervalSec=' + $IntervalSec + ' maxNodes=' + $MaxNodes + ' dryRun=' + $DryRun.IsPresent)
}

try {
    if ($journalEnabled -and $RawJournalFrames -gt 0) {
        # Bounded journal run: capture N accepted frames (skips do not count),
        # then exit. Used by the corpus capture driver so one window focus
        # yields a burst of frames from one process.
        $target = $RawJournalFrames
        $maxAttempts = [Math]::Max($target * 10, 10)
        $journaled = 0
        $attempts = 0
        while ($journaled -lt $target -and $attempts -lt $maxAttempts) {
            $before = $global:SeenJournalRowsWritten
            try {
                Invoke-SeenCaptureOnce
            } catch {
                Write-SeenAgentLog ERROR ('capture failed: ' + $_.Exception.Message)
            }
            if ($global:SeenJournalRowsWritten -gt $before) { $journaled++ }
            $attempts++
            if ($journaled -lt $target) { Start-Sleep -Seconds $IntervalSec }
        }
        Write-SeenAgentLog INFO ('journal mode finished frames=' + $journaled + ' attempts=' + $attempts)
    } elseif ($Once) {
        try {
            Invoke-SeenCaptureOnce
        } catch {
            Write-SeenAgentLog ERROR ('capture failed: ' + $_.Exception.Message)
        }
    } else {
        while ($true) {
            try {
                Invoke-SeenCaptureOnce
            } catch {
                Write-SeenAgentLog ERROR ('capture failed: ' + $_.Exception.Message)
            }
            Start-Sleep -Seconds $IntervalSec
        }
    }
} finally {

    Write-SeenAgentLog DEBUG 'agent stopping'
    if ($haveMutex -and $null -ne $mutex) {
        try { [void]$mutex.ReleaseMutex() } catch { }
    }
    if ($null -ne $mutex) {
        try { $mutex.Dispose() } catch { }
    }
}
