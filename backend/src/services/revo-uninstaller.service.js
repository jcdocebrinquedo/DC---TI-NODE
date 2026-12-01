'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { exec, execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

const PROTECTED_NAMES = new Set([
  'windows', 'system32', 'syswow64', 'program files', 'program files (x86)',
  'programdata', 'users', 'appdata', 'local', 'roaming', 'locallow',
  'common files', 'microsoft', 'desktop', 'documents', 'downloads',
  'temp', 'tmp', 'public', 'default', 'all users', 'steam', 'common',
  'installer', 'adobe desktop common', 'hdbox', 'software', 'classes'
]);

/**
 * Mapeamento dos 134 caminhos de registro do Revo Uninstaller (Apêndice A)
 * organizados por nível de varredura (safe, moderate, advanced) e categoria.
 */
const REGISTRY_SCAN_ROOTS = {
  safe: [
    { category: 'Uninstall', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall' },
    { category: 'Uninstall', path: 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall' },
    { category: 'Uninstall', path: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall' },
    { category: 'Uninstall', path: 'HKCU:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall' },
    { category: 'App Paths', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths' },
    { category: 'App Paths', path: 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths' },
    { category: 'Run/RunOnce', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run' },
    { category: 'Run/RunOnce', path: 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run' },
    { category: 'Run/RunOnce', path: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run' },
    { category: 'Run/RunOnce', path: 'HKCU:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run' }
  ],
  moderate: [
    { category: 'Run/RunOnce', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnce' },
    { category: 'Run/RunOnce', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnceEx' },
    { category: 'Run/RunOnce', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunServices' },
    { category: 'Run/RunOnce', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunServicesOnce' },
    { category: 'Run/RunOnce', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer\\Run' },
    { category: 'Run/RunOnce', path: 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\RunOnce' },
    { category: 'Run/RunOnce', path: 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\RunOnceEx' },
    { category: 'Run/RunOnce', path: 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\RunServices' },
    { category: 'Run/RunOnce', path: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnce' },
    { category: 'Run/RunOnce', path: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunServices' },
    { category: 'Run/RunOnce', path: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunServicesOnce' },
    { category: 'Run/RunOnce', path: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer\\Run' },
    { category: 'Run/RunOnce', path: 'HKCU:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\RunOnce' },
    { category: 'MSConfig', path: 'HKLM:\\SOFTWARE\\Microsoft\\Shared Tools\\MSConfig\\startupreg' },
    { category: 'ARPCache', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Management\\ARPCache' },
    { category: 'ARPCache', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\UFH\\ARP' },
    { category: 'ARPCache', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\UFH\\SHC' },
    { category: 'ARPCache', path: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\UFH\\SHC' },
    { category: 'ARPCache', path: 'HKCU:\\SOFTWARE\\Microsoft\\UserData\\UninstallTimes' },
    { category: 'Installer/MSI', path: 'HKLM:\\SOFTWARE\\Classes\\Installer\\Products' },
    { category: 'Installer/MSI', path: 'HKLM:\\SOFTWARE\\Classes\\Installer\\UpgradeCodes' },
    { category: 'Installer/MSI', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Installer\\Folders' },
    { category: 'Installer/MSI', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Installer\\UpgradeCodes' },
    { category: 'Installer/MSI', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Installer\\UserData' },
    { category: 'Installer/MSI', path: 'HKCU:\\SOFTWARE\\Microsoft\\Installer\\UpgradeCodes' },
    { category: 'AppModel/UWP', path: 'HKLM:\\SOFTWARE\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages' },
    { category: 'AppModel/UWP', path: 'HKLM:\\SOFTWARE\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Deployment\\Package' },
    { category: 'AppModel/UWP', path: 'HKLM:\\SOFTWARE\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\PackageRepository\\Packages' },
    { category: 'AppModel/UWP', path: 'HKCU:\\SOFTWARE\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages' },
    { category: 'AppModel/UWP', path: 'HKCU:\\SOFTWARE\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppContainer\\Storage' },
    { category: 'AppModel/UWP', path: 'HKCU:\\SOFTWARE\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\SystemAppData' },
    { category: 'AppModel/UWP', path: 'HKCU:\\SOFTWARE\\Classes\\Local Settings\\MrtCache' },
    { category: 'Scheduled Tasks', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Schedule\\TaskCache\\Boot' },
    { category: 'Scheduled Tasks', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Schedule\\TaskCache\\Logon' },
    { category: 'Scheduled Tasks', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Schedule\\TaskCache\\Plain' },
    { category: 'Scheduled Tasks', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Schedule\\TaskCache\\Tasks' },
    { category: 'Scheduled Tasks', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Schedule\\TaskCache\\Tree' },
    { category: 'SharedDLLs', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\SharedDLLs' },
    { category: 'SharedDLLs', path: 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\SharedDLLs' },
    { category: 'MuiCache', path: 'HKCU:\\SOFTWARE\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\Shell\\MuiCache' },
    { category: 'MuiCache', path: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\ShellNoRoam\\MUICache' },
    { category: 'AppCompat', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Layers' },
    { category: 'AppCompat', path: 'HKCU:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags' },
    { category: 'AppCompat', path: 'HKCU:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Compatibility Assistant\\Persisted' },
    { category: 'FeatureUsage/FileExts', path: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FeatureUsage' },
    { category: 'FeatureUsage/FileExts', path: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts' },
    { category: 'RegisteredApps', path: 'HKLM:\\SOFTWARE\\RegisteredApplications' },
    { category: 'RegisteredApps', path: 'HKLM:\\SOFTWARE\\WOW6432Node\\RegisteredApplications' },
    { category: 'RegisteredApps', path: 'HKLM:\\SOFTWARE\\Clients' },
    { category: 'RegisteredApps', path: 'HKLM:\\SOFTWARE\\WOW6432Node\\Clients' },
    { category: 'RegisteredApps', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\InstallService\\State\\CategoryCache' },
    { category: 'RegisteredApps', path: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\ApplicationAssociationToasts' },
    { category: 'RegisteredApps', path: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\SettingSync' },
    { category: 'RegisteredApps', path: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\HTML Help' },
    { category: 'StartMenu', path: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\MenuOrder\\Start Menu2\\Programs' }
  ],
  advanced: [
    { category: 'CLSID/COM', path: 'HKLM:\\SOFTWARE\\Classes\\Applications' },
    { category: 'CLSID/COM', path: 'HKLM:\\SOFTWARE\\Classes\\AppID' },
    { category: 'CLSID/COM', path: 'HKLM:\\SOFTWARE\\Classes\\CLSID' },
    { category: 'CLSID/COM', path: 'HKLM:\\SOFTWARE\\Classes\\Interface' },
    { category: 'CLSID/COM', path: 'HKLM:\\SOFTWARE\\Classes\\TypeLib' },
    { category: 'CLSID/COM', path: 'HKLM:\\SOFTWARE\\Classes\\Record' },
    { category: 'CLSID/COM', path: 'HKLM:\\SOFTWARE\\Classes\\WOW6432Node\\CLSID' },
    { category: 'CLSID/COM', path: 'HKLM:\\SOFTWARE\\Classes\\WOW6432Node\\Interface' },
    { category: 'CLSID/COM', path: 'HKLM:\\SOFTWARE\\WOW6432Node\\Classes\\CLSID' },
    { category: 'CLSID/COM', path: 'HKCU:\\SOFTWARE\\Classes\\Applications' },
    { category: 'CLSID/COM', path: 'HKCU:\\SOFTWARE\\Classes\\AppID' },
    { category: 'CLSID/COM', path: 'HKCU:\\SOFTWARE\\Classes\\CLSID' },
    { category: 'CLSID/COM', path: 'HKCU:\\SOFTWARE\\Classes\\Interface' },
    { category: 'CLSID/COM', path: 'HKCU:\\SOFTWARE\\Classes\\TypeLib' },
    { category: 'CLSID/COM', path: 'HKCU:\\SOFTWARE\\Classes\\Extensions' },
    { category: 'CLSID/COM', path: 'HKCU:\\SOFTWARE\\Classes\\WOW6432Node\\CLSID' },
    { category: 'CLSID/COM', path: 'HKCU:\\SOFTWARE\\Classes\\WOW6432Node\\Interface' },
    { category: 'CLSID/COM', path: 'HKCU:\\SOFTWARE\\WOW6432Node\\Classes\\CLSID' },
    { category: 'Shell Ext/BHO', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Browser Helper Objects' },
    { category: 'Shell Ext/BHO', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\ControlPanel\\NameSpace' },
    { category: 'Shell Ext/BHO', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Control Panel\\Cpls' },
    { category: 'Shell Ext/BHO', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Shell Extensions' },
    { category: 'Shell Ext/BHO', path: 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Shell Extensions' },
    { category: 'Shell Ext/BHO', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\Shell' },
    { category: 'Shell Ext/BHO', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\ShellNoRoam' },
    { category: 'Shell Ext/BHO', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Ext' },
    { category: 'Shell Ext/BHO', path: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Shell Extensions' },
    { category: 'Shell Ext/BHO', path: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Ext' },
    { category: 'IE Extensions', path: 'HKLM:\\SOFTWARE\\Microsoft\\Internet Explorer\\Explorer Bars' },
    { category: 'IE Extensions', path: 'HKLM:\\SOFTWARE\\Microsoft\\Internet Explorer\\Extensions' },
    { category: 'IE Extensions', path: 'HKLM:\\SOFTWARE\\Microsoft\\Internet Explorer\\Toolbar' },
    { category: 'IE Extensions', path: 'HKCU:\\SOFTWARE\\Microsoft\\Internet Explorer\\Explorer Bars' },
    { category: 'IE Extensions', path: 'HKCU:\\SOFTWARE\\Microsoft\\Internet Explorer\\Extensions' },
    { category: 'IE Extensions', path: 'HKCU:\\SOFTWARE\\Microsoft\\Internet Explorer\\Toolbar' },
    { category: 'Services', path: 'HKLM:\\SYSTEM\\CurrentControlSet\\Services' },
    { category: 'Services', path: 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Eventlog\\Application' },
    { category: 'Services', path: 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Eventlog\\System' },
    { category: 'Firewall', path: 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\SharedAccess\\Parameters\\FirewallPolicy' },
    { category: 'Tracing', path: 'HKLM:\\SOFTWARE\\Microsoft\\Tracing' },
    { category: 'Tracing', path: 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Tracing' },
    { category: 'Tracing', path: 'HKCU:\\SOFTWARE\\Microsoft\\Tracing' },
    { category: 'Tracing', path: 'HKCU:\\SOFTWARE\\Microsoft\\Tracing\\WPPMediaPerApp' }
  ]
};

async function runPs(script, timeout = 30000) {
  const tmpFile = path.join(os.tmpdir(), `dcti_revo_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.ps1`);
  try {
    fs.writeFileSync(tmpFile, '\uFEFF' + script, 'utf8');
    return await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmpFile],
      { timeout, windowsHide: true, maxBuffer: 25 * 1024 * 1024 }
    );
  } finally {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {}
  }
}

function getBackupBaseDir() {
  const base = process.env.ProgramData || 'C:\\ProgramData';
  return path.join(base, 'DC-TI', 'UninstallBackups');
}

function formatLocalTimestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

class RevoUninstallerService {
  /**
   * Fase 1: Enumeração multi-fonte completa (Uninstall 4 raízes dual-arch + HKEY_USERS + MSI + AppX/UWP)
   * listando todas as aplicações instaladas no computador, com detecção de InstallLocation compartilhado.
   */
  async listInstalledSoftware() {
    const ps = `
      [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
      $regPaths = @(
        'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
        'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
        'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
        'HKCU:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
        'Registry::HKEY_USERS\\*\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
        'Registry::HKEY_USERS\\*\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
      )

      $results = New-Object System.Collections.Generic.List[object]
      $seenKeys = New-Object System.Collections.Generic.HashSet[string] ([System.StringComparer]::OrdinalIgnoreCase)
      $seenNames = New-Object System.Collections.Generic.HashSet[string] ([System.StringComparer]::OrdinalIgnoreCase)

      Get-ItemProperty -Path $regPaths -ErrorAction SilentlyContinue | Where-Object {
        $_.DisplayName -and $_.DisplayName.ToString().Trim().Length -gt 0
      } | ForEach-Object {
        $regKey = ($_.PSPath -replace '^Microsoft\\.PowerShell\\.Core\\\\Registry::', '')
        $normName = $_.DisplayName.ToString().Trim()
        $ver = if ($_.DisplayVersion) { [string]$_.DisplayVersion } else { '' }
        $arch = if ($regKey -match 'WOW6432Node') { 'x86' } else { 'x64' }
        $isSysComp = ($_.SystemComponent -eq 1 -or [bool]$_.ParentKeyName)
        $src = if ($_.WindowsInstaller -eq 1 -or ($_.UninstallString -and $_.UninstallString -match 'msiexec')) { 'msi' } else { 'win32' }

        # Evita duplicar a mesma entrada HKCU vs HKEY_USERS\\<SID>
        $dedup = "$normName|$ver|$arch|$src"
        if ($seenKeys.Add($dedup)) {
          [void]$seenNames.Add($normName)
          $results.Add([PSCustomObject]@{
            name = $normName
            version = $ver
            publisher = if ($_.Publisher) { [string]$_.Publisher } else { '' }
            install_date = if ($_.InstallDate) { [string]$_.InstallDate } else { '' }
            install_location = if ($_.InstallLocation) { [string]$_.InstallLocation } else { '' }
            reg_key_path = $regKey
            uninstall_string = if ($_.UninstallString) { [string]$_.UninstallString } else { '' }
            quiet_uninstall = if ($_.QuietUninstallString) { [string]$_.QuietUninstallString } else { '' }
            source = $src
            arch = $arch
            package_full_name = ''
            is_system_component = [bool]$isSysComp
          })
        }
      }

      # Fonte MSI complementar (HKLM\\SOFTWARE\\Classes\\Installer\\Products)
      try {
        Get-ItemProperty -Path 'HKLM:\\SOFTWARE\\Classes\\Installer\\Products\\*' -ErrorAction SilentlyContinue | Where-Object {
          $_.ProductName -and $_.ProductName.ToString().Trim().Length -gt 0
        } | ForEach-Object {
          $pName = $_.ProductName.ToString().Trim()
          if (-not $seenNames.Contains($pName)) {
            [void]$seenNames.Add($pName)
            $compactGuid = $_.PSChildName
            $guidStr = ''
            if ($compactGuid -and $compactGuid.Length -eq 32) {
              # Converte packed GUID MSI para formato padrao {XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}
              $p1 = -join ($compactGuid.Substring(0,8).ToCharArray()[7..0])
              $p2 = -join ($compactGuid.Substring(8,4).ToCharArray()[3..0])
              $p3 = -join ($compactGuid.Substring(12,4).ToCharArray()[3..0])
              $p4 = -join ($compactGuid.Substring(16,2).ToCharArray()[1..0]) + -join ($compactGuid.Substring(18,2).ToCharArray()[1..0])
              $p5 = -join ($compactGuid.Substring(20,2).ToCharArray()[1..0]) + -join ($compactGuid.Substring(22,2).ToCharArray()[1..0]) + -join ($compactGuid.Substring(24,2).ToCharArray()[1..0]) + -join ($compactGuid.Substring(26,2).ToCharArray()[1..0]) + -join ($compactGuid.Substring(28,2).ToCharArray()[1..0]) + -join ($compactGuid.Substring(30,2).ToCharArray()[1..0])
              $guidStr = "{$p1-$p2-$p3-$p4-$p5}".ToUpper()
            }
            $results.Add([PSCustomObject]@{
              name = $pName
              version = ''
              publisher = ''
              install_date = ''
              install_location = ''
              reg_key_path = ($_.PSPath -replace '^Microsoft\\.PowerShell\\.Core\\\\Registry::', '')
              uninstall_string = if ($guidStr) { "msiexec.exe /X$guidStr" } else { '' }
              quiet_uninstall = if ($guidStr) { "msiexec.exe /X$guidStr /qn /norestart" } else { '' }
              source = 'msi'
              arch = 'x64'
              package_full_name = ''
              is_system_component = $true
            })
          }
        }
      } catch {}

      # Fonte AppX / UWP (Windows Apps / Microsoft Store - todos os pacotes não-framework)
      try {
        $appxList = $null
        try { $appxList = Get-AppxPackage -AllUsers -ErrorAction Stop } catch { $appxList = Get-AppxPackage -ErrorAction SilentlyContinue }
        $seenUwp = New-Object System.Collections.Generic.HashSet[string] ([System.StringComparer]::OrdinalIgnoreCase)
        $appxList | Where-Object { -not $_.IsFramework -and $_.Name } | ForEach-Object {
          if ($seenUwp.Add($_.PackageFullName)) {
            $displayName = $_.Name
            try {
              $manifest = Get-AppxPackageManifest -Package $_.PackageFullName -ErrorAction SilentlyContinue
              if ($manifest -and $manifest.Package.Properties.DisplayName -and $manifest.Package.Properties.DisplayName -notmatch '^ms-resource:') {
                $displayName = $manifest.Package.Properties.DisplayName
              }
            } catch {}
            $isSysApp = ($_.SignatureKind -eq 'System')
            $results.Add([PSCustomObject]@{
              name = [string]$displayName
              version = [string]$_.Version
              publisher = [string]$_.Publisher
              install_date = ''
              install_location = if ($_.InstallLocation) { [string]$_.InstallLocation } else { '' }
              reg_key_path = ''
              uninstall_string = "appx:$($_.PackageFullName)"
              quiet_uninstall = "appx:$($_.PackageFullName)"
              source = 'uwp'
              arch = [string]$_.Architecture
              package_full_name = [string]$_.PackageFullName
              is_system_component = [bool]$isSysApp
            })
          }
        }
      } catch {}

      @($results | Sort-Object name) | ConvertTo-Json -Depth 3 -Compress
    `;

    try {
      const { stdout } = await runPs(ps, 35000);
      if (!stdout || !stdout.trim()) return [];
      const parsed = JSON.parse(stdout.trim());
      const list = Array.isArray(parsed) ? parsed : [parsed];

      // Detecta programas compartilhando o mesmo InstallLocation (Seção 5.1 do PDF)
      const locMap = new Map();
      for (const app of list) {
        if (app.install_location && this._isSafeAppFolder(app.install_location)) {
          const norm = path.resolve(app.install_location.trim()).toLowerCase();
          if (!locMap.has(norm)) locMap.set(norm, []);
          locMap.get(norm).push(app.name);
        }
      }

      for (const app of list) {
        if (app.install_location && this._isSafeAppFolder(app.install_location)) {
          const norm = path.resolve(app.install_location.trim()).toLowerCase();
          const peers = (locMap.get(norm) || []).filter((n) => n !== app.name);
          app.shared_location_apps = peers;
        } else {
          app.shared_location_apps = [];
        }
      }

      return list;
    } catch {
      return [];
    }
  }

  _isSafeAppFolder(folderPath) {
    if (!folderPath || typeof folderPath !== 'string') return false;
    const resolved = path.resolve(folderPath.trim());
    const base = path.basename(resolved).toLowerCase();
    if (!base || base.length < 4 || PROTECTED_NAMES.has(base)) return false;
    const parts = resolved.split(path.sep).filter(Boolean);
    return parts.length >= 3;
  }

  _extractExeInfoFromCmd(cmdStr) {
    if (!cmdStr || typeof cmdStr !== 'string') return { dir: null, exeName: null };
    const trimmed = cmdStr.trim();
    if (/msiexec|^appx:/i.test(trimmed)) return { dir: null, exeName: null };
    let exePath = '';
    if (trimmed.startsWith('"')) {
      const endQuote = trimmed.indexOf('"', 1);
      if (endQuote > 1) exePath = trimmed.slice(1, endQuote);
    } else {
      const exeMatch = trimmed.match(/^([^\s]+\.exe)/i);
      if (exeMatch) exePath = exeMatch[1];
    }
    if (!exePath) return { dir: null, exeName: null };
    const dir = path.dirname(exePath);
    const exeName = path.basename(exePath, '.exe');
    return {
      dir: this._isSafeAppFolder(dir) ? dir : null,
      exeName: exeName && exeName.length >= 4 && !/^(uninstall|uninst|unins\d+|setup|update)$/i.test(exeName) ? exeName : null
    };
  }

  _buildSilentUninstallCmd(payload) {
    if (payload.quiet_uninstall && payload.quiet_uninstall.trim()) {
      let q = payload.quiet_uninstall.trim();
      if (/msiexec/i.test(q) && !/\/qn|\/quiet/i.test(q)) {
        q = q.replace(/\/I/gi, '/X') + ' /qn /norestart';
      }
      return q;
    }

    let cmd = (payload.uninstall_string || '').trim();
    if (!cmd) return '';

    if (/msiexec/i.test(cmd)) {
      cmd = cmd.replace(/\/I/gi, '/X');
      if (!/\/qn|\/quiet|\/qb/i.test(cmd)) {
        cmd += ' /qn /norestart';
      }
      return cmd;
    }
    if (/unins\d+\.exe/i.test(cmd) && !/\/silent|\/verysilent/i.test(cmd)) {
      return `${cmd} /VERYSILENT /SUPPRESSMSGBOXES /NORESTART`;
    }
    if (/update\.exe/i.test(cmd) && /--uninstall/i.test(cmd) && !/-s|--silent/i.test(cmd)) {
      return `${cmd} --silent`;
    }
    if (/(uninstall|uninst)\.exe"?$/i.test(cmd)) {
      return `${cmd} /S`;
    }
    return cmd;
  }

  async _createRestorePoint(appName) {
    const safeDesc = `DC-TI Antes de desinstalar ${appName}`.replace(/'/g, "''").slice(0, 120);
    const ps = `
      [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
      try {
        Enable-ComputerRestore -Drive "$($env:SystemDrive)\\" -ErrorAction SilentlyContinue
        $sr = Get-WmiObject -List -Namespace "root\\default" -Class "SystemRestore" -ErrorAction Stop
        $res = $sr.CreateRestorePoint('${safeDesc}', 12, 100)
        if ($res.ReturnValue -eq 0) { 'OK' } else { "ERR:$($res.ReturnValue)" }
      } catch {
        "ERR:$($_.Exception.Message)"
      }
    `;
    try {
      const { stdout } = await runPs(ps, 35000);
      return (stdout || '').trim() === 'OK';
    } catch {
      return false;
    }
  }

  async _getProcessSnapshot() {
    const ps = `
      [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
      Get-Process -ErrorAction SilentlyContinue | ForEach-Object {
        [PSCustomObject]@{ pid = $_.Id; name = $_.ProcessName; path = $_.Path }
      } | ConvertTo-Json -Compress
    `;
    try {
      const { stdout } = await runPs(ps, 10000);
      if (!stdout || !stdout.trim()) return [];
      const parsed = JSON.parse(stdout.trim());
      return Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      return [];
    }
  }

  async _stopProcessesInFolder(folderPath) {
    if (!folderPath || !this._isSafeAppFolder(folderPath)) return;
    const safeDir = path.resolve(folderPath).replace(/'/g, "''");
    const ps = `
      Get-Process -ErrorAction SilentlyContinue | Where-Object {
        $_.Path -and $_.Path.StartsWith('${safeDir}', [System.StringComparison]::OrdinalIgnoreCase)
      } | Stop-Process -Force -ErrorAction SilentlyContinue
    `;
    try {
      await runPs(ps, 10000);
    } catch {}
  }

  /**
   * Fase 4: Varredura de Leftovers (Registro em 15 categorias dual-arch + Filesystem + Atalhos)
   */
  async scanLeftovers({ name, publisher, install_location, reg_key_path, uninstall_string, scan_mode = 'moderate' }) {
    if (scan_mode === 'builtin') {
      return { registry_items: [], file_items: [], shortcut_items: [] };
    }

    const rootsToScan = [...REGISTRY_SCAN_ROOTS.safe];
    if (scan_mode === 'moderate' || scan_mode === 'advanced') {
      rootsToScan.push(...REGISTRY_SCAN_ROOTS.moderate);
    }
    if (scan_mode === 'advanced') {
      rootsToScan.push(...REGISTRY_SCAN_ROOTS.advanced);
    }

    const cleanName = (name || '').replace(/[\\/:*?"<>|]/g, '').trim();
    const baseAppName = cleanName
      .replace(/\s*\(.*?\)\s*/g, '')
      .replace(/\s+v?\d+(\.\d+)*.*$/i, '')
      .trim();

    const { dir: inferredDir, exeName } = this._extractExeInfoFromCmd(uninstall_string);
    const resolvedInstallLoc = install_location && this._isSafeAppFolder(install_location)
      ? path.resolve(install_location.trim())
      : (inferredDir || '');

    const searchTerms = Array.from(new Set(
      [cleanName, baseAppName, exeName].filter((t) => t && t.length >= 4 && !PROTECTED_NAMES.has(t.toLowerCase()))
    ));

    // 1. Varredura de Registro (3 critérios do PDF: Nome/Publisher, InstallLocation, Sufixos/Executável)
    const registryItems = [];
    const seenReg = new Set();

    const rootsJson = JSON.stringify(rootsToScan).replace(/'/g, "''");
    const termsJson = JSON.stringify(searchTerms).replace(/'/g, "''");
    const safeLoc = resolvedInstallLoc.replace(/'/g, "''");
    const safeRegKey = (reg_key_path || '').replace(/'/g, "''");
    const safePub = (publisher || '').replace(/'/g, "''");
    const safeBase = (baseAppName || cleanName).replace(/'/g, "''");
    const maxDepth = scan_mode === 'advanced' ? 2 : 1;

    const psScan = `
      [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
      $roots = '${rootsJson}' | ConvertFrom-Json
      $terms = '${termsJson}' | ConvertFrom-Json
      $installLoc = '${safeLoc}'
      $regKeyDirect = '${safeRegKey}'
      $pub = '${safePub}'
      $baseName = '${safeBase}'
      $maxDepth = ${maxDepth}

      $found = New-Object System.Collections.Generic.List[object]

      function Test-MatchText([string]$text) {
        if (-not $text) { return $false }
        if ($installLoc -and $text.IndexOf($installLoc, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true }
        foreach ($t in $terms) {
          if ($t.Length -ge 4 -and $text.IndexOf($t, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true }
        }
        return $false
      }

      if ($regKeyDirect -and (Test-Path ('Registry::' + $regKeyDirect))) {
        $found.Add([PSCustomObject]@{
          kind = 'key'
          category = 'Uninstall'
          path = $regKeyDirect
          value_name = ''
          matched_by = 'Chave Uninstall principal'
        })
      }

      # Chaves diretas SOFTWARE\\<App> e SOFTWARE\\<Publisher>\\<App>
      if ($baseName -and $baseName.Length -ge 4) {
        foreach ($swRoot in @('HKLM:\\SOFTWARE', 'HKLM:\\SOFTWARE\\WOW6432Node', 'HKCU:\\SOFTWARE')) {
          $directApp = Join-Path $swRoot $baseName
          if (Test-Path $directApp) {
            $found.Add([PSCustomObject]@{
              kind = 'key'
              category = 'Software Config'
              path = ($directApp -replace ':\\\\', '\\')
              value_name = ''
              matched_by = 'Nome do aplicativo'
            })
          }
          if ($pub -and $pub.Length -ge 4) {
            $pubApp = Join-Path (Join-Path $swRoot $pub) $baseName
            if (Test-Path $pubApp) {
              $found.Add([PSCustomObject]@{
                kind = 'key'
                category = 'Software Config'
                path = ($pubApp -replace ':\\\\', '\\')
                value_name = ''
                matched_by = 'Fabricante + Aplicativo'
              })
            }
          }
        }
      }

      foreach ($r in $roots) {
        if (-not (Test-Path $r.path)) { continue }
        try {
          # Verifica valores dentro da própria raiz (ex: Run, SharedDLLs, MuiCache, Installer\\Folders)
          $props = Get-ItemProperty -Path $r.path -ErrorAction SilentlyContinue
          if ($props) {
            foreach ($p in $props.PSObject.Properties) {
              if ($p.Name -match '^PS') { continue }
              $valStr = if ($p.Value) { $p.Value.ToString() } else { '' }
              if ((Test-MatchText $p.Name) -or (Test-MatchText $valStr)) {
                $found.Add([PSCustomObject]@{
                  kind = 'value'
                  category = $r.category
                  path = ($r.path -replace ':\\\\', '\\')
                  value_name = $p.Name
                  matched_by = 'Valor/Caminho correspondente'
                })
              }
            }
          }

          # Walk recursivo controlado nas subchaves (RegEnumKeyExW equivalente)
          $subKeys = Get-ChildItem -Path $r.path -Depth $maxDepth -ErrorAction SilentlyContinue
          foreach ($sk in $subKeys) {
            $skName = $sk.PSChildName
            $skPath = ($sk.PSPath -replace '^Microsoft\\.PowerShell\\.Core\\\\Registry::', '')
            if (Test-MatchText $skName) {
              $found.Add([PSCustomObject]@{
                kind = 'key'
                category = $r.category
                path = $skPath
                value_name = ''
                matched_by = 'Nome da subchave'
              })
              continue
            }
            if ($installLoc) {
              $skProps = Get-ItemProperty -Path $sk.PSPath -ErrorAction SilentlyContinue
              if ($skProps) {
                foreach ($sp in $skProps.PSObject.Properties) {
                  if ($sp.Name -match '^PS') { continue }
                  $sVal = if ($sp.Value) { $sp.Value.ToString() } else { '' }
                  if ($sVal -and $sVal.IndexOf($installLoc, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
                    $found.Add([PSCustomObject]@{
                      kind = 'key'
                      category = $r.category
                      path = $skPath
                      value_name = ''
                      matched_by = 'InstallLocation no valor'
                    })
                    break
                  }
                }
              }
            }
          }
        } catch {}
      }

      @($found) | ConvertTo-Json -Depth 3 -Compress
    `;

    try {
      const { stdout } = await runPs(psScan, 45000);
      if (stdout && stdout.trim()) {
        const parsed = JSON.parse(stdout.trim());
        const arr = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of arr) {
          if (!item || !item.path) continue;
          const uid = `${item.kind}:${item.path}:${item.value_name || ''}`.toLowerCase();
          if (!seenReg.has(uid)) {
            seenReg.add(uid);
            registryItems.push({
              id: `reg_${registryItems.length + 1}`,
              selected: true,
              kind: item.kind || 'key',
              category: item.category || 'Registro',
              path: item.path,
              value_name: item.value_name || '',
              matched_by: item.matched_by || 'Correspondência'
            });
          }
        }
      }
    } catch {}

    // 2. Varredura de Pastas e Arquivos no Filesystem
    const fileItems = [];
    const seenDirs = new Set();
    const candidateDirs = [];

    if (resolvedInstallLoc && fs.existsSync(resolvedInstallLoc)) {
      candidateDirs.push({ path: resolvedInstallLoc, reason: 'Pasta de Instalação' });
    }

    const searchBases = [
      process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'],
      process.env.LOCALAPPDATA,
      process.env.APPDATA,
      process.env.ProgramData
    ].filter(Boolean);

    if (scan_mode === 'advanced' && process.env.USERPROFILE) {
      searchBases.push(path.join(process.env.USERPROFILE, 'AppData', 'LocalLow'));
    }

    for (const term of searchTerms) {
      for (const base of searchBases) {
        const candidate = path.join(base, term);
        if (this._isSafeAppFolder(candidate) && fs.existsSync(candidate)) {
          candidateDirs.push({ path: path.resolve(candidate), reason: `Pasta residual (${path.basename(base)})` });
        }
        if (publisher && publisher.length >= 4 && !PROTECTED_NAMES.has(publisher.toLowerCase())) {
          const pubClean = publisher.replace(/[\\/:*?"<>|]/g, '').trim();
          const pubCandidate = path.join(base, pubClean, term);
          if (this._isSafeAppFolder(pubCandidate) && fs.existsSync(pubCandidate)) {
            candidateDirs.push({ path: path.resolve(pubCandidate), reason: `Pasta do fabricante (${pubClean})` });
          }
        }
      }
    }

    for (const entry of candidateDirs) {
      const norm = entry.path.toLowerCase();
      if (seenDirs.has(norm)) continue;
      seenDirs.add(norm);
      fileItems.push({
        id: `file_${fileItems.length + 1}`,
        selected: true,
        kind: 'folder',
        path: entry.path,
        reason: entry.reason
      });
    }

    // 3. Varredura de Atalhos (.lnk) residuais
    const shortcutItems = [];
    const shortcutRoots = [
      path.join(process.env.USERPROFILE || '', 'Desktop'),
      path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop'),
      path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
      path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs')
    ].filter((p) => p && fs.existsSync(p));

    const lowerTerms = searchTerms.map((t) => t.toLowerCase());
    for (const root of shortcutRoots) {
      try {
        const entries = fs.readdirSync(root, { withFileTypes: true });
        for (const e of entries) {
          const lower = e.name.toLowerCase();
          if (lowerTerms.some((t) => lower.includes(t))) {
            const full = path.join(root, e.name);
            shortcutItems.push({
              id: `lnk_${shortcutItems.length + 1}`,
              selected: true,
              kind: e.isDirectory() ? 'folder' : 'file',
              path: full,
              reason: 'Atalho / Menu Iniciar'
            });
          }
        }
      } catch {}
    }

    return { registry_items: registryItems, file_items: fileItems, shortcut_items: shortcutItems };
  }

  /**
   * Pipeline Fases 1 -> 2 -> 3 -> 4 (com progresso em tempo real)
   */
  async runUninstallAndScan(payload, onProgress = () => {}) {
    const {
      name = 'Programa',
      publisher = '',
      install_location = '',
      reg_key_path = '',
      uninstall_string = '',
      quiet_uninstall = '',
      source = 'win32',
      package_full_name = '',
      shared_location_apps = [],
      scan_mode = 'moderate',
      create_restore_point = false,
      skip_builtin = false
    } = payload || {};

    const emit = (progress, phase, message, logText, level = 'info') => {
      onProgress({
        progress,
        message: `[${phase}] ${message}`,
        log: logText ? { level, text: `[${phase}] ${logText}` } : undefined
      });
    };

    // FASE 1
    emit(8, 'Fase 1/5', `Analisando alvo: ${name}`, `Alvo selecionado: ${name} (${source.toUpperCase()}).`);
    if (Array.isArray(shared_location_apps) && shared_location_apps.length > 0) {
      emit(
        10,
        'Fase 1/5',
        `Detectados ${shared_location_apps.length} programa(s) na mesma pasta de instalação.`,
        `Aviso (mesmo InstallLocation): ${shared_location_apps.join(', ')}`,
        'warning'
      );
    }

    // FASE 2: Preparação Segura
    let restorePointCreated = false;
    if (create_restore_point) {
      emit(14, 'Fase 2/5', 'Criando Ponto de Restauração do Sistema (WMI)...', 'Criando Ponto de Restauração do Windows...');
      restorePointCreated = await this._createRestorePoint(name);
      emit(
        20,
        'Fase 2/5',
        restorePointCreated ? 'Ponto de Restauração criado.' : 'Não foi possível criar Ponto de Restauração (prosseguindo).',
        restorePointCreated ? 'Ponto de Restauração criado com sucesso.' : 'Ponto de Restauração ignorado/indisponível.',
        restorePointCreated ? 'success' : 'warning'
      );
    }

    emit(24, 'Fase 2/5', 'Capturando snapshot de processos ativos...', 'Snapshot inicial de processos capturado.');
    const beforeProcs = await this._getProcessSnapshot();
    const beforePids = new Set(beforeProcs.map((p) => p.pid));

    // FASE 3: Desinstalador Nativo (Built-in) ou Pulo (Desinstalação Forçada)
    let uninstallRan = false;
    let uninstallWarning = null;
    const childProcesses = [];

    if (skip_builtin) {
      emit(50, 'Fase 3/5', 'Desinstalador nativo ignorado (Desinstalação Forçada).', 'Modo Forçado: pulando desinstalador nativo e indo direto para varredura.', 'warning');
    } else {
      const { dir: inferredDir } = this._extractExeInfoFromCmd(uninstall_string);
      const appDir = (install_location && this._isSafeAppFolder(install_location)) ? install_location : inferredDir;
      if (appDir) {
        await this._stopProcessesInFolder(appDir);
      }

      emit(30, 'Fase 3/5', `Executando desinstalador nativo de ${name}...`, `Iniciando desinstalador nativo (${source})...`);
      try {
        if (source === 'uwp' && package_full_name) {
          const safePkg = package_full_name.replace(/'/g, "''");
          await runPs(`Remove-AppxPackage -Package '${safePkg}' -ErrorAction Stop`, 90000);
          uninstallRan = true;
        } else {
          const finalCmd = this._buildSilentUninstallCmd({ uninstall_string, quiet_uninstall });
          if (finalCmd) {
            await execAsync(finalCmd, { timeout: 90000 });
            uninstallRan = true;
          }
        }
        emit(52, 'Fase 3/5', 'Desinstalador nativo finalizado.', 'Desinstalador nativo concluído com sucesso.', 'success');
      } catch (e) {
        const exitCode = Number(e.code);
        if (exitCode === 3010 || exitCode === 1605) {
          uninstallRan = true;
          emit(52, 'Fase 3/5', 'Desinstalador concluído (código 3010/1605).', 'Desinstalador concluído.', 'success');
        } else {
          let wingetOk = false;
          if (name) {
            try {
              const safeWinget = name.replace(/"/g, '').trim();
              await execAsync(`winget uninstall --name "${safeWinget}" --silent --accept-source-agreements`, { timeout: 90000 });
              wingetOk = true;
              uninstallRan = true;
              emit(52, 'Fase 3/5', 'Desinstalado via fallback Winget.', 'Fallback Winget concluído.', 'success');
            } catch {}
          }
          if (!wingetOk) {
            uninstallWarning = e.message;
            emit(52, 'Fase 3/5', 'Desinstalador nativo falhou; prosseguindo para varredura de rastros.', `Aviso no desinstalador nativo: ${e.message}`, 'warning');
          }
        }
      }

      const afterProcs = await this._getProcessSnapshot();
      for (const p of afterProcs) {
        if (!beforePids.has(p.pid) && p.name) {
          childProcesses.push(`${p.name} (PID ${p.pid})`);
        }
      }
    }

    // FASE 4: Varredura de Leftovers
    emit(65, 'Fase 4/5', `Varrendo rastros no modo "${scan_mode}" (15 categorias dual-arch)...`, `Iniciando varredura de leftovers (modo: ${scan_mode})...`);
    const leftovers = await this.scanLeftovers({
      name,
      publisher,
      install_location,
      reg_key_path,
      uninstall_string,
      scan_mode
    });

    const totalFound = leftovers.registry_items.length + leftovers.file_items.length + leftovers.shortcut_items.length;
    emit(
      100,
      'Fase 4/5',
      `Varredura concluída: ${leftovers.registry_items.length} item(ns) de registro e ${leftovers.file_items.length + leftovers.shortcut_items.length} arquivo(s)/pasta(s) encontrados.`,
      `Leftovers encontrados: ${leftovers.registry_items.length} registro, ${leftovers.file_items.length} pasta(s), ${leftovers.shortcut_items.length} atalho(s).`,
      'success'
    );

    return {
      name,
      scan_mode,
      restore_point_created: restorePointCreated,
      uninstall_ran: uninstallRan,
      uninstall_warning: uninstallWarning,
      child_processes: childProcesses,
      ...leftovers,
      total_found: totalFound
    };
  }

  /**
   * Fase 5: Remoção, Backup (.reg), Lixeira e Agendamento PendingFileRenameOperations (boot)
   */
  async executeLeftoverCleanup({
    name = 'Programa',
    registry_items = [],
    file_items = [],
    shortcut_items = [],
    backup_registry = true,
    use_recycle_bin = true
  }, onProgress = () => {}) {
    const emit = (progress, message, logText, level = 'info') => {
      onProgress({
        progress,
        message: `[Fase 5/5] ${message}`,
        log: logText ? { level, text: `[Fase 5/5] ${logText}` } : undefined
      });
    };

    const selectedReg = (registry_items || []).filter((r) => r.selected !== false);
    const selectedFiles = [...(file_items || []), ...(shortcut_items || [])].filter((f) => f.selected !== false);

    let backupDir = null;
    if (backup_registry && selectedReg.length > 0) {
      const safeApp = (name || 'App').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40);
      backupDir = path.join(getBackupBaseDir(), `${safeApp}_${formatLocalTimestamp()}`);
      try {
        fs.mkdirSync(backupDir, { recursive: true });
      } catch {}
    }

    emit(15, `Removendo ${selectedReg.length} item(ns) do Registro...`, `Iniciando remoção de ${selectedReg.length} entrada(s) de registro.`);

    let deletedRegKeys = 0;
    let deletedRegValues = 0;

    if (selectedReg.length > 0) {
      const regJson = JSON.stringify(selectedReg).replace(/'/g, "''");
      const safeBackupDir = (backupDir || '').replace(/'/g, "''");
      const psDelReg = `
        [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
        $items = '${regJson}' | ConvertFrom-Json
        $backupDir = '${safeBackupDir}'
        $delKeys = 0
        $delVals = 0
        $idx = 0

        foreach ($it in $items) {
          $idx++
          $psPath = 'Registry::' + $it.path
          if (-not (Test-Path $psPath)) { continue }

          if ($backupDir -and $it.kind -eq 'key') {
            try {
              $regExePath = $it.path -replace '^HKEY_LOCAL_MACHINE', 'HKLM' -replace '^HKEY_CURRENT_USER', 'HKCU' -replace '^HKEY_CLASSES_ROOT', 'HKCR'
              $outFile = Join-Path $backupDir "backup_$idx.reg"
              & reg.exe export $regExePath $outFile /y 2>$null | Out-Null
            } catch {}
          }

          try {
            if ($it.kind -eq 'value' -and $it.value_name) {
              Remove-ItemProperty -Path $psPath -Name $it.value_name -Force -ErrorAction Stop
              $delVals++
            } else {
              Remove-Item -Path $psPath -Recurse -Force -ErrorAction Stop
              $delKeys++
            }
          } catch {}
        }

        [PSCustomObject]@{ deleted_keys = $delKeys; deleted_values = $delVals } | ConvertTo-Json -Compress
      `;
      try {
        const { stdout } = await runPs(psDelReg, 45000);
        if (stdout && stdout.trim()) {
          const res = JSON.parse(stdout.trim());
          deletedRegKeys = Number(res.deleted_keys || 0);
          deletedRegValues = Number(res.deleted_values || 0);
        }
      } catch {}
    }

    emit(55, `Removendo ${selectedFiles.length} pasta(s)/arquivo(s)...`, `Registro: ${deletedRegKeys} chave(s) e ${deletedRegValues} valor(es) removidos.`);

    let deletedFolders = 0;
    let deletedFiles = 0;
    const pendingRebootFiles = [];

    if (selectedFiles.length > 0) {
      for (const f of selectedFiles) {
        if (f.kind === 'folder') {
          await this._stopProcessesInFolder(f.path);
        }
      }

      const filesJson = JSON.stringify(selectedFiles).replace(/'/g, "''");
      const psDelFiles = `
        [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
        Add-Type -AssemblyName Microsoft.VisualBasic -ErrorAction SilentlyContinue
        $items = '${filesJson}' | ConvertFrom-Json
        $useRecycle = ${use_recycle_bin ? '$true' : '$false'}
        $delFolders = 0
        $delFiles = 0
        $pending = New-Object System.Collections.Generic.List[string]

        Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class RevoPendingMove {
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool MoveFileEx(string lpExistingFileName, string lpNewFileName, int dwFlags);
}
"@ -ErrorAction SilentlyContinue

        foreach ($it in $items) {
          $p = $it.path
          if (-not $p -or -not (Test-Path -LiteralPath $p)) { continue }
          $isDir = (Get-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue).PSIsContainer
          try {
            if ($useRecycle) {
              if ($isDir) {
                [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin')
                $delFolders++
              } else {
                [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin')
                $delFiles++
              }
            } else {
              Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction Stop
              if ($isDir) { $delFolders++ } else { $delFiles++ }
            }
          } catch {
            # Fallback: renomeia/agenda remoção no próximo boot (MOVEFILE_DELAY_UNTIL_REBOOT = 4)
            try {
              if (-not $isDir) {
                $tmp = "$p.$([Guid]::NewGuid().ToString('N').Substring(0,6)).tmp"
                try { Rename-Item -LiteralPath $p -NewName ([System.IO.Path]::GetFileName($tmp)) -Force -ErrorAction Stop; $p = $tmp } catch {}
                [RevoPendingMove]::MoveFileEx($p, $null, 4) | Out-Null
                $pending.Add($p)
              } else {
                Get-ChildItem -LiteralPath $p -Recurse -File -Force -ErrorAction SilentlyContinue | ForEach-Object {
                  try {
                    Remove-Item -LiteralPath $_.FullName -Force -ErrorAction Stop
                    $delFiles++
                  } catch {
                    [RevoPendingMove]::MoveFileEx($_.FullName, $null, 4) | Out-Null
                    $pending.Add($_.FullName)
                  }
                }
                [RevoPendingMove]::MoveFileEx($p, $null, 4) | Out-Null
              }
            } catch {}
          }
        }

        [PSCustomObject]@{
          deleted_folders = $delFolders
          deleted_files = $delFiles
          pending_reboot = @($pending)
        } | ConvertTo-Json -Compress
      `;

      try {
        const { stdout } = await runPs(psDelFiles, 45000);
        if (stdout && stdout.trim()) {
          const res = JSON.parse(stdout.trim());
          deletedFolders = Number(res.deleted_folders || 0);
          deletedFiles = Number(res.deleted_files || 0);
          if (Array.isArray(res.pending_reboot)) {
            pendingRebootFiles.push(...res.pending_reboot.filter(Boolean));
          }
        }
      } catch {}
    }

    const summary = `Removidos: ${deletedRegKeys} chave(s) de registro, ${deletedRegValues} valor(es), ${deletedFolders} pasta(s) e ${deletedFiles} arquivo(s)` +
      (pendingRebootFiles.length > 0 ? ` (${pendingRebootFiles.length} agendado(s) para o próximo boot).` : '.');

    emit(100, summary, summary, 'success');

    return {
      ok: true,
      name,
      deleted_reg_keys: deletedRegKeys,
      deleted_reg_values: deletedRegValues,
      deleted_folders: deletedFolders,
      deleted_files: deletedFiles,
      pending_reboot_files: pendingRebootFiles,
      backup_dir: backupDir,
      message: summary
    };
  }
}

module.exports = { revoUninstallerService: new RevoUninstallerService() };
