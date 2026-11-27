param (
    [Parameter(Mandatory = $true)]
    [ValidateSet('Inspect', 'Apply', 'Restore')]
    [string]$Action,

    [Parameter(Mandatory = $false)]
    [string]$TargetPath = '',

    [Parameter(Mandatory = $false)]
    [string]$CreateDirectory = '1',

    [Parameter(Mandatory = $false)]
    [string]$ApplyChromiumPolicies = '1',

    [Parameter(Mandatory = $false)]
    [string]$UpdateFirefox = '1',

    [Parameter(Mandatory = $false)]
    [string]$CloseBrowsers = '0'
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

$DownloadsGuid = '{374DE290-123F-4565-9164-39C4925E467B}'
$UserShellFoldersReg = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders'
$ShellFoldersReg = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders'

$ChromiumPolicies = @(
    @{ Browser = 'Google Chrome'; Key = 'chrome'; RegPath = 'HKLM:\SOFTWARE\Policies\Google\Chrome'; UserRegPath = 'HKCU:\SOFTWARE\Policies\Google\Chrome' },
    @{ Browser = 'Microsoft Edge'; Key = 'edge'; RegPath = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge'; UserRegPath = 'HKCU:\SOFTWARE\Policies\Microsoft\Edge' },
    @{ Browser = 'Brave'; Key = 'brave'; RegPath = 'HKLM:\SOFTWARE\Policies\BraveSoftware\Brave'; UserRegPath = 'HKCU:\SOFTWARE\Policies\BraveSoftware\Brave' },
    @{ Browser = 'Opera'; Key = 'opera'; RegPath = 'HKLM:\SOFTWARE\Policies\Opera Software'; UserRegPath = 'HKCU:\SOFTWARE\Policies\Opera Software' },
    @{ Browser = 'Vivaldi'; Key = 'vivaldi'; RegPath = 'HKLM:\SOFTWARE\Policies\Vivaldi'; UserRegPath = 'HKCU:\SOFTWARE\Policies\Vivaldi' }
)

$BrowserProcessNames = @('chrome', 'msedge', 'brave', 'opera', 'vivaldi', 'firefox')

function Get-LocalDrivesInfo {
    $drives = @()
    try {
        $fsDrives = [System.IO.DriveInfo]::GetDrives() | Where-Object {
            $_.IsReady -and ($_.DriveType -eq [System.IO.DriveType]::Fixed -or $_.DriveType -eq [System.IO.DriveType]::Removable)
        }
        foreach ($d in $fsDrives) {
            $letter = $d.Name.TrimEnd('\')
            $drives += [ordered]@{
                letter = $letter
                root = $d.Name
                label = if ([string]::IsNullOrWhiteSpace($d.VolumeLabel)) { 'Disco Local' } else { $d.VolumeLabel }
                driveType = $d.DriveType.ToString()
                totalBytes = [int64]$d.TotalSize
                freeBytes = [int64]$d.AvailableFreeSpace
                isSystem = ($letter.ToUpperInvariant() -eq ($env:SystemDrive.ToUpperInvariant()))
            }
        }
    } catch {}
    return $drives
}

function Get-CurrentDownloadsKnownFolder {
    $rawValue = ''
    $expandedValue = ''
    try {
        if (Test-Path -LiteralPath $UserShellFoldersReg) {
            $props = Get-ItemProperty -LiteralPath $UserShellFoldersReg -Name $DownloadsGuid -ErrorAction SilentlyContinue
            if ($props -and $null -ne $props.$DownloadsGuid) {
                $rawValue = [string]$props.$DownloadsGuid
                $expandedValue = [Environment]::ExpandEnvironmentVariables($rawValue)
            }
        }
    } catch {}

    if ([string]::IsNullOrWhiteSpace($expandedValue)) {
        $expandedValue = Join-Path $env:USERPROFILE 'Downloads'
        $rawValue = '%USERPROFILE%\Downloads'
    }

    return [ordered]@{
        raw = $rawValue
        expanded = $expandedValue
    }
}

function Get-ChromiumPoliciesStatus {
    $list = @()
    foreach ($item in $ChromiumPolicies) {
        $currentVal = $null
        $exists = $false
        $errorMsg = $null
        try {
            if (Test-Path -LiteralPath $item.RegPath) {
                $prop = Get-ItemProperty -LiteralPath $item.RegPath -Name 'DownloadDirectory' -ErrorAction SilentlyContinue
                if ($prop -and $null -ne $prop.DownloadDirectory) {
                    $currentVal = [string]$prop.DownloadDirectory
                    $exists = $true
                }
            }
            if (-not $exists -and (Test-Path -LiteralPath $item.UserRegPath)) {
                $propU = Get-ItemProperty -LiteralPath $item.UserRegPath -Name 'DownloadDirectory' -ErrorAction SilentlyContinue
                if ($propU -and $null -ne $propU.DownloadDirectory) {
                    $currentVal = [string]$propU.DownloadDirectory
                    $exists = $true
                }
            }
        } catch {
            $errorMsg = $_.Exception.Message
        }
        $list += [ordered]@{
            browser = $item.Browser
            key = $item.Key
            regPath = $item.RegPath
            configured = $exists
            downloadDirectory = $currentVal
            error = $errorMsg
        }
    }
    return $list
}

function Get-FirefoxProfilesInfo {
    $profilesRoot = Join-Path $env:APPDATA 'Mozilla\Firefox\Profiles'
    $profiles = @()
    if (-not (Test-Path -LiteralPath $profilesRoot)) {
        return [ordered]@{
            profilesRoot = $profilesRoot
            exists = $false
            profiles = @()
        }
    }

    $dirs = Get-ChildItem -LiteralPath $profilesRoot -Directory -ErrorAction SilentlyContinue
    foreach ($dir in $dirs) {
        $userJsPath = Join-Path $dir.FullName 'user.js'
        $hasUserJs = Test-Path -LiteralPath $userJsPath
        $configuredDir = $null
        $folderList = $null

        if ($hasUserJs) {
            try {
                $content = Get-Content -LiteralPath $userJsPath -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
                if ($content) {
                    if ($content -match 'user_pref\(\s*"browser\.download\.folderList"\s*,\s*(\d+)\s*\)\s*;') {
                        $folderList = [int]$Matches[1]
                    }
                    if ($content -match 'user_pref\(\s*"browser\.download\.dir"\s*,\s*"([^"]*)"\s*\)\s*;') {
                        $configuredDir = $Matches[1].Replace('\\', '\')
                    }
                }
            } catch {}
        }

        $profiles += [ordered]@{
            name = $dir.Name
            path = $dir.FullName
            userJsPath = $userJsPath
            hasUserJs = $hasUserJs
            folderList = $folderList
            downloadDir = $configuredDir
        }
    }

    return [ordered]@{
        profilesRoot = $profilesRoot
        exists = $true
        profiles = $profiles
    }
}

function Get-RunningBrowsers {
    $running = @()
    foreach ($procName in $BrowserProcessNames) {
        try {
            $procs = Get-Process -Name $procName -ErrorAction SilentlyContinue
            if ($procs) {
                $running += [ordered]@{
                    processName = $procName
                    count = @($procs).Count
                }
            }
        } catch {}
    }
    return $running
}

function Close-RunningBrowsers {
    $closed = @()
    $errors = @()
    foreach ($procName in $BrowserProcessNames) {
        try {
            $procs = Get-Process -Name $procName -ErrorAction SilentlyContinue
            if ($procs) {
                $count = @($procs).Count
                $procs | Stop-Process -Force -ErrorAction Stop
                $closed += [ordered]@{
                    processName = $procName
                    count = $count
                }
            }
        } catch {
            $errors += "Erro ao encerrar '$procName': $($_.Exception.Message)"
        }
    }
    if ($closed.Count -gt 0) {
        Start-Sleep -Milliseconds 600
    }
    return [ordered]@{
        closed = $closed
        errors = $errors
    }
}

function Set-WindowsDownloadsKnownFolder {
    param(
        [string]$NewPath,
        [bool]$UseExpandStringDefault = $false
    )

    try {
        if (-not (Test-Path -LiteralPath $UserShellFoldersReg)) {
            New-Item -Path $UserShellFoldersReg -Force | Out-Null
        }

        $regKind = if ($UseExpandStringDefault) {
            [Microsoft.Win32.RegistryValueKind]::ExpandString
        } else {
            [Microsoft.Win32.RegistryValueKind]::String
        }

        $regKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders', $true)
        if ($null -eq $regKey) {
            throw 'Não foi possível abrir a chave HKCU User Shell Folders para escrita.'
        }
        try {
            $regKey.SetValue($DownloadsGuid, $NewPath, $regKind)
        } finally {
            $regKey.Close()
        }

        $expanded = [Environment]::ExpandEnvironmentVariables($NewPath)
        if (Test-Path -LiteralPath $ShellFoldersReg) {
            Set-ItemProperty -LiteralPath $ShellFoldersReg -Name $DownloadsGuid -Value $expanded -Type String -ErrorAction SilentlyContinue
        }

        return [ordered]@{
            updated = $true
            path = $NewPath
            expandedPath = $expanded
            error = $null
        }
    } catch {
        return [ordered]@{
            updated = $false
            path = $NewPath
            expandedPath = $null
            error = $_.Exception.Message
        }
    }
}

function Update-ChromiumPreferencesJson {
    param(
        [string]$DownloadPath
    )

    $roots = @(
        @{ Browser = 'Google Chrome'; Root = (Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'); SingleProfile = $false },
        @{ Browser = 'Microsoft Edge'; Root = (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\User Data'); SingleProfile = $false },
        @{ Browser = 'Brave'; Root = (Join-Path $env:LOCALAPPDATA 'BraveSoftware\Brave-Browser\User Data'); SingleProfile = $false },
        @{ Browser = 'Vivaldi'; Root = (Join-Path $env:LOCALAPPDATA 'Vivaldi\User Data'); SingleProfile = $false },
        @{ Browser = 'Opera'; Root = (Join-Path $env:APPDATA 'Opera Software\Opera Stable'); SingleProfile = $true },
        @{ Browser = 'Opera GX'; Root = (Join-Path $env:APPDATA 'Opera Software\Opera GX Stable'); SingleProfile = $true }
    )

    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $updatedCount = 0
    $errors = @()

    foreach ($entry in $roots) {
        if (-not (Test-Path -LiteralPath $entry.Root)) { continue }

        $prefFiles = @()
        if ($entry.SingleProfile) {
            $pf = Join-Path $entry.Root 'Preferences'
            if (Test-Path -LiteralPath $pf) { $prefFiles += $pf }
        } else {
            $profileDirs = Get-ChildItem -LiteralPath $entry.Root -Directory -ErrorAction SilentlyContinue | Where-Object {
                $_.Name -eq 'Default' -or $_.Name -like 'Profile *'
            }
            foreach ($pd in $profileDirs) {
                $pf = Join-Path $pd.FullName 'Preferences'
                if (Test-Path -LiteralPath $pf) { $prefFiles += $pf }
            }
        }

        foreach ($prefPath in $prefFiles) {
            try {
                $rawJson = [System.IO.File]::ReadAllText($prefPath, $utf8NoBom)
                if ([string]::IsNullOrWhiteSpace($rawJson)) { continue }
                $obj = $rawJson | ConvertFrom-Json -ErrorAction Stop

                if ($null -eq $obj.PSObject.Properties['download']) {
                    $obj | Add-Member -NotePropertyName 'download' -NotePropertyValue ([PSCustomObject]@{})
                }
                if ($null -eq $obj.download.PSObject.Properties['default_directory']) {
                    $obj.download | Add-Member -NotePropertyName 'default_directory' -NotePropertyValue $DownloadPath
                } else {
                    $obj.download.default_directory = $DownloadPath
                }
                if ($null -eq $obj.download.PSObject.Properties['directory_upgrade']) {
                    $obj.download | Add-Member -NotePropertyName 'directory_upgrade' -NotePropertyValue $true
                } else {
                    $obj.download.directory_upgrade = $true
                }

                if ($null -eq $obj.PSObject.Properties['savefile']) {
                    $obj | Add-Member -NotePropertyName 'savefile' -NotePropertyValue ([PSCustomObject]@{})
                }
                if ($null -eq $obj.savefile.PSObject.Properties['default_directory']) {
                    $obj.savefile | Add-Member -NotePropertyName 'default_directory' -NotePropertyValue $DownloadPath
                } else {
                    $obj.savefile.default_directory = $DownloadPath
                }

                $newJson = $obj | ConvertTo-Json -Depth 100 -Compress
                [System.IO.File]::WriteAllText($prefPath, $newJson, $utf8NoBom)
                $updatedCount++
            } catch {
                $errors += "$($entry.Browser) Preferences: $($_.Exception.Message)"
            }
        }
    }

    return [ordered]@{
        updatedCount = $updatedCount
        errors = $errors
    }
}

function Update-FirefoxUserJs {
    param(
        [string]$DownloadPath,
        [bool]$RemoveOnly = $false
    )

    $profilesRoot = Join-Path $env:APPDATA 'Mozilla\Firefox\Profiles'
    $updatedProfiles = @()
    $errors = @()

    if (-not (Test-Path -LiteralPath $profilesRoot)) {
        return [ordered]@{
            profilesFound = 0
            updatedCount = 0
            profiles = @()
            errors = @()
        }
    }

    $dirs = Get-ChildItem -LiteralPath $profilesRoot -Directory -ErrorAction SilentlyContinue
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $escapedPath = $DownloadPath.Replace('\', '\\').Replace('"', '\"')

    foreach ($dir in $dirs) {
        $userJsPath = Join-Path $dir.FullName 'user.js'
        $prefsJsPath = Join-Path $dir.FullName 'prefs.js'
        try {
            $lines = @()
            if (Test-Path -LiteralPath $userJsPath) {
                $existingLines = Get-Content -LiteralPath $userJsPath -Encoding UTF8 -ErrorAction Stop
                if ($null -ne $existingLines) {
                    $lines = @($existingLines | Where-Object {
                        $_ -notmatch 'user_pref\(\s*"browser\.download\.folderList"\s*,' -and
                        $_ -notmatch 'user_pref\(\s*"browser\.download\.dir"\s*,' -and
                        $_ -notmatch 'user_pref\(\s*"browser\.download\.lastDir"\s*,'
                    })
                }
            } elseif (-not $RemoveOnly) {
                $lines = @()
            }

            if (-not $RemoveOnly -or (Test-Path -LiteralPath $userJsPath)) {
                if (-not $RemoveOnly) {
                    $lines += "user_pref(""browser.download.folderList"", 2);"
                    $lines += "user_pref(""browser.download.dir"", ""$escapedPath"");"
                    $lines += "user_pref(""browser.download.lastDir"", ""$escapedPath"");"
                }

                $outputContent = ($lines -join [Environment]::NewLine)
                if ($lines.Count -gt 0) {
                    $outputContent += [Environment]::NewLine
                }
                [System.IO.File]::WriteAllText($userJsPath, $outputContent, $utf8NoBom)
            }

            # Atualiza também prefs.js diretamente caso exista
            if (Test-Path -LiteralPath $prefsJsPath) {
                $pLines = @()
                $existingPrefs = Get-Content -LiteralPath $prefsJsPath -Encoding UTF8 -ErrorAction SilentlyContinue
                if ($null -ne $existingPrefs) {
                    $pLines = @($existingPrefs | Where-Object {
                        $_ -notmatch 'user_pref\(\s*"browser\.download\.folderList"\s*,' -and
                        $_ -notmatch 'user_pref\(\s*"browser\.download\.dir"\s*,' -and
                        $_ -notmatch 'user_pref\(\s*"browser\.download\.lastDir"\s*,'
                    })
                }
                if (-not $RemoveOnly) {
                    $pLines += "user_pref(""browser.download.folderList"", 2);"
                    $pLines += "user_pref(""browser.download.dir"", ""$escapedPath"");"
                    $pLines += "user_pref(""browser.download.lastDir"", ""$escapedPath"");"
                }
                $pOut = ($pLines -join [Environment]::NewLine)
                if ($pLines.Count -gt 0) { $pOut += [Environment]::NewLine }
                [System.IO.File]::WriteAllText($prefsJsPath, $pOut, $utf8NoBom)
            }

            $updatedProfiles += [ordered]@{
                name = $dir.Name
                userJsPath = $userJsPath
                status = if ($RemoveOnly) { 'cleaned' } else { 'updated' }
            }
        } catch {
            $errors += "Firefox ($($dir.Name)): $($_.Exception.Message)"
        }
    }

    return [ordered]@{
        profilesFound = @($dirs).Count
        updatedCount = $updatedProfiles.Count
        profiles = $updatedProfiles
        errors = $errors
    }
}

# ==============================================================================
# EXECUÇÃO DAS AÇÕES
# ==============================================================================
switch ($Action) {
    'Inspect' {
        $knownFolder = Get-CurrentDownloadsKnownFolder
        $chromiumPolicies = Get-ChromiumPoliciesStatus
        $firefoxInfo = Get-FirefoxProfilesInfo
        $runningBrowsers = Get-RunningBrowsers
        $drives = Get-LocalDrivesInfo

        $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

        $result = [ordered]@{
            success = $true
            action = 'Inspect'
            isAdmin = $isAdmin
            targetPath = $knownFolder.expanded
            knownFolder = $knownFolder
            appliedPolicies = $chromiumPolicies
            firefox = $firefoxInfo
            firefoxProfiles = $firefoxInfo.profiles.Count
            runningBrowsers = $runningBrowsers
            drives = $drives
        }
        $result | ConvertTo-Json -Depth 6 -Compress
    }

    'Apply' {
        if ([string]::IsNullOrWhiteSpace($TargetPath)) {
            [ordered]@{
                success = $false
                action = 'Apply'
                error = 'O caminho de destino (TargetPath) é obrigatório.'
            } | ConvertTo-Json -Depth 4 -Compress
            exit 1
        }

        $cleanPath = $TargetPath.Trim().TrimEnd('\')
        if ($cleanPath -match '^[A-Za-z]:$') {
            $cleanPath = "$cleanPath\"
        }

        $errors = @()

        # 1. Garantia do Diretório
        if (-not (Test-Path -LiteralPath $cleanPath)) {
            if ($CreateDirectory -eq '1' -or $CreateDirectory -eq 'true') {
                try {
                    New-Item -Path $cleanPath -ItemType Directory -Force | Out-Null
                } catch {
                    [ordered]@{
                        success = $false
                        action = 'Apply'
                        targetPath = $cleanPath
                        error = "Falha ao criar a pasta de destino '$cleanPath': $($_.Exception.Message)"
                    } | ConvertTo-Json -Depth 4 -Compress
                    exit 1
                }
            } else {
                [ordered]@{
                    success = $false
                    action = 'Apply'
                    targetPath = $cleanPath
                    error = "A pasta de destino '$cleanPath' não existe e a criação automática está desativada."
                } | ConvertTo-Json -Depth 4 -Compress
                exit 1
            }
        }

        # 2. Fechar navegadores se solicitado
        $closedResult = [ordered]@{ closed = @(); errors = @() }
        if ($CloseBrowsers -eq '1' -or $CloseBrowsers -eq 'true') {
            $closedResult = Close-RunningBrowsers
            if ($closedResult.errors.Count -gt 0) {
                $errors += $closedResult.errors
            }
        }

        # 3. Atualizar Known Folder Downloads do Windows
        $knownFolderResult = Set-WindowsDownloadsKnownFolder -NewPath $cleanPath -UseExpandStringDefault:$false
        if (-not $knownFolderResult.updated -and $knownFolderResult.error) {
            $errors += "Known Folder Downloads: $($knownFolderResult.error)"
        }

        # 4. Políticas Chromium (HKLM + HKCU)
        $appliedPolicies = @()
        if ($ApplyChromiumPolicies -eq '1' -or $ApplyChromiumPolicies -eq 'true') {
            foreach ($item in $ChromiumPolicies) {
                $hklmOk = $false
                $hkcuOk = $false
                $lastErr = $null

                try {
                    if (-not (Test-Path -LiteralPath $item.RegPath)) {
                        New-Item -Path $item.RegPath -Force | Out-Null
                    }
                    Set-ItemProperty -LiteralPath $item.RegPath -Name 'DownloadDirectory' -Value $cleanPath -Type String -Force
                    $hklmOk = $true
                } catch {
                    $lastErr = $_.Exception.Message
                }

                try {
                    if (-not (Test-Path -LiteralPath $item.UserRegPath)) {
                        New-Item -Path $item.UserRegPath -Force | Out-Null
                    }
                    Set-ItemProperty -LiteralPath $item.UserRegPath -Name 'DownloadDirectory' -Value $cleanPath -Type String -Force
                    $hkcuOk = $true
                } catch {
                    if (-not $lastErr) { $lastErr = $_.Exception.Message }
                }

                $okPolicy = $hklmOk -or $hkcuOk
                if (-not $okPolicy -and $lastErr) {
                    $errors += "$($item.Browser): $lastErr"
                }

                $appliedPolicies += [ordered]@{
                    browser = $item.Browser
                    key = $item.Key
                    regPath = if ($hklmOk) { $item.RegPath } else { $item.UserRegPath }
                    applied = $okPolicy
                    error = if ($okPolicy) { $null } else { $lastErr }
                }
            }
        }

        # 5. Atualiza também o Preferences JSON dos perfis Chromium/Opera/Vivaldi diretamente
        $prefsRes = Update-ChromiumPreferencesJson -DownloadPath $cleanPath
        if ($prefsRes.errors.Count -gt 0) {
            $errors += $prefsRes.errors
        }

        # 6. Configuração do Mozilla Firefox
        $firefoxResult = [ordered]@{ profilesFound = 0; updatedCount = 0; profiles = @(); errors = @() }
        if ($UpdateFirefox -eq '1' -or $UpdateFirefox -eq 'true') {
            $firefoxResult = Update-FirefoxUserJs -DownloadPath $cleanPath -RemoveOnly:$false
            if ($firefoxResult.errors.Count -gt 0) {
                $errors += $firefoxResult.errors
            }
        }

        $anyPolicySucceeded = @($appliedPolicies | Where-Object { $_.applied }).Count -gt 0
        $overallSuccess = $knownFolderResult.updated -or $anyPolicySucceeded -or ($prefsRes.updatedCount -gt 0) -or ($firefoxResult.updatedCount -gt 0)

        $result = [ordered]@{
            success = $overallSuccess
            action = 'Apply'
            targetPath = $cleanPath
            knownFolder = $knownFolderResult
            appliedPolicies = $appliedPolicies
            chromiumProfilesUpdated = $prefsRes.updatedCount
            firefoxProfiles = $firefoxResult.updatedCount
            firefoxDetails = $firefoxResult
            closedProcesses = $closedResult.closed
            errors = $errors
        }
        $result | ConvertTo-Json -Depth 6 -Compress
    }

    'Restore' {
        $errors = @()

        # 1. Fechar navegadores se solicitado
        $closedResult = [ordered]@{ closed = @(); errors = @() }
        if ($CloseBrowsers -eq '1' -or $CloseBrowsers -eq 'true') {
            $closedResult = Close-RunningBrowsers
            if ($closedResult.errors.Count -gt 0) {
                $errors += $closedResult.errors
            }
        }

        # 2. Restaurar Known Folder Downloads para %USERPROFILE%\Downloads
        $defaultDownloads = Join-Path $env:USERPROFILE 'Downloads'
        if (-not (Test-Path -LiteralPath $defaultDownloads)) {
            try { New-Item -Path $defaultDownloads -ItemType Directory -Force | Out-Null } catch {}
        }
        $knownFolderResult = Set-WindowsDownloadsKnownFolder -NewPath '%USERPROFILE%\Downloads' -UseExpandStringDefault:$true
        if (-not $knownFolderResult.updated -and $knownFolderResult.error) {
            $errors += "Known Folder Downloads: $($knownFolderResult.error)"
        }

        # 3. Remover DownloadDirectory das políticas Chromium (HKLM e HKCU)
        $removedPolicies = @()
        foreach ($item in $ChromiumPolicies) {
            $removedAny = $false
            $lastErr = $null
            foreach ($rp in @($item.RegPath, $item.UserRegPath)) {
                try {
                    if (Test-Path -LiteralPath $rp) {
                        $prop = Get-ItemProperty -LiteralPath $rp -Name 'DownloadDirectory' -ErrorAction SilentlyContinue
                        if ($prop -and $null -ne $prop.DownloadDirectory) {
                            Remove-ItemProperty -LiteralPath $rp -Name 'DownloadDirectory' -Force -ErrorAction Stop
                            $removedAny = $true
                        }
                    }
                } catch {
                    $lastErr = $_.Exception.Message
                }
            }
            if ($lastErr -and -not $removedAny) {
                $errors += "$($item.Browser): $lastErr"
            }
            $removedPolicies += [ordered]@{
                browser = $item.Browser
                key = $item.Key
                regPath = $item.RegPath
                removed = $removedAny
                hadKey = $removedAny
                error = if ($removedAny) { $null } else { $lastErr }
            }
        }

        # 4. Restaura Preferences JSON dos perfis Chromium/Opera/Vivaldi
        $prefsRes = Update-ChromiumPreferencesJson -DownloadPath $defaultDownloads
        if ($prefsRes.errors.Count -gt 0) {
            $errors += $prefsRes.errors
        }

        # 5. Limpar user.js e prefs.js do Firefox
        $firefoxResult = Update-FirefoxUserJs -DownloadPath '' -RemoveOnly:$true
        if ($firefoxResult.errors.Count -gt 0) {
            $errors += $firefoxResult.errors
        }

        $result = [ordered]@{
            success = $knownFolderResult.updated
            action = 'Restore'
            targetPath = $defaultDownloads
            knownFolder = $knownFolderResult
            appliedPolicies = $removedPolicies
            chromiumProfilesUpdated = $prefsRes.updatedCount
            firefoxProfiles = $firefoxResult.updatedCount
            firefoxDetails = $firefoxResult
            closedProcesses = $closedResult.closed
            errors = $errors
        }
        $result | ConvertTo-Json -Depth 6 -Compress
    }
}
