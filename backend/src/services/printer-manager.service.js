'use strict';

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { exec, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { dataDir } = require('../utils/paths');
const { formatLocalDateTime } = require('../utils/local-date');
const { KRYPTO_SHARE_PATH, ensureKryptoShareConnection, runWithKryptoShare } = require('../utils/network-share');

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);
const CONNECT_SCRIPT_PATH = path.resolve(__dirname, '../scripts/printer-connect.ps1');

const DRIVERS_SHARE_PATH = KRYPTO_SHARE_PATH;
const DRIVERS_FOLDER_PATH = `${KRYPTO_SHARE_PATH}\\01 - Programas\\T.I\\Drivers impressoras`;
const SHARED_PRINTERS_REMOTE_JSON = `${DRIVERS_FOLDER_PATH}\\shared-printers.json`;

const PRINTER_DRIVERS_CATALOG = [
  {
    id: 'dcp-l2540dw-w10',
    model: 'Brother DCP-L2540DW',
    modelCode: '2540dw',
    windowsVersion: 'w10',
    windowsLabel: 'Windows 10',
    fileName: '2540dw-w10.EXE',
    sizeLabel: '446.127 KB',
    uncPath: `${DRIVERS_FOLDER_PATH}\\2540dw-w10.EXE`
  },
  {
    id: 'dcp-l2540dw-w11',
    model: 'Brother DCP-L2540DW',
    modelCode: '2540dw',
    windowsVersion: 'w11',
    windowsLabel: 'Windows 11',
    fileName: '2540dw-w11.EXE',
    sizeLabel: '446.127 KB',
    uncPath: `${DRIVERS_FOLDER_PATH}\\2540dw-w11.EXE`
  },
  {
    id: 'hl1202-w10',
    model: 'Brother HL-1202',
    modelCode: 'hl1202',
    windowsVersion: 'w10',
    windowsLabel: 'Windows 10',
    fileName: 'hl1202-w10.EXE',
    sizeLabel: '17.635 KB',
    uncPath: `${DRIVERS_FOLDER_PATH}\\hl1202-w10.EXE`
  },
  {
    id: 'hl1202-w11',
    model: 'Brother HL-1202',
    modelCode: 'hl1202',
    windowsVersion: 'w11',
    windowsLabel: 'Windows 11',
    fileName: 'hl1202-w11.EXE',
    sizeLabel: '17.635 KB',
    uncPath: `${DRIVERS_FOLDER_PATH}\\hl1202-w11.EXE`
  }
];

function runPs(script, timeout = 20000) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return execAsync(`powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}`, {
    windowsHide: true,
    timeout,
    maxBuffer: 1024 * 1024 * 5
  });
}

class PrinterManagerService {
  async listPrinters() {
    const ps = `
      [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
      $defaultName = ''
      try {
        $def = Get-CimInstance Win32_Printer -ErrorAction SilentlyContinue | Where-Object { $_.Default -eq $true } | Select-Object -First 1
        if ($def) { $defaultName = $def.Name }
      } catch {}

      $printers = Get-Printer -ErrorAction SilentlyContinue | ForEach-Object {
        $jobsCount = 0
        try {
          $jobs = Get-PrintJob -PrinterName $_.Name -ErrorAction SilentlyContinue
          if ($jobs) { $jobsCount = @($jobs).Count }
        } catch {}

        [PSCustomObject]@{
          name = $_.Name
          driver_name = $_.DriverName
          port_name = $_.PortName
          printer_status = $_.PrinterStatus.ToString()
          shared = [bool]$_.Shared
          is_default = ($_.Name -eq $defaultName)
          jobs_count = $jobsCount
          type = if ($_.PortName -match '^\\d+\\.\\d+\\.\\d+\\.\\d+|^IP_|^WSD') { 'Rede / IP' } elseif ($_.PortName -match 'USB') { 'USB Local' } else { 'Sistema / Virtual' }
        }
      }
      @($printers) | ConvertTo-Json -Depth 3 -Compress
    `;

    try {
      const { stdout } = await runPs(ps);
      if (!stdout || !stdout.trim()) return [];
      const parsed = JSON.parse(stdout.trim());
      return Array.isArray(parsed) ? parsed : [parsed];
    } catch (e) {
      throw new Error(`Falha ao listar impressoras: ${e.message}`);
    }
  }

