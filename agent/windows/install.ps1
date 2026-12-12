# Seen Windows capture agent - installer.
# PowerShell 5.1 compatible. ASCII only, no BOM.
#
# Copies the capture scripts to %LOCALAPPDATA%\Seen\agent, writes agent.json,
# and registers "Seen Capture" at logon. Registering a logon task normally needs
# an elevated shell; when that is denied the installer falls back to an HKCU Run
# entry so a normal user can still install. Uninstall removes both.

[CmdletBinding()]
param(
    [string]$Token = '',
    [string]$Endpoint = 'http://127.0.0.1:7333',
    [int]$IntervalSec = 8,
    [switch]$Uninstall,
    [switch]$Start
)

$ErrorActionPreference = 'Stop'

$taskName = 'Seen Capture'
$runValueName = 'Seen Capture'
$legacyTaskName = 'Koi Capture'
$legacyRunValueName = 'Koi Capture'
$runKeyPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'

$localAppData = [System.Environment]::GetFolderPath([System.Environment+SpecialFolder]::LocalApplicationData)
if (-not $localAppData) {
    [Console]::Error.WriteLine('seen install: could not resolve LOCALAPPDATA')
    exit 2
}
$rootDir = Join-Path $localAppData 'Seen'
$agentDir = Join-Path $rootDir 'agent'
$configFile = Join-Path $rootDir 'agent.json'
$logDir = Join-Path $rootDir 'logs'
$capturePath = Join-Path $agentDir 'capture.ps1'
$separator = [System.IO.Path]::DirectorySeparatorChar

if (-not $agentDir.StartsWith($rootDir + $separator, [System.StringComparison]::OrdinalIgnoreCase)) {
    [Console]::Error.WriteLine('seen install: refusing an unexpected install path')
    exit 2
}

function Invoke-SeenNative {
    param([string]$FilePath, [string[]]$Arguments)
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & $FilePath @Arguments 2>&1 | Out-Null
        return [int]$LASTEXITCODE
    } catch {
        return 1
    } finally {
        $ErrorActionPreference = $previous
    }
}

function Remove-SeenScheduledTask {
    param([string]$Name = '')
    $target = $taskName
    if ($Name) { $target = $Name }
    $exists = $false
    try {
        $task = Get-ScheduledTask -TaskName $target -ErrorAction Stop
        if ($null -ne $task) { $exists = $true }
    } catch {
        $exists = $false
    }
    $removed = $false
    try {
        Unregister-ScheduledTask -TaskName $target -Confirm:$false -ErrorAction Stop
        $removed = $true
    } catch {
        $removed = $false
    }
    if (-not $removed) {
        $code = Invoke-SeenNative -FilePath 'schtasks.exe' -Arguments @('/Delete', '/TN', $target, '/F')
        if ($code -eq 0) { $removed = $true }
    }
    return [pscustomobject]@{ Exists = $exists; Removed = $removed }
}

function Remove-SeenRunEntry {
    param([string]$ValueName = '')
    $target = $runValueName
    if ($ValueName) { $target = $ValueName }
    $exists = $false
    try {
        $entry = Get-ItemProperty -Path $runKeyPath -Name $target -ErrorAction Stop
        if ($null -ne $entry) { $exists = $true }
    } catch {
        $exists = $false
    }
    if ($exists) {
        try {
            Remove-ItemProperty -Path $runKeyPath -Name $target -ErrorAction Stop
            return [pscustomobject]@{ Exists = $true; Removed = $true }
        } catch {
            return [pscustomobject]@{ Exists = $true; Removed = $false }
        }
    }
    return [pscustomobject]@{ Exists = $false; Removed = $false }
}

function Set-SeenPrivateAcl {
    param([string]$Path, [switch]$Directory)
    try {
        $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        if ($Directory) {
            # (OI)(CI) only: files get their own ACE below. Applying an
            # inheritance-only ACE directly to files would leave them with an
            # empty DACL, which breaks reinstalls.
            $code = Invoke-SeenNative -FilePath 'icacls.exe' -Arguments @($Path, '/inheritance:r', '/grant:r', ('*' + $sid + ':(OI)(CI)F'))
        } else {
            $code = Invoke-SeenNative -FilePath 'icacls.exe' -Arguments @($Path, '/inheritance:r', '/grant:r', ('*' + $sid + ':F'))
        }
        return ($code -eq 0)
    } catch {
        return $false
    }
}

# --- Uninstall ----------------------------------------------------------------

