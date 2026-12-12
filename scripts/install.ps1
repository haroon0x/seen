# Seen installer for Windows.
#
# Usage in PowerShell:
#   irm https://raw.githubusercontent.com/haroon0x/seen/main/scripts/install.ps1 | iex
#
# Or download this file, then run it with:
#   powershell -ExecutionPolicy Bypass -File .\install.ps1
#
# What this script does:
#   1. Asks the GitHub API for the latest release of haroon0x/seen.
#   2. Downloads the release asset whose name ends with windows-x64.zip.
#   3. Removes any old copy in %LOCALAPPDATA%\Seen\app, then extracts the new copy there.
#   4. Adds that folder to your user PATH if it is not already there.
#   5. Runs seen.exe help to check that the downloaded program starts.
#
# Requirements: Windows 10 or later, PowerShell 5.1 or later, and internet access.
# Administrator rights are not needed. Only your user PATH is changed.
# Windows may show a warning the first time you run seen.exe because the file is not signed.
# Only choose Run anyway if you downloaded it from github.com/haroon0x/seen and you trust that source.
#
# This script does not call exit at the end, so the irm ... | iex form does not close
# your PowerShell window. Errors use throw. When run with powershell -File, an uncaught
# throw makes PowerShell return a non-zero exit code.

$ErrorActionPreference = 'Stop'

$repo = 'haroon0x/seen'
$apiUrl = "https://api.github.com/repos/$repo/releases/latest"

$localAppData = [System.Environment]::GetFolderPath([System.Environment+SpecialFolder]::LocalApplicationData)
if (-not $localAppData) {
    throw 'seen-install: could not find your local app data folder (%LOCALAPPDATA%).'
}
$installDir = Join-Path (Join-Path $localAppData 'Seen') 'app'
$exePath = Join-Path $installDir 'seen.exe'
if (-not $installDir.EndsWith('\Seen\app', [System.StringComparison]::OrdinalIgnoreCase)) {
    throw ("seen-install: refusing to use an unexpected install folder: " + $installDir)
}

