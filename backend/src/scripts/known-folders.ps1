param (
    [Parameter(Mandatory = $true)]
    [ValidateSet('Inspect', 'SetKnownFolder', 'NotifyShell', 'BrowseFolder')]
    [string]$Action,

    [Parameter(Mandatory = $false)]
    [string]$FolderKey = '',

    [Parameter(Mandatory = $false)]
    [string]$TargetPath = '',

    [Parameter(Mandatory = $false)]
    [string]$OldPath = '',

    [Parameter(Mandatory = $false)]
    [string]$UseEnvVarDefault = '0',

    [Parameter(Mandatory = $false)]
    [string]$RestartExplorer = '0',

    [Parameter(Mandatory = $false)]
    [string]$InitialPath = ''
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

# ==============================================================================
# Win32 Native P/Invoke: SHGetKnownFolderPath, SHSetKnownFolderPath, SHChangeNotify
# ==============================================================================
$nativeCode = @"
using System;
using System.Runtime.InteropServices;

public static class DcTiKnownFoldersWin32
{
    public const uint KF_FLAG_DEFAULT = 0x00000000;
    public const uint KF_FLAG_DONT_VERIFY = 0x00004000;

    public const uint SHCNE_UPDATEDIR = 0x00001000;
    public const uint SHCNE_UPDATEITEM = 0x00002000;
    public const uint SHCNE_ASSOCCHANGED = 0x08000000;

    public const uint SHCNF_IDLIST = 0x0000;
    public const uint SHCNF_PATHW = 0x0005;
    public const uint SHCNF_FLUSH = 0x1000;

    private const uint WM_SETTINGCHANGE = 0x001A;
    private const uint SMTO_ABORTIFHUNG = 0x0002;
    private static readonly IntPtr HWND_BROADCAST = new IntPtr(0xffff);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SHGetKnownFolderPath(
        ref Guid rfid,
        uint dwFlags,
        IntPtr hToken,
        out IntPtr ppszPath
    );

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SHSetKnownFolderPath(
        ref Guid rfid,
        uint dwFlags,
        IntPtr hToken,
        [MarshalAs(UnmanagedType.LPWStr)] string pszPath
    );

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    public static extern void SHChangeNotify(
        uint wEventId,
        uint uFlags,
        [MarshalAs(UnmanagedType.LPWStr)] string dwItem1,
        [MarshalAs(UnmanagedType.LPWStr)] string dwItem2
    );

    [DllImport("shell32.dll")]
    public static extern void SHChangeNotify(
        uint wEventId,
        uint uFlags,
        IntPtr dwItem1,
        IntPtr dwItem2
    );

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr SendMessageTimeoutW(
        IntPtr hWnd,
        uint Msg,
        UIntPtr wParam,
        string lParam,
        uint fuFlags,
        uint uTimeout,
        out UIntPtr lpdwResult
    );

    public static string GetKnownFolderPath(string guidString, out int hresult)
    {
        Guid guid = new Guid(guidString);
        IntPtr outPath = IntPtr.Zero;
        hresult = SHGetKnownFolderPath(ref guid, KF_FLAG_DONT_VERIFY, IntPtr.Zero, out outPath);
        if (hresult != 0 || outPath == IntPtr.Zero)
        {
            return null;
        }
        try
        {
            return Marshal.PtrToStringUni(outPath);
        }
        finally
        {
            Marshal.FreeCoTaskMem(outPath);
        }
    }

    public static int SetKnownFolderPath(string guidString, string newPath)
    {
        Guid guid = new Guid(guidString);
        return SHSetKnownFolderPath(ref guid, KF_FLAG_DEFAULT, IntPtr.Zero, newPath);
    }

    public static void NotifyDirectoryUpdated(string path)
    {
        if (!string.IsNullOrWhiteSpace(path))
        {
            SHChangeNotify(SHCNE_UPDATEDIR, SHCNF_PATHW | SHCNF_FLUSH, path, null);
        }
    }

    public static void NotifyShellGlobal()
    {
        SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST | SHCNF_FLUSH, IntPtr.Zero, IntPtr.Zero);
        UIntPtr result;
        SendMessageTimeoutW(HWND_BROADCAST, WM_SETTINGCHANGE, UIntPtr.Zero, "Environment", SMTO_ABORTIFHUNG, 3000, out result);
    }
}
"@