if ($Uninstall) {
    $taskResult = Remove-SeenScheduledTask
    $runResult = Remove-SeenRunEntry
    [void](Remove-SeenScheduledTask -Name $legacyTaskName)
    [void](Remove-SeenRunEntry -ValueName $legacyRunValueName)

    $filesRemoved = $false
    if (Test-Path -LiteralPath $agentDir) {
        Remove-Item -LiteralPath $agentDir -Recurse -Force
        $filesRemoved = $true
    }
    $configRemoved = $false
    if (Test-Path -LiteralPath $configFile) {
        Remove-Item -LiteralPath $configFile -Force
        $configRemoved = $true
    }

    Write-Output 'Seen capture agent uninstalled.'
    if ($taskResult.Removed) {
        Write-Output ('  logon task : removed ("' + $taskName + '")')
    } elseif ($taskResult.Exists) {
        Write-Output ('  logon task : still present ("' + $taskName + '"); rerun this script as Administrator')
    } else {
        Write-Output ('  logon task : not found ("' + $taskName + '")')
    }
    if ($runResult.Removed) {
        Write-Output '  run entry  : removed (HKCU)'
    } elseif ($runResult.Exists) {
        Write-Output '  run entry  : still present (HKCU); remove it from Registry Editor'
    } else {
        Write-Output '  run entry  : not found'
    }
    if ($filesRemoved) {
        Write-Output ('  agent dir  : removed (' + $agentDir + ')')
    } else {
        Write-Output ('  agent dir  : not found (' + $agentDir + ')')
    }
    if ($configRemoved) {
        Write-Output ('  config     : removed (' + $configFile + ')')
    } else {
        Write-Output ('  config     : not found (' + $configFile + ')')
    }
    Write-Output ('  logs       : kept at ' + $logDir)
    exit 0
}

# --- Install ------------------------------------------------------------------

$existing = $null
if (Test-Path -LiteralPath $configFile) {
    try {
        $existing = [System.IO.File]::ReadAllText($configFile) | ConvertFrom-Json
    } catch {
        $existing = $null
    }
}

$Token = $Token.Trim()
if (-not $Token -and $null -ne $existing -and $existing.PSObject.Properties['token']) {
    $Token = ([string]$existing.token).Trim()
}
if (-not $Token) {
    [Console]::Error.WriteLine('seen install: -Token is required (on Windows: Get-Content "$env:USERPROFILE\.seen\api-token"; in WSL: cat ~/.seen/api-token)')
    exit 2
}
if ($Token -match '\s') {
    [Console]::Error.WriteLine('seen install: token must not contain whitespace')
    exit 2
}

$Endpoint = $Endpoint.Trim()
while ($Endpoint.EndsWith('/')) {
    $Endpoint = $Endpoint.Substring(0, $Endpoint.Length - 1)
}
if ($Endpoint -notmatch '^(?i)https?://') {
    [Console]::Error.WriteLine('seen install: -Endpoint must be an http(s) URL')
    exit 2
}
if ($IntervalSec -lt 1) { $IntervalSec = 1 }
if ($IntervalSec -gt 3600) { $IntervalSec = 3600 }

$clipboard = $false
$maxChars = 40000
$blacklistApps = @('Seen', 'Koi', 'Goldfish')
$blacklistDomains = @()
if ($null -ne $existing) {
    if ($existing.PSObject.Properties['clipboard'] -and $null -ne $existing.clipboard) {
        $clipboard = [bool]$existing.clipboard
    }
    if ($existing.PSObject.Properties['maxChars'] -and $null -ne $existing.maxChars) {
        $maxChars = [int]$existing.maxChars
    }
    if ($existing.PSObject.Properties['blacklistApps'] -and $null -ne $existing.blacklistApps) {
        $apps = @()
        foreach ($entry in @($existing.blacklistApps)) {
            if (($entry -is [string]) -and ($entry.Trim())) { $apps += $entry.Trim() }
        }
        $blacklistApps = $apps
    }
    if ($existing.PSObject.Properties['blacklistDomains'] -and $null -ne $existing.blacklistDomains) {
        $domains = @()
        foreach ($entry in @($existing.blacklistDomains)) {
            if (($entry -is [string]) -and ($entry.Trim())) { $domains += $entry.Trim() }
        }
        $blacklistDomains = $domains
    }
}
if ($maxChars -lt 200) { $maxChars = 200 }
if ($maxChars -gt 400000) { $maxChars = 400000 }

if (-not (Test-Path -LiteralPath $agentDir)) {
    [void](New-Item -ItemType Directory -Path $agentDir -Force)
}
if (-not (Test-Path -LiteralPath $logDir)) {
    [void](New-Item -ItemType Directory -Path $logDir -Force)
}

$scripts = @('capture.ps1', 'lib.ps1', 'preview.ps1', 'install.ps1')
$copied = @()
foreach ($scriptName in $scripts) {
    $source = Join-Path $PSScriptRoot $scriptName
    $destination = Join-Path $agentDir $scriptName
    if (-not (Test-Path -LiteralPath $source)) { continue }
    if ([System.IO.Path]::GetFullPath($source) -eq [System.IO.Path]::GetFullPath($destination)) { continue }
    # Repair an older, too-tight ACL before overwriting (reinstall case).
    if (Test-Path -LiteralPath $destination) {
        [void](Set-SeenPrivateAcl -Path $destination)
    }
    Copy-Item -LiteralPath $source -Destination $destination -Force
    [void](Set-SeenPrivateAcl -Path $destination)
    $copied += $scriptName
}
foreach ($required in @('capture.ps1', 'lib.ps1', 'preview.ps1')) {
    if (-not (Test-Path -LiteralPath (Join-Path $agentDir $required))) {
        [Console]::Error.WriteLine('seen install: missing script after copy: ' + $required)
        exit 2
    }
}