  async clearQueue(printerName) {
    if (!printerName || typeof printerName !== 'string') {
      throw new Error('Nome da impressora é obrigatório.');
    }
    const safeName = printerName.replace(/'/g, "''");
    const ps = `
      [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
      $jobs = Get-PrintJob -PrinterName '${safeName}' -ErrorAction SilentlyContinue
      $count = if ($jobs) { @($jobs).Count } else { 0 }
      if ($count -gt 0) {
        $jobs | Remove-PrintJob -ErrorAction SilentlyContinue
      }
      [PSCustomObject]@{ ok = $true; printer = '${safeName}'; cleared_jobs = $count } | ConvertTo-Json -Compress
    `;
    const { stdout } = await runPs(ps);
    return JSON.parse(stdout.trim());
  }

  async setDefault(printerName) {
    if (!printerName || typeof printerName !== 'string') {
      throw new Error('Nome da impressora é obrigatório.');
    }
    const safeName = printerName.replace(/'/g, "''");
    const ps = `
      [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
      $p = Get-CimInstance Win32_Printer -Filter "Name='${safeName}'"
      if (-not $p) { throw "Impressora não encontrada." }
      $res = Invoke-CimMethod -InputObject $p -MethodName SetDefaultPrinter
      [PSCustomObject]@{ ok = ($res.ReturnValue -eq 0); printer = '${safeName}' } | ConvertTo-Json -Compress
    `;
    const { stdout } = await runPs(ps);
    return JSON.parse(stdout.trim());
  }

  async printTestPage(printerName) {
    if (!printerName || typeof printerName !== 'string') {
      throw new Error('Nome da impressora é obrigatório.');
    }
    const safeName = printerName.replace(/'/g, "''");
    const ps = `
      [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
      $p = Get-CimInstance Win32_Printer -Filter "Name='${safeName}'"
      if (-not $p) { throw "Impressora não encontrada." }
      $res = Invoke-CimMethod -InputObject $p -MethodName PrintTestPage
      [PSCustomObject]@{ ok = ($res.ReturnValue -eq 0); printer = '${safeName}' } | ConvertTo-Json -Compress
    `;
    const { stdout } = await runPs(ps);
    return JSON.parse(stdout.trim());
  }

  getDriversCatalog() {
    const releaseParts = os.release().split('.');
    const buildNumber = Number.parseInt(releaseParts[2] || '0', 10) || 0;
    const isWindows11 = buildNumber >= 22000;
    const detectedWindows = isWindows11 ? 'w11' : 'w10';

    return {
      sharePath: DRIVERS_SHARE_PATH,
      folderPath: DRIVERS_FOLDER_PATH,
      buildNumber,
      isWindows11,
      detectedWindows,
      detectedWindowsLabel: isWindows11 ? 'Windows 11' : 'Windows 10',
      drivers: PRINTER_DRIVERS_CATALOG.map((d) => ({
        ...d,
        recommended: d.windowsVersion === detectedWindows
      }))
    };
  }

  async _runWithKryptoShare(targetUncPath, openFolderOnly = false) {
    return runWithKryptoShare(targetUncPath, openFolderOnly);
  }

  async ensurePrinterAdminUser() {
    if (process.platform !== 'win32') {
      throw new Error('Criação de usuário local disponível apenas no Windows.');
    }

    const ps = `
      [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
      $username = 'impressora'
      $securePass = ConvertTo-SecureString 'impressora' -AsPlainText -Force

      try {
        $existing = Get-LocalUser -Name $username -ErrorAction SilentlyContinue
        $created = $false
        if ($null -eq $existing) {
          New-LocalUser -Name $username -Password $securePass -FullName 'Impressora Rede' -Description 'Conta administrativa para compartilhamento de impressora na rede' -PasswordNeverExpires -ErrorAction Stop | Out-Null
          $created = $true
        } else {
          Set-LocalUser -Name $username -Password $securePass -PasswordNeverExpires $true -ErrorAction Stop
          if (-not $existing.Enabled) {
            Enable-LocalUser -Name $username -ErrorAction SilentlyContinue
          }
        }

        $adminGroup = Get-LocalGroup -SID 'S-1-5-32-544' -ErrorAction Stop
        $isMember = Get-LocalGroupMember -Group $adminGroup.Name -ErrorAction SilentlyContinue | Where-Object {
          $_.Name -eq $username -or $_.Name -like "*\\$username"
        }
        if (-not $isMember) {
          Add-LocalGroupMember -Group $adminGroup.Name -Member $username -ErrorAction Stop
        }

        [PSCustomObject]@{
          ok = $true
          username = $username
          created = $created
          adminGroup = $adminGroup.Name
        } | ConvertTo-Json -Compress
      } catch {
        [PSCustomObject]@{
          ok = $false
          error = "Falha ao criar/configurar usuário 'impressora': $($_.Exception.Message)"
        } | ConvertTo-Json -Compress
      }
    `;

    const { stdout } = await runPs(ps, 20000);
    const parsed = JSON.parse(stdout.trim());
    if (!parsed.ok) {
      throw new Error(parsed.error || "Não foi possível configurar o usuário 'impressora'.");
    }
    return parsed;
  }

  async shareHl1202Printer() {
    if (process.platform !== 'win32') {
      throw new Error('Compartilhamento de impressora disponível apenas no Windows.');
    }

    const ps = `
      [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
      try {
        $hlPrinters = @(Get-Printer -ErrorAction SilentlyContinue | Where-Object {
          $_.Name -match '1202' -or $_.DriverName -match '1202'
        })

        if ($hlPrinters.Count -eq 0) {
          [PSCustomObject]@{ ok = $false; found = $false; error = 'Nenhuma impressora HL-1202 instalada foi encontrada ainda.' } | ConvertTo-Json -Compress
          exit 0
        }

        $sharedList = @()
        foreach ($p in $hlPrinters) {
          $shareName = ($p.Name -replace '[^A-Za-z0-9_-]', '')
          if ([string]::IsNullOrWhiteSpace($shareName)) { $shareName = 'BrotherHL1202' }
          if ($shareName.Length -gt 80) { $shareName = $shareName.Substring(0, 80) }

          Set-Printer -Name $p.Name -Shared $true -ShareName $shareName -ErrorAction Stop
          $sharedList += [PSCustomObject]@{
            name = $p.Name
            shareName = $shareName
            driverName = $p.DriverName
          }
        }

        [PSCustomObject]@{
          ok = $true
          found = $true
          shared = $sharedList
        } | ConvertTo-Json -Depth 4 -Compress
      } catch {
        [PSCustomObject]@{
          ok = $false
          found = $true
          error = "Erro ao compartilhar HL-1202 na rede: $($_.Exception.Message)"
        } | ConvertTo-Json -Compress
      }
    `;

    const { stdout } = await runPs(ps, 20000);
    return JSON.parse(stdout.trim());
  }

  _startHl1202AutoShareWatcher(installerPid = 0) {
    if (this._hlWatcherActive) return;
    this._hlWatcherActive = true;
    this.hl1202AutoShareState = {
      status: 'watching',
      message: 'Aguardando conclusão da instalação da HL-1202 para compartilhar automaticamente na rede...',
      sharedPrinters: [],
      error: null
    };

    const pidNum = Number(installerPid) || 0;
    const waitAndShare = async () => {
      try {
        const deadline = Date.now() + 5 * 60 * 1000; // até 5 minutos

        // Se temos PID do instalador, aguarda ele encerrar primeiro (ou timeout de 5 min)
        if (pidNum > 0) {
          while (Date.now() < deadline) {
            const { stdout } = await runPs(
              `if (Get-Process -Id ${pidNum} -ErrorAction SilentlyContinue) { 'RUNNING' } else { 'EXITED' }`,
              10000
            ).catch(() => ({ stdout: 'EXITED' }));
            if ((stdout || '').trim() === 'EXITED') break;
            await new Promise((r) => setTimeout(r, 3000));
          }
        }

        // Aguarda processos residuais de instalação da HL-1202 e o registro da impressora no spooler
        while (Date.now() < deadline) {
          const { stdout: procOut } = await runPs(
            `if (Get-Process -Name '*hl1202*','*brmfc*','*setup*' -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match 'hl1202' }) { 'BUSY' } else { 'IDLE' }`,
            10000
          ).catch(() => ({ stdout: 'IDLE' }));

          if ((procOut || '').trim() === 'IDLE') {
            const shareRes = await this.shareHl1202Printer().catch(() => null);
            if (shareRes && shareRes.ok && shareRes.found) {
              this.hl1202AutoShareState = {
                status: 'shared',
                message: `Impressora HL-1202 compartilhada na rede com sucesso (${(shareRes.shared || []).map((s) => s.shareName).join(', ')}).`,
                sharedPrinters: shareRes.shared || [],
                error: null
              };
              return;
            }
          }
          await new Promise((r) => setTimeout(r, 4000));
        }

        this.hl1202AutoShareState = {
          status: 'timeout',
          message: 'Tempo de espera excedido. Use o botão "Compartilhar HL-1202" manualmente após finalizar o assistente.',
          sharedPrinters: [],
          error: null
        };
      } catch (err) {
        this.hl1202AutoShareState = {
          status: 'error',
          message: err.message,
          sharedPrinters: [],
          error: err.message
        };
      } finally {
        this._hlWatcherActive = false;
      }
    };

    waitAndShare();
  }

  getHl1202AutoShareState() {
    return this.hl1202AutoShareState || { status: 'idle', message: '', sharedPrinters: [], error: null };
  }

  async launchDriver(driverId) {
    const item = PRINTER_DRIVERS_CATALOG.find((d) => d.id === driverId);
    if (!item) {
      throw new Error(`Driver '${driverId}' não encontrado no catálogo.`);
    }

    let userSetup = null;
    const isHl1202 = item.modelCode === 'hl1202';
    if (isHl1202) {
      userSetup = await this.ensurePrinterAdminUser();
    }

    const result = await this._runWithKryptoShare(item.uncPath, false);

    if (isHl1202) {
      this._startHl1202AutoShareWatcher(result.pid || 0);
    }

    return {
      ...result,
      driver: item,
      userSetup,
      autoShareWatching: isHl1202
    };
  }

  async _ensureDriversShareConnection() {
    return ensureKryptoShareConnection();
  }

  async listRegisteredSharedPrinters() {
    await this._ensureDriversShareConnection();
    if (!fs.existsSync(SHARED_PRINTERS_REMOTE_JSON)) return [];
    try {
      const raw = fs.readFileSync(SHARED_PRINTERS_REMOTE_JSON, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  async _saveRegisteredSharedPrinters(list) {
    await this._ensureDriversShareConnection();
    fs.mkdirSync(DRIVERS_FOLDER_PATH, { recursive: true });
    fs.writeFileSync(SHARED_PRINTERS_REMOTE_JSON, JSON.stringify(list, null, 2), 'utf8');
  }

  _validateIpOrHost(rawIp) {
    const clean = String(rawIp || '').trim().replace(/^\\\\+/, '');
    if (!clean) {
      throw new Error('Informe o endereço IP do computador onde a impressora está compartilhada.');
    }
    if (!/^[A-Za-z0-9._-]+$/.test(clean)) {
      throw new Error('Endereço IP ou hostname inválido.');
    }
    return clean;
  }

  async registerSharedPrinter({ name, ip }) {
    const cleanIp = this._validateIpOrHost(ip);
    const cleanName = String(name || '').trim() || `Impressora (${cleanIp})`;
    const list = await this.listRegisteredSharedPrinters();

    const existing = list.find((item) => item.ip.toLowerCase() === cleanIp.toLowerCase());
    if (existing) {
      existing.name = cleanName;
      existing.updatedAt = formatLocalDateTime();
      await this._saveRegisteredSharedPrinters(list);
      return existing;
    }

    const created = {
      id: crypto.randomUUID(),
      name: cleanName,
      ip: cleanIp,
      lastShareName: null,
      lastConnectedAt: null,
      createdAt: formatLocalDateTime()
    };
    list.unshift(created);
    await this._saveRegisteredSharedPrinters(list);
    return created;
  }

  async updateRegisteredSharedPrinter(id, { name, ip, lastShareName }) {
    const list = await this.listRegisteredSharedPrinters();
    const existing = list.find((item) => item.id === id);
    if (!existing) {
      const err = new Error('Impressora compartilhada cadastrada não encontrada.');
      err.status = 404;
      throw err;
    }

    const cleanIp = this._validateIpOrHost(ip);
    const duplicate = list.find(
      (item) => item.id !== id && item.ip.toLowerCase() === cleanIp.toLowerCase()
    );
    if (duplicate) {
      const err = new Error(`Já existe outra impressora cadastrada com o IP ${cleanIp}.`);
      err.status = 400;
      throw err;
    }

    existing.name = String(name || '').trim() || `Impressora (${cleanIp})`;
    existing.ip = cleanIp;
    if (lastShareName !== undefined) {
      existing.lastShareName = String(lastShareName || '').trim() || null;
    }
    existing.updatedAt = formatLocalDateTime();

    await this._saveRegisteredSharedPrinters(list);
    return existing;
  }

  async removeRegisteredSharedPrinter(id) {
    const list = await this.listRegisteredSharedPrinters();
    const filtered = list.filter((item) => item.id !== id);
    await this._saveRegisteredSharedPrinters(filtered);
    return { removed: filtered.length !== list.length };
  }

  _ensureConnectPsScript() {
    const scriptBody = fs.readFileSync(CONNECT_SCRIPT_PATH, 'utf8');
    const hash = crypto.createHash('sha256').update(scriptBody, 'utf8').digest('hex').slice(0, 12);
    const runtimeDir = path.join(dataDir(), 'scripts');
    fs.mkdirSync(runtimeDir, { recursive: true });
    const runtimePath = path.join(runtimeDir, `printer-connect-${hash}.ps1`);

    if (!fs.existsSync(runtimePath)) {
      const contentWithBom = scriptBody.startsWith('\uFEFF') ? scriptBody : `\uFEFF${scriptBody}`;
      fs.writeFileSync(runtimePath, contentWithBom, { encoding: 'utf8' });
    }
    return runtimePath;
  }

  async connectSharedPrinterByIp({ ip, shareName = '', id = '' }) {
    if (process.platform !== 'win32') {
      throw new Error('Conexão com impressoras compartilhadas disponível apenas no Windows.');
    }

    const cleanIp = this._validateIpOrHost(ip);
    const runtimeScriptPath = this._ensureConnectPsScript();
    const psArgs = [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy', 'Bypass',
      '-File', runtimeScriptPath,
      '-Ip', cleanIp
    ];
    if (String(shareName || '').trim()) {
      psArgs.push('-RequestedShare', String(shareName).trim());
    }

    const { stdout } = await execFileAsync('powershell.exe', psArgs, {
      windowsHide: true,
      timeout: 45000,
      maxBuffer: 5 * 1024 * 1024
    });
    const trimmed = (stdout || '').trim();
    const jsonLine = trimmed.split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{')) || trimmed;
    const parsed = JSON.parse(jsonLine);

    if (!parsed.ok) {
      throw new Error(parsed.error || `Não foi possível conectar à impressora em \\\\${cleanIp}.`);
    }

    // Atualiza o registro salvo na rede caso exista
    try {
      const list = await this.listRegisteredSharedPrinters();
      const match = list.find((item) => (id && item.id === id) || item.ip.toLowerCase() === cleanIp.toLowerCase());
      if (match) {
        match.lastShareName = (parsed.installed && parsed.installed[0]?.shareName) || match.lastShareName;
        match.lastConnectedAt = formatLocalDateTime();
        await this._saveRegisteredSharedPrinters(list);
      }
    } catch {}

    return parsed;
  }

  async openDriversFolder() {
    return this._runWithKryptoShare(DRIVERS_FOLDER_PATH, true);
  }
}

const printerManagerService = new PrinterManagerService();

module.exports = { PrinterManagerService, printerManagerService };