if (-not ('DcTiKnownFoldersWin32' -as [type])) {
    Add-Type -TypeDefinition $nativeCode -Language CSharp
}

# ==============================================================================
# Catalogo Oficial das Known Folders Suportadas
# ==============================================================================
$UserShellFoldersKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders'
$ShellFoldersKey     = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders'

$KnownFoldersMap = [ordered]@{
    downloads = @{
        key               = 'downloads'
        label             = 'Downloads'
        default_dir_name  = 'Downloads'
        guid              = '{374DE290-123F-4565-9164-39C4925E467B}'
        user_shell_name   = '{374DE290-123F-4565-9164-39C4925E467B}'
        modern_guid_name  = '{7D83EE9B-2244-4E70-B1F5-5393042AF1E4}'
        shell_name        = '{374DE290-123F-4565-9164-39C4925E467B}'
        recommended       = $true
        default_selected  = $true
        kfm_bit           = 0
        desktop_ini_clsid = $null
    }
    desktop = @{
        key               = 'desktop'
        label             = 'Área de Trabalho (Desktop)'
        default_dir_name  = 'Desktop'
        guid              = '{B4BFCC3A-DB2C-424C-B029-7FE99A87C641}'
        user_shell_name   = 'Desktop'
        modern_guid_name  = '{754AC886-DF64-4CBA-86B5-F7FBF4FBCEF5}'
        shell_name        = 'Desktop'
        recommended       = $true
        default_selected  = $true
        kfm_bit           = 1
        desktop_ini_clsid = $null
    }
    documents = @{
        key               = 'documents'
        label             = 'Documentos'
        default_dir_name  = 'Documents'
        guid              = '{FDD39AD0-238F-46AF-ADB4-6C85480369C7}'
        user_shell_name   = 'Personal'
        modern_guid_name  = '{F42EE2D3-909F-4907-8871-4C22FC0BF756}'
        shell_name        = 'Personal'
        recommended       = $false
        default_selected  = $false
        kfm_bit           = 2
        desktop_ini_clsid = $null
    }
    pictures = @{
        key               = 'pictures'
        label             = 'Imagens'
        default_dir_name  = 'Pictures'
        guid              = '{33E28130-4E1E-4676-835A-98395C3BC3BB}'
        user_shell_name   = 'My Pictures'
        modern_guid_name  = '{0DDD015D-B06C-45D5-8C4C-F59713854639}'
        shell_name        = 'My Pictures'
        recommended       = $false
        default_selected  = $false
        kfm_bit           = 4
        desktop_ini_clsid = $null
    }
}

