# Seen Windows capture agent - one-shot human-readable preview.
# PowerShell 5.1 compatible. ASCII only, no BOM. Never posts.

[CmdletBinding()]
param(
    [string]$ConfigPath = '',
    [int]$MaxNodes = 400,
    [int]$MaxChars = 40000,
    [switch]$Clipboard
)

$ErrorActionPreference = 'Stop'
$global:SeenAgentDebug = $false

$libraryPath = Join-Path $PSScriptRoot 'lib.ps1'
if (-not (Test-Path -LiteralPath $libraryPath)) {
    [Console]::Error.WriteLine('seen preview: lib.ps1 is missing next to preview.ps1')
    exit 2
}
try {
    . $libraryPath
} catch {
    [Console]::Error.WriteLine('seen preview: failed to load lib.ps1: ' + $_.Exception.Message)
    exit 2
}

$configFile = Join-Path $env:LOCALAPPDATA 'Seen\agent.json'
if ($ConfigPath) {
    if (-not (Test-Path -LiteralPath $ConfigPath)) {
        [Console]::Error.WriteLine('seen preview: config file not found: ' + $ConfigPath)
        exit 2
    }
    $configFile = $ConfigPath
}
try {
    $config = Read-SeenAgentConfig -Path $configFile
} catch {
    [Console]::Error.WriteLine('seen preview: config parse failed')
    exit 2
}
if (-not $PSBoundParameters.ContainsKey('MaxChars')) { $MaxChars = [int]$config.maxChars }
if ($MaxChars -lt 200) { $MaxChars = 200 }
if ($MaxNodes -lt 1) { $MaxNodes = 1 }

if ($PSBoundParameters.ContainsKey('Clipboard')) {
    $clipEnabled = $Clipboard.IsPresent
} else {
    $clipEnabled = [bool]$config.clipboard
}
$blacklistDomains = @($config.blacklistDomains)

$foreground = Get-SeenForegroundInfo
Write-Output 'Seen capture preview (no POST)'
if (-not $foreground.Ok) {
    Write-Output ('Reason          : ' + $foreground.Reason)
    exit 0
}

$app = [string]$foreground.App
if (-not $app) { $app = 'unknown' }
Write-Output ('App             : ' + $app)
Write-Output ('Window title    : ' + $foreground.Title)

if ($foreground.ProcessId -eq $PID) {
    Write-Output 'Would be skipped: own_agent'
    exit 0
}
if (Test-SeenAppBlacklisted -App $app -Patterns @('Seen', 'Koi', 'Goldfish')) {
    Write-Output 'Would be skipped: seen_or_goldfish_window'
    exit 0
}
if (Test-SeenAppBlacklisted -App $app -Patterns @($config.blacklistApps)) {
    Write-Output 'Would be skipped: blacklisted_app'
    exit 0
}

$root = $null
try {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($foreground.Handle)
} catch {
    $root = $null
}
if ($null -eq $root) {
    Write-Output 'Would be skipped: ax_read_failed'
    exit 0
}

$isBrowser = Test-SeenBrowserApp -App $app
$frame = Get-SeenUiaFrame -Root $root -MaxNodes $MaxNodes -MaxChars $MaxChars -IsBrowser:$isBrowser
if (-not $frame.Ok) {
    Write-Output ('Would be skipped: ' + $frame.Reason)
    exit 0
}

if ($frame.Domain -and (Test-SeenDomainBlacklisted -Domain $frame.Domain -Patterns $blacklistDomains)) {
    Write-Output ('Domain          : ' + $frame.Domain)
    Write-Output 'Would be skipped: blacklisted_domain'
    exit 0
}

if ($frame.Url) {
    Write-Output ('URL             : ' + $frame.Url)
} else {
    Write-Output 'URL             : (none)'
}
if ($frame.Domain) {
    Write-Output ('Domain          : ' + $frame.Domain)
} else {
    Write-Output 'Domain          : (none)'
}
Write-Output ('Tree nodes      : ' + $frame.NodeCount)
Write-Output ('Content chars   : ' + $frame.CharCount)
if ($frame.Capped) { Write-Output 'Capped          : yes (max chars)' }
if ($frame.TimedOut) { Write-Output 'Timed out       : yes (partial tree)' }

if ($null -ne $frame.Focused) {
    $role = [string]$frame.Focused.Role
    if (-not $role) { $role = 'unknown' }
    $name = [string]$frame.Focused.Name
    if (-not $name) { $name = '(unnamed)' }
    Write-Output ('Focused         : ' + $role + ' | ' + $name)
    if ($frame.Focused.Path -and $frame.Focused.Path.Count -gt 0) {
        Write-Output ('Focused path    : ' + ($frame.Focused.Path -join ' > '))
    } else {
        Write-Output 'Focused path    : (none)'
    }
} else {
    Write-Output 'Focused         : (none)'
}

$content = [string]$frame.Content
if ($clipEnabled) {
    $clipboardText = Get-SeenClipboardText
    if ($clipboardText) {
        if (Test-SeenLooksSecret -Text $clipboardText) {
            Write-Output 'Clipboard       : skipped (looks like a secret)'
        } else {
            if ($content) {
                $content = 'Clipboard: ' + $clipboardText + "`n" + $content
            } else {
                $content = 'Clipboard: ' + $clipboardText
            }
            Write-Output 'Clipboard       : included'
        }
    }
}
if ($content.Length -gt $MaxChars) { $content = $content.Substring(0, $MaxChars) }
$content = $content.Trim()
if (-not $content) {
    Write-Output 'Would be skipped: empty'
    exit 0
}

$head = $content
if ($head.Length -gt 2000) { $head = $head.Substring(0, 2000) + '...' }
Write-Output ''
Write-Output ('Content head (' + $content.Length + ' chars total):')
Write-Output $head
