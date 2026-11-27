'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { AppError, validationError } = require('../utils/app-error');
const { formatLocalDateTime } = require('../utils/local-date');
const { dataDir } = require('../utils/paths');

const execFileAsync = promisify(execFile);

const SCRIPT_PATH = path.resolve(__dirname, '../scripts/browser-downloads.ps1');

const FORBIDDEN_SYSTEM_PREFIXES = [
  'c:\\windows',
  'c:\\program files',
  'c:\\program files (x86)',
  'c:\\programdata',
  'c:\\$recycle.bin',
  'c:\\system volume information'
];

function formatBytes(bytes) {
  const num = Number(bytes) || 0;
  if (num <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(Math.floor(Math.log(num) / Math.log(1024)), units.length - 1);
  const val = num / Math.pow(1024, idx);
  return `${val.toFixed(idx >= 2 ? 1 : 0)} ${units[idx]}`;
}

class BrowserDownloadsService {
  /**
   * Garante um arquivo .ps1 executável fora do ASAR (em %APPDATA%\DC-TI\scripts\)
   * gravado com BOM UTF-8 para compatibilidade com Windows PowerShell 5.1.
   */
  _ensureRuntimePsScript() {
    const scriptBody = fs.readFileSync(SCRIPT_PATH, 'utf8');
    const hash = crypto.createHash('sha256').update(scriptBody, 'utf8').digest('hex').slice(0, 12);
    const runtimeDir = path.join(dataDir(), 'scripts');
    fs.mkdirSync(runtimeDir, { recursive: true });
    const runtimePath = path.join(runtimeDir, `browser-downloads-${hash}.ps1`);

    if (!fs.existsSync(runtimePath)) {
      const contentWithBom = scriptBody.startsWith('\uFEFF') ? scriptBody : `\uFEFF${scriptBody}`;
      fs.writeFileSync(runtimePath, contentWithBom, { encoding: 'utf8' });
    }
    return runtimePath;
  }

  /**
   * Valida o caminho de destino informado pelo técnico antes de invocar o PowerShell.
   */
  _validateTargetPath(rawPath) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) {
      throw validationError('Informe o diretório de destino para os downloads.');
    }

    const normalized = path.win32.normalize(rawPath.trim());
    if (!/^[A-Za-z]:\\/.test(normalized)) {
      throw validationError('O diretório de destino deve ser um caminho absoluto do Windows (ex.: D:\\Armazenamento\\Downloads).');
    }

    // Remove a letra de unidade (C:\) antes de checar caracteres inválidos no restante do caminho
    const withoutDrive = normalized.slice(3);
    if (/[<>"|?*]/.test(withoutDrive) || withoutDrive.includes(':')) {
      throw validationError('O caminho informado contém caracteres inválidos para o sistema de arquivos.');
    }

    // Evita apontar para a raiz pura de uma unidade (ex.: C:\ ou D:\)
    if (withoutDrive.replace(/\\+$/, '') === '') {
      throw validationError('Selecione ou informe uma subpasta específica (ex.: D:\\Armazenamento\\Downloads) em vez da raiz do disco.');
    }

    const lower = normalized.toLowerCase().replace(/\\+$/, '');
    for (const prefix of FORBIDDEN_SYSTEM_PREFIXES) {
      if (lower === prefix || lower.startsWith(`${prefix}\\`)) {
        throw validationError(`Por segurança, não é permitido redirecionar downloads para pastas protegidas do sistema (${prefix}).`);
      }
    }

    return normalized.replace(/\\+$/, '');
  }

  /**
   * Executa o script browser-downloads.ps1 de forma oculta (windowsHide: true)
   * com saída estruturada em JSON UTF-8.
   */
  async _runPsAction(action, params = {}) {
    if (process.platform !== 'win32') {
      throw new AppError('E_UNSUPPORTED_OS', 'O redirecionamento de downloads de navegadores é suportado apenas em sistemas Windows.');
    }

    const runtimeScriptPath = this._ensureRuntimePsScript();
    const psArgs = [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy', 'Bypass',
      '-File', runtimeScriptPath,
      '-Action', String(action)
    ];

    const allowedParams = [
      'TargetPath',
      'CreateDirectory',
      'ApplyChromiumPolicies',
      'UpdateFirefox',
      'CloseBrowsers'
    ];

    for (const key of allowedParams) {
      const val = params[key];
      if (val !== undefined && val !== null && String(val) !== '') {
        psArgs.push(`-${key}`, String(val));
      }
    }

    try {
      const { stdout } = await execFileAsync('powershell.exe', psArgs, {
        windowsHide: true,
        timeout: 45000,
        maxBuffer: 5 * 1024 * 1024
      });

      const trimmed = (stdout || '').trim();
      if (!trimmed) {
        throw new AppError('E_PS_EMPTY', `Nenhuma resposta recebida do script PowerShell na ação '${action}'.`);
      }

      const jsonLine = trimmed.split(/\r?\n/).reverse().find((line) => line.trim().startsWith('{')) || trimmed;
      const parsed = JSON.parse(jsonLine);

      if (parsed && parsed.success === false && parsed.error) {
        throw new AppError('E_BROWSER_DOWNLOADS_OS', parsed.error);
      }
      return parsed;
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (err.stdout) {
        const jsonLine = String(err.stdout).trim().split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{'));
        if (jsonLine) {
          try {
            const parsedErr = JSON.parse(jsonLine);
            if (parsedErr && parsedErr.error) {
              throw new AppError('E_BROWSER_DOWNLOADS_OS', parsedErr.error);
            }
          } catch (parseErr) {
            if (parseErr instanceof AppError) throw parseErr;
          }
        }
      }
      throw new AppError('E_BROWSER_DOWNLOADS_EXEC', `Falha ao executar automação de navegadores: ${err.message}`);
    }
  }

  /**
   * Inspeciona o estado atual da Known Folder Downloads, políticas Chromium,
   * perfis do Firefox, navegadores abertos e unidades disponíveis.
   */
  async inspect() {
    const raw = await this._runPsAction('Inspect');
    const drives = (raw.drives || []).map((d) => {
      const total = Number(d.totalBytes) || 0;
      const free = Number(d.freeBytes) || 0;
      return {
        ...d,
        freeFormatted: formatBytes(free),
        totalFormatted: formatBytes(total),
        freePercent: total > 0 ? Math.round((free / total) * 100) : 0
      };
    });

    return {
      ...raw,
      drives,
      inspectedAtLocal: formatLocalDateTime()
    };
  }

  /**
   * Aplica o redirecionamento global de downloads nos navegadores e Known Folder.
   */
  async apply(payload = {}) {
    const targetPath = this._validateTargetPath(payload.targetPath);
    const createDirectory = payload.createDirectory !== false ? '1' : '0';
    const applyChromiumPolicies = payload.applyChromiumPolicies !== false ? '1' : '0';
    const updateFirefox = payload.updateFirefox !== false ? '1' : '0';
    const closeBrowsers = payload.closeBrowsers === true ? '1' : '0';

    const result = await this._runPsAction('Apply', {
      TargetPath: targetPath,
      CreateDirectory: createDirectory,
      ApplyChromiumPolicies: applyChromiumPolicies,
      UpdateFirefox: updateFirefox,
      CloseBrowsers: closeBrowsers
    });

    return {
      ...result,
      executedAtLocal: formatLocalDateTime()
    };
  }

  /**
   * Restaura o padrão do Windows (%USERPROFILE%\Downloads), remove políticas HKLM
   * e limpa diretivas user.js do Firefox.
   */
  async restore(payload = {}) {
    const closeBrowsers = payload.closeBrowsers === true ? '1' : '0';

    const result = await this._runPsAction('Restore', {
      CloseBrowsers: closeBrowsers
    });

    return {
      ...result,
      executedAtLocal: formatLocalDateTime()
    };
  }
}

module.exports = {
  browserDownloadsService: new BrowserDownloadsService(),
  BrowserDownloadsService
};