function Get-RegistryRawValue {
    param([string]$RegPath, [string]$ValueName)
    try {
        $regKey = Get-Item -LiteralPath $RegPath -ErrorAction Stop
        return $regKey.GetValue($ValueName, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    } catch {
        return $null
    }
}

function Set-RegistryStringValue {
    param(
        [string]$RegPath,
        [string]$ValueName,
        [string]$Value,
        [Microsoft.Win32.RegistryValueKind]$Kind = [Microsoft.Win32.RegistryValueKind]::ExpandString
    )
    $subPath = $RegPath -replace '^HKCU:\\', ''
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($subPath)
    if ($null -eq $key) {
        throw "Não foi possível abrir/criar chave de registro HKCU:\$subPath"
    }
    try {
        $key.SetValue($ValueName, $Value, $Kind)
    } finally {
        $key.Close()
    }
}

function Get-OneDriveContext {
    $userFolders = @()
    $kfmProtectedMask = 0
    $hasOneDriveReg = Test-Path 'HKCU:\Software\Microsoft\OneDrive'
    $isProcessRunning = $null -ne (Get-Process -Name 'OneDrive' -ErrorAction SilentlyContinue | Select-Object -First 1)

    $accountsKey = 'HKCU:\Software\Microsoft\OneDrive\Accounts'
    if (Test-Path $accountsKey) {
        Get-ChildItem -Path $accountsKey -ErrorAction SilentlyContinue | ForEach-Object {
            $props = Get-ItemProperty -Path $_.PSPath -ErrorAction SilentlyContinue
            if ($props) {
                if ($props.UserFolder -and [string]::IsNullOrWhiteSpace([string]$props.UserFolder) -eq $false) {
                    $userFolders += ([string]$props.UserFolder).TrimEnd('\')
                }
                if ($null -ne $props.KfmFoldersProtectedNow) {
                    try {
                        $kfmProtectedMask = $kfmProtectedMask -bor ([int]$props.KfmFoldersProtectedNow)
                    } catch {}
                }
            }
        }
    }

    foreach ($envName in @('OneDrive', 'OneDriveCommercial', 'OneDriveConsumer')) {
        $val = [System.Environment]::GetEnvironmentVariable($envName)
        if (-not [string]::IsNullOrWhiteSpace($val)) {
            $trimmed = $val.TrimEnd('\')
            if ($userFolders -notcontains $trimmed) {
                $userFolders += $trimmed
            }
        }
    }

    return @{
        installed          = $hasOneDriveReg -or ($userFolders.Count -gt 0)
        process_running    = $isProcessRunning
        user_folders       = @($userFolders | Select-Object -Unique)
        kfm_protected_mask = $kfmProtectedMask
    }
}

function Test-FolderInOneDrive {
    param(
        [string]$CurrentPath,
        [hashtable]$FolderMeta,
        [hashtable]$OneDriveCtx
    )
    $reasons = @()
    $normalized = if ($CurrentPath) { $CurrentPath.TrimEnd('\') } else { '' }

    if ($normalized -match '(?i)\\OneDrive(\s*-\s*[^\\]+)?(\\|$)') {
        $reasons += 'O caminho atual da pasta está hospedado dentro do diretório do OneDrive.'
    }

    foreach ($odRoot in $OneDriveCtx.user_folders) {
        if (-not [string]::IsNullOrWhiteSpace($odRoot)) {
            $prefix = $odRoot.TrimEnd('\') + '\'
            if ($normalized.Equals($odRoot, [System.StringComparison]::OrdinalIgnoreCase) -or
                $normalized.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
                $msg = "Pasta vinculada à conta OneDrive configurada em '$odRoot'."
                if ($reasons -notcontains $msg) {
                    $reasons += $msg
                }
            }
        }
    }

    $kfmBit = [int]$FolderMeta.kfm_bit
    if ($kfmBit -gt 0 -and (($OneDriveCtx.kfm_protected_mask -band $kfmBit) -ne 0)) {
        $reasons += 'Backup automático de Pastas Conhecidas do OneDrive (KFM) ativo no Registro (HKCU\Software\Microsoft\OneDrive).'
    }

    return @{
        synced = ($reasons.Count -gt 0)
        reason = ($reasons -join ' ')
    }
}

function Invoke-Inspect {
    $userProfile = ([System.Environment]::GetFolderPath('UserProfile'))
    if ([string]::IsNullOrWhiteSpace($userProfile)) {
        $userProfile = $env:USERPROFILE
    }
    $userProfile = $userProfile.TrimEnd('\')
    $systemDrive = if ($env:SystemDrive) { $env:SystemDrive.TrimEnd('\').ToUpperInvariant() } else { 'C:' }
    $oneDriveCtx = Get-OneDriveContext

    $folders = @()
    foreach ($entry in $KnownFoldersMap.Values) {
        $hr = 0
        $resolvedPath = [DcTiKnownFoldersWin32]::GetKnownFolderPath($entry.guid, [ref]$hr)
        $sourceApi = 'SHGetKnownFolderPath'

        $regRaw = Get-RegistryRawValue -RegPath $UserShellFoldersKey -ValueName $entry.user_shell_name
        if ([string]::IsNullOrWhiteSpace($resolvedPath) -and -not [string]::IsNullOrWhiteSpace($regRaw)) {
            $resolvedPath = [System.Environment]::ExpandEnvironmentVariables($regRaw)
            $sourceApi = 'RegistryFallback'
        }

        $defaultPath = Join-Path $userProfile $entry.default_dir_name
        if ([string]::IsNullOrWhiteSpace($resolvedPath)) {
            $resolvedPath = $defaultPath
            $sourceApi = 'DefaultFallback'
        }

        $cleanCurrent = $resolvedPath.TrimEnd('\')
        $cleanDefault = $defaultPath.TrimEnd('\')
        $driveLetter = if ($cleanCurrent -match '^([A-Za-z]:)') { $Matches[1].ToUpperInvariant() } else { $systemDrive }
        $isDefault = $cleanCurrent.Equals($cleanDefault, [System.StringComparison]::OrdinalIgnoreCase)
        $exists = Test-Path -LiteralPath $cleanCurrent -PathType Container
        $odCheck = Test-FolderInOneDrive -CurrentPath $cleanCurrent -FolderMeta $entry -OneDriveCtx $oneDriveCtx

        $folders += [PSCustomObject]@{
            key              = $entry.key
            label            = $entry.label
            default_dir_name = $entry.default_dir_name
            guid             = $entry.guid
            current_path     = $cleanCurrent
            default_path     = $cleanDefault
            registry_raw     = $regRaw
            source_api       = $sourceApi
            drive_letter     = $driveLetter
            exists           = $exists
            is_default       = $isDefault
            recommended      = [bool]$entry.recommended
            default_selected = [bool]$entry.default_selected
            onedrive_synced  = [bool]$odCheck.synced
            onedrive_reason  = if ($odCheck.synced) { $odCheck.reason } else { $null }
        }
    }

    $drives = @()
    foreach ($d in [System.IO.DriveInfo]::GetDrives()) {
        try {
            if ($d.DriveType -ne [System.IO.DriveType]::Fixed) { continue }
            if (-not $d.IsReady) { continue }

            $letter = $d.Name.TrimEnd('\').ToUpperInvariant()
            $totalBytes = [int64]$d.TotalSize
            $freeBytes = [int64]$d.AvailableFreeSpace
            $usedBytes = [Math]::Max([int64]0, $totalBytes - $freeBytes)
            $usedPct = if ($totalBytes -gt 0) { [Math]::Round(($usedBytes / $totalBytes) * 100, 1) } else { 0 }

            $drives += [PSCustomObject]@{
                letter          = $letter
                root            = "$letter\"
                label           = if ([string]::IsNullOrWhiteSpace($d.VolumeLabel)) { 'Disco Local' } else { $d.VolumeLabel }
                file_system     = $d.DriveFormat
                drive_type      = 'Fixed'
                total_bytes     = $totalBytes
                free_bytes      = $freeBytes
                used_bytes      = $usedBytes
                total_gb        = [Math]::Round($totalBytes / 1GB, 2)
                free_gb         = [Math]::Round($freeBytes / 1GB, 2)
                used_gb         = [Math]::Round($usedBytes / 1GB, 2)
                used_percent    = $usedPct
                is_system_drive = $letter.Equals($systemDrive, [System.StringComparison]::OrdinalIgnoreCase)
            }
        } catch {
            continue
        }
    }

    $result = [PSCustomObject]@{
        ok               = $true
        username         = $env:USERNAME
        user_domain      = $env:USERDOMAIN
        user_profile     = $userProfile
        system_drive     = $systemDrive
        onedrive         = [PSCustomObject]@{
            installed          = [bool]$oneDriveCtx.installed
            process_running    = [bool]$oneDriveCtx.process_running
            user_folders       = @($oneDriveCtx.user_folders)
            kfm_protected_mask = [int]$oneDriveCtx.kfm_protected_mask
        }
        folders          = @($folders)
        drives           = @($drives)
        inspected_at_iso = (Get-Date).ToString('yyyy-MM-ddTHH:mm:ss')
    }

    $result | ConvertTo-Json -Depth 6 -Compress
}

function Invoke-SetKnownFolder {
    if (-not $KnownFoldersMap.Contains($FolderKey)) {
        throw "Chave de pasta conhecida inválida: '$FolderKey'."
    }
    if ([string]::IsNullOrWhiteSpace($TargetPath)) {
        throw 'O caminho de destino (TargetPath) é obrigatório.'
    }

    $meta = $KnownFoldersMap[$FolderKey]
    $cleanTarget = $TargetPath.Trim().TrimEnd('\')
    if ($cleanTarget -match '^[A-Za-z]:$') {
        throw "Não é permitido apontar a pasta especial '$($meta.label)' para a raiz pura de uma unidade ($cleanTarget\)."
    }

    if (-not (Test-Path -LiteralPath $cleanTarget -PathType Container)) {
        [void][System.IO.Directory]::CreateDirectory($cleanTarget)
    }

    # Preserva atributos do desktop.ini e da pasta especial para manter icone/nome localizado do Explorer
    $desktopIniPath = Join-Path $cleanTarget 'desktop.ini'
    if (Test-Path -LiteralPath $desktopIniPath) {
        try {
            $iniAttr = [System.IO.File]::GetAttributes($desktopIniPath)
            [System.IO.File]::SetAttributes($desktopIniPath, ($iniAttr -bor [System.IO.FileAttributes]::Hidden -bor [System.IO.FileAttributes]::System))
            $dirInfo = Get-Item -LiteralPath $cleanTarget -Force
            $dirInfo.Attributes = ($dirInfo.Attributes -bor [System.IO.FileAttributes]::ReadOnly)
        } catch {}
    }

    # 1. Chamada oficial Win32 API: SHSetKnownFolderPath
    $hr = [DcTiKnownFoldersWin32]::SetKnownFolderPath($meta.guid, $cleanTarget)
    $hrHex = ('0x{0:X8}' -f ($hr -band 0xFFFFFFFF))
    $apiSucceeded = ($hr -eq 0)

    # 2. Confirmacao / Garantia no Registro: HKCU\...\Explorer\User Shell Folders & Shell Folders
    $regUserShellValue = if ($UseEnvVarDefault -eq '1') {
        "%USERPROFILE%\$($meta.default_dir_name)"
    } else {
        $cleanTarget
    }

    $registryConfirmed = $false
    try {
        Set-RegistryStringValue -RegPath $UserShellFoldersKey -ValueName $meta.user_shell_name -Value $regUserShellValue -Kind ([Microsoft.Win32.RegistryValueKind]::ExpandString)

        # Atualiza tambem o GUID moderno do Windows 10/11 se existir na chave User Shell Folders
        $existingModern = Get-RegistryRawValue -RegPath $UserShellFoldersKey -ValueName $meta.modern_guid_name
        if ($null -ne $existingModern) {
            Set-RegistryStringValue -RegPath $UserShellFoldersKey -ValueName $meta.modern_guid_name -Value $regUserShellValue -Kind ([Microsoft.Win32.RegistryValueKind]::ExpandString)
        }

        # Atualiza Shell Folders (compatibilidade com aplicativos legados Win32)
        if (Test-Path $ShellFoldersKey) {
            Set-RegistryStringValue -RegPath $ShellFoldersKey -ValueName $meta.shell_name -Value $cleanTarget -Kind ([Microsoft.Win32.RegistryValueKind]::String)
        }
        $registryConfirmed = $true
    } catch {
        if (-not $apiSucceeded) {
            throw "Falha ao atualizar SHSetKnownFolderPath (HRESULT $hrHex) e Registro: $($_.Exception.Message)"
        }
    }

    # 3. Verificacao pos-gravacao via SHGetKnownFolderPath
    $verifyHr = 0
    $verifiedPath = [DcTiKnownFoldersWin32]::GetKnownFolderPath($meta.guid, [ref]$verifyHr)

    # 4. Broadcast SHChangeNotify para o Windows Shell atualizar imediatamente
    if (-not [string]::IsNullOrWhiteSpace($OldPath)) {
        [DcTiKnownFoldersWin32]::NotifyDirectoryUpdated($OldPath.TrimEnd('\'))
    }
    [DcTiKnownFoldersWin32]::NotifyDirectoryUpdated($cleanTarget)

    $output = [PSCustomObject]@{
        ok                 = ($apiSucceeded -or $registryConfirmed)
        folder_key         = $meta.key
        guid               = $meta.guid
        target_path        = $cleanTarget
        registry_value     = $regUserShellValue
        api_succeeded      = $apiSucceeded
        hresult            = $hr
        hresult_hex        = $hrHex
        registry_confirmed = $registryConfirmed
        verified_path      = if ($verifiedPath) { $verifiedPath.TrimEnd('\') } else { $cleanTarget }
        shell_notified     = $true
    }

    $output | ConvertTo-Json -Depth 4 -Compress
}

function Invoke-NotifyShell {
    [DcTiKnownFoldersWin32]::NotifyShellGlobal()

    $explorerRestarted = $false
    if ($RestartExplorer -eq '1') {
        try {
            $procs = Get-Process -Name 'explorer' -ErrorAction SilentlyContinue
            if ($procs) {
                $procs | Stop-Process -Force -ErrorAction SilentlyContinue
                Start-Sleep -Milliseconds 700
            }
            if (-not (Get-Process -Name 'explorer' -ErrorAction SilentlyContinue)) {
                Start-Process -FilePath 'explorer.exe'
                Start-Sleep -Milliseconds 500
            }
            $explorerRestarted = $true
        } catch {
            $explorerRestarted = $false
        }
    }

    [PSCustomObject]@{
        ok                 = $true
        shell_notified     = $true
        explorer_restarted = $explorerRestarted
    } | ConvertTo-Json -Depth 3 -Compress
}

function Invoke-BrowseFolder {
    Add-Type -AssemblyName System.Windows.Forms
    $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
    $dialog.Description = 'Selecione o diretório base de destino para migração das pastas do usuário'
    $dialog.ShowNewFolderButton = $true
    if (-not [string]::IsNullOrWhiteSpace($InitialPath) -and (Test-Path -LiteralPath $InitialPath)) {
        $dialog.SelectedPath = $InitialPath
    }

    $owner = New-Object System.Windows.Forms.Form
    $owner.TopMost = $true
    $owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
    $result = $dialog.ShowDialog($owner)
    $selected = if ($result -eq [System.Windows.Forms.DialogResult]::OK) { $dialog.SelectedPath } else { $null }
    $owner.Dispose()
    $dialog.Dispose()

    [PSCustomObject]@{
        ok        = $true
        cancelled = ($null -eq $selected)
        path      = $selected
    } | ConvertTo-Json -Depth 3 -Compress
}

try {
    switch ($Action) {
        'Inspect'        { Invoke-Inspect }
        'SetKnownFolder' { Invoke-SetKnownFolder }
        'NotifyShell'    { Invoke-NotifyShell }
        'BrowseFolder'   { Invoke-BrowseFolder }
    }
} catch {
    [PSCustomObject]@{
        ok    = $false
        error = $_.Exception.Message
    } | ConvertTo-Json -Depth 4 -Compress
    exit 1
}