$configObject = [pscustomobject][ordered]@{
    endpoint         = $Endpoint
    token            = $Token
    intervalSec      = $IntervalSec
    clipboard        = $clipboard
    maxChars         = $maxChars
    blacklistApps    = @($blacklistApps)
    blacklistDomains = @($blacklistDomains)
}
$configJson = ConvertTo-Json -InputObject $configObject -Depth 5
$utf8 = New-Object System.Text.UTF8Encoding($false)
if (Test-Path -LiteralPath $configFile) {
    [void](Set-SeenPrivateAcl -Path $configFile)
}
[System.IO.File]::WriteAllText($configFile, $configJson + [Environment]::NewLine, $utf8)

$dirAcl = Set-SeenPrivateAcl -Path $agentDir -Directory
$configAcl = Set-SeenPrivateAcl -Path $configFile

$arguments = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $capturePath + '"'
# Upgrade path: drop the legacy logon entries so only Seen Capture remains.
[void](Remove-SeenScheduledTask -Name $legacyTaskName)
[void](Remove-SeenRunEntry -ValueName $legacyRunValueName)
$taskRegistered = $false
$taskNote = ''
$taskExists = $false
try {
    $existingTask = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
    if ($null -ne $existingTask) { $taskExists = $true }
} catch {
    $taskExists = $false
}

try {
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arguments
    $trigger = New-ScheduledTaskTrigger -AtLogOn
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -RunLevel Limited -Force -ErrorAction Stop | Out-Null
    $taskRegistered = $true
    $taskNote = 'registered at logon (Task Scheduler)'
} catch {
    $taskError = $_.Exception.Message
    $code = Invoke-SeenNative -FilePath 'schtasks.exe' -Arguments @('/Create', '/TN', $taskName, '/TR', $arguments, '/SC', 'ONLOGON', '/RL', 'LIMITED', '/F')
    if ($code -eq 0) {
        $taskRegistered = $true
        $taskNote = 'registered at logon (schtasks)'
    } elseif ($taskExists) {
        $taskNote = 'existing scheduled task kept (registration needs an elevated shell)'
    } else {
        try {
            if (-not (Test-Path -LiteralPath $runKeyPath)) {
                [void](New-Item -Path $runKeyPath -Force)
            }
            Set-ItemProperty -Path $runKeyPath -Name $runValueName -Value ('powershell.exe ' + $arguments) -ErrorAction Stop
            $taskNote = 'HKCU Run entry "Seen Capture" (scheduled task needs an elevated install)'
        } catch {
            $taskNote = 'FAILED to register a logon entry: ' + $taskError
        }
    }
}

$started = $false
if ($Start) {
    if ($taskRegistered) {
        try {
            Start-ScheduledTask -TaskName $taskName -ErrorAction Stop
            $started = $true
        } catch {
            $code = Invoke-SeenNative -FilePath 'schtasks.exe' -Arguments @('/Run', '/TN', $taskName)
            if ($code -eq 0) { $started = $true }
        }
    }
    if (-not $started) {
        try {
            Start-Process -FilePath 'powershell.exe' -ArgumentList $arguments -WindowStyle Hidden -ErrorAction Stop
            $started = $true
        } catch {
            $started = $false
        }
    }
}

Write-Output 'Seen capture agent installed.'
Write-Output ('  agent dir : ' + $agentDir)
if ($copied.Count -gt 0) {
    Write-Output ('  scripts   : ' + ($copied -join ', '))
} else {
    Write-Output '  scripts   : already up to date (running from the installed copy)'
}
Write-Output ('  config    : ' + $configFile + ' (token set, ' + $Token.Length + ' chars)')
Write-Output ('  endpoint  : ' + $Endpoint)
Write-Output ('  interval  : ' + $IntervalSec + 's')
Write-Output ('  privacy   : clipboard ' + $(if ($clipboard) { 'on' } else { 'off' }) + '; app blacklist: ' + ($blacklistApps -join ', '))
if ($dirAcl -and $configAcl) {
    Write-Output ('  acl       : only ' + [System.Environment]::UserName + ' can read the agent files')
} else {
    Write-Output '  acl       : not tightened (icacls failed); config still relies on your user profile ACL'
}
Write-Output ('  logon     : ' + $taskNote)
if ($Start) {
    if ($started) {
        Write-Output '  started   : yes'
    } else {
        Write-Output '  started   : no (start it manually or use -Start after fixing the logon entry)'
    }
}
Write-Output ('  logs      : ' + $logDir + '\agent.log')
Write-Output 'Uninstall: install.ps1 -Uninstall'

if ($taskNote.StartsWith('FAILED')) { exit 1 }
exit 0