function Test-SeenPathEntry {
    param(
        [string]$PathValue,
        [string]$Directory
    )

    if (-not $PathValue) {
        return $false
    }
    foreach ($part in ($PathValue -split ';')) {
        $trimmed = $part.Trim()
        while ($trimmed.Length -gt 0 -and $trimmed.EndsWith('\')) {
            $trimmed = $trimmed.Substring(0, $trimmed.Length - 1)
        }
        if ($trimmed.Equals($Directory, [System.StringComparison]::OrdinalIgnoreCase)) {
            return $true
        }
    }
    return $false
}

function Add-SeenPathEntry {
    param(
        [string]$PathValue,
        [string]$Directory
    )

    if (Test-SeenPathEntry -PathValue $PathValue -Directory $Directory) {
        return $PathValue
    }
    $trimmedValue = $PathValue
    while ($trimmedValue.Length -gt 0 -and $trimmedValue.EndsWith(';')) {
        $trimmedValue = $trimmedValue.Substring(0, $trimmedValue.Length - 1)
    }
    if (-not $trimmedValue) {
        return $Directory
    }
    return ($trimmedValue + ';' + $Directory)
}

function Invoke-SeenInstall {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'

    Write-Output 'Seen installer for Windows'
    Write-Output ('Install folder: ' + $installDir)
    Write-Output ''

    # Warn only. This installer does not stop a running Seen process.
    $runningProcesses = @(Get-Process -Name 'seen' -ErrorAction SilentlyContinue)
    if ($runningProcesses.Count -gt 0) {
        Write-Warning 'Seen is already running. This installer will not stop it. If extracting files fails because a file is in use, close Seen, then run this installer again.'
    }

    try {
        [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12
    } catch {
        throw ("seen-install: could not turn on TLS 1.2, which the GitHub API requires. Details: " + $_.Exception.Message)
    }

    Write-Output 'Asking GitHub for the latest release...'
    $headers = @{
        'User-Agent' = 'seen-installer'
        'Accept' = 'application/vnd.github+json'
    }
    try {
        $release = Invoke-RestMethod -Uri $apiUrl -Headers $headers -ErrorAction Stop
    } catch {
        throw ("seen-install: could not get the latest release from the GitHub API. Check your internet connection, then run this script again. Details: " + $_.Exception.Message)
    }

    if ($null -eq $release -or $null -eq $release.assets) {
        throw 'seen-install: the GitHub API reply did not include release files. The latest release may not be ready. Try again later.'
    }

    $asset = @($release.assets | Where-Object { $_.name -like '*windows-x64.zip' }) | Select-Object -First 1
    if ($null -eq $asset) {
        throw 'seen-install: the latest release has no file ending with windows-x64.zip. The release may be incomplete. Check https://github.com/haroon0x/seen/releases/latest and try again later.'
    }

    $assetName = [string]$asset.name
    $downloadUrl = [string]$asset.browser_download_url
    if (-not $downloadUrl) {
        throw ("seen-install: release file " + $assetName + " did not include a download address in the GitHub API reply.")
    }
    Write-Output ('Latest release file: ' + $assetName)

    $tempZip = Join-Path ([System.IO.Path]::GetTempPath()) ('seen-' + [System.Guid]::NewGuid().ToString('N') + '.zip')

    try {
        Write-Output 'Downloading the Windows release file...'
        try {
            Invoke-WebRequest -Uri $downloadUrl -OutFile $tempZip -UseBasicParsing -ErrorAction Stop
        } catch {
            throw ("seen-install: download failed for " + $assetName + ". Check your internet connection, then run this script again. Details: " + $_.Exception.Message)
        }

        if (-not (Test-Path -LiteralPath $tempZip)) {
            throw 'seen-install: download finished but the downloaded file was not found.'
        }
        if ((Get-Item -LiteralPath $tempZip).Length -eq 0) {
            throw 'seen-install: download finished but the downloaded file is empty. Run this script again.'
        }

        try {
            if (Test-Path -LiteralPath $installDir) {
                Remove-Item -LiteralPath $installDir -Recurse -Force -ErrorAction Stop
            }
            [void](New-Item -ItemType Directory -Path $installDir -Force -ErrorAction Stop)
        } catch {
            throw ("seen-install: could not replace the old copy in " + $installDir + ". If Seen is running, close it, then run this script again. Details: " + $_.Exception.Message)
        }

        Write-Output 'Extracting files...'
        try {
            Expand-Archive -Path $tempZip -DestinationPath $installDir -Force -ErrorAction Stop
        } catch {
            throw ("seen-install: could not extract " + $assetName + " into " + $installDir + ". The downloaded file may be damaged. Run this script again. Details: " + $_.Exception.Message)
        }

        # The release zip puts seen.exe at the top level. This step also handles
        # a zip that has one top level folder, so older layouts still install.
        if (-not (Test-Path -LiteralPath $exePath)) {
            $nestedDir = $null
            foreach ($child in @(Get-ChildItem -LiteralPath $installDir -Directory)) {
                $candidate = Join-Path $child.FullName 'seen.exe'
                if (Test-Path -LiteralPath $candidate) {
                    $nestedDir = $child.FullName
                    break
                }
            }
            if ($null -eq $nestedDir) {
                throw ("seen-install: the extracted files do not contain seen.exe in " + $installDir + ". The downloaded file may be damaged or may have the wrong layout. Run this script again.")
            }
            try {
                foreach ($item in @(Get-ChildItem -LiteralPath $nestedDir -Force)) {
                    Move-Item -LiteralPath $item.FullName -Destination $installDir -Force -ErrorAction Stop
                }
                Remove-Item -LiteralPath $nestedDir -Recurse -Force -ErrorAction Stop
            } catch {
                throw ("seen-install: could not move the extracted files into place in " + $installDir + ". Details: " + $_.Exception.Message)
            }
        }
    } finally {
        if (Test-Path -LiteralPath $tempZip) {
            try {
                Remove-Item -LiteralPath $tempZip -Force -ErrorAction Stop
            } catch {
                Write-Warning ("seen-install: could not delete the temporary download file " + $tempZip + ": " + $_.Exception.Message)
            }
        }
    }

    if (-not (Test-Path -LiteralPath $exePath)) {
        throw ("seen-install: seen.exe was not found at " + $exePath + " after extraction. The download may be incomplete. Run this script again.")
    }

    try {
        $userPath = [System.Environment]::GetEnvironmentVariable('Path', [System.EnvironmentVariableTarget]::User)
        if ($null -eq $userPath) {
            $userPath = ''
        }
        if (Test-SeenPathEntry -PathValue $userPath -Directory $installDir) {
            Write-Output ('User PATH already includes ' + $installDir)
        } else {
            $newUserPath = Add-SeenPathEntry -PathValue $userPath -Directory $installDir
            [System.Environment]::SetEnvironmentVariable('Path', $newUserPath, [System.EnvironmentVariableTarget]::User)
            Write-Output ('Added to user PATH: ' + $installDir)
        }
        $sessionPath = $env:Path
        if ($null -eq $sessionPath) {
            $sessionPath = ''
        }
        $env:Path = Add-SeenPathEntry -PathValue $sessionPath -Directory $installDir
    } catch {
        throw ("seen-install: files were installed in " + $installDir + ", but the user PATH could not be updated. Add that folder to your user PATH manually, or run seen.exe by its full path. Details: " + $_.Exception.Message)
    }

    Write-Output ('Smoke check: running ' + $exePath + ' help')
    & $exePath help
    $smokeCode = $LASTEXITCODE
    if ($smokeCode -ne 0) {
        throw ("seen-install: smoke check failed. seen.exe help exited with code " + $smokeCode + ". Files are in " + $installDir + ", but the program did not start correctly. Windows may be blocking the unsigned file. Check the file source, then try running seen.exe help yourself.")
    }

    Write-Output ''
    Write-Output 'Seen is installed.'
    Write-Output ('  folder:  ' + $installDir)
    Write-Output ('  program: ' + $exePath)
    Write-Output ''
    Write-Output 'Next steps:'
    Write-Output '  1. Open a new terminal window if seen is not found. PATH changes apply to new terminal windows.'
    Write-Output '  2. Run: seen help'
    Write-Output '  3. Run: seen serve'
    Write-Output '     This starts the Seen daemon and web UI and prints the local address.'

    $agentInstaller = Join-Path $installDir 'agent\windows\install.ps1'
    if (Test-Path -LiteralPath $agentInstaller) {
        Write-Output '  4. For Windows screen capture, run the capture agent installer from the agent folder:'
        Write-Output ('     powershell -ExecutionPolicy Bypass -File "' + $agentInstaller + '" -Token YOUR_TOKEN')
        Write-Output '     To get a token, run: seen token --show'
        Write-Output '     Replace YOUR_TOKEN with the token printed by seen token --show.'
    } else {
        Write-Output '  4. The capture agent installer was not found in the agent folder in this download.'
    }

    Write-Output ''
    Write-Output 'Note: Windows may warn the first time you run seen.exe because it is not signed. Only continue if you downloaded it from github.com/haroon0x/seen.'
}

Invoke-SeenInstall
