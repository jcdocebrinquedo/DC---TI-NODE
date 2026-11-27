'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { Worker } = require('node:worker_threads');
const { AppError, validationError } = require('../utils/app-error');
const { formatLocalDateTime } = require('../utils/local-date');
const { dataDir } = require('../utils/paths');
const { browserDownloadsService } = require('./browser-downloads.service');

const execFileAsync = promisify(execFile);

const SCRIPT_PATH = path.resolve(__dirname, '../scripts/known-folders.ps1');
const ALLOWED_FOLDER_KEYS = new Set(['downloads', 'desktop', 'documents', 'pictures']);

const FOLDER_META = {
  downloads: {
    key: 'downloads',
    label: 'Downloads',
    default_dir_name: 'Downloads',
    guid: '{374DE290-123F-4565-9164-39C4925E467B}',
    recommended: true,
    default_selected: true,
    warning_badge: null
  },
  desktop: {
    key: 'desktop',
    label: 'Área de Trabalho (Desktop)',
    default_dir_name: 'Desktop',
    guid: '{B4BFCC3A-DB2C-424C-B029-7FE99A87C641}',
    recommended: true,
    default_selected: true,
    warning_badge: null
  },
  documents: {
    key: 'documents',
    label: 'Documentos',
    default_dir_name: 'Documents',
    guid: '{FDD39AD0-238F-46AF-ADB4-6C85480369C7}',
    recommended: false,
    default_selected: false,
    warning_badge: 'Atenção: Pode exigir reconfiguração de arquivos .PST no Outlook'
  },
  pictures: {
    key: 'pictures',
    label: 'Imagens',
    default_dir_name: 'Pictures',
    guid: '{33E28130-4E1E-4676-835A-98395C3BC3BB}',
    recommended: false,
    default_selected: false,
    warning_badge: null
  }
};

// Worker assincrono para calculo de tamanho, contagem de arquivos e deteccao de .PST
// sem bloquear o event loop e ignorando junctions/symlinks protegidos do Windows.
const SIZE_SCAN_WORKER = `
const fs = require('node:fs');
const path = require('node:path');
const { parentPort, workerData } = require('worker_threads');

const JUNCTION_NAMES = new Set([
  'my music', 'my pictures', 'my videos',
  'minhas músicas', 'minhas imagens', 'meus vídeos'
]);

function scanFolder(rootPath, checkPst) {
  let totalBytes = 0;
  let fileCount = 0;
  let dirCount = 0;
  let pstCount = 0;
  const pstFiles = [];

  if (!rootPath || !fs.existsSync(rootPath)) {
    return { totalBytes: 0, fileCount: 0, dirCount: 0, pstCount: 0, pstFiles: [] };
  }

  const stack = [{ dir: rootPath, depth: 0 }];
  while (stack.length > 0) {
    const { dir, depth } = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (depth === 0 && JUNCTION_NAMES.has(entry.name.toLowerCase())) {
          try {
            const lst = fs.lstatSync(fullPath);
            if (lst.isSymbolicLink()) continue;
          } catch {
            continue;
          }
        }
        dirCount++;
        stack.push({ dir: fullPath, depth: depth + 1 });
      } else if (entry.isFile()) {
        try {
          const st = fs.statSync(fullPath);
          totalBytes += st.size;
          fileCount++;
          if (checkPst && entry.name.toLowerCase().endsWith('.pst')) {
            pstCount++;
            if (pstFiles.length < 10) pstFiles.push(fullPath);
          }
        } catch {}
      }
    }
  }

  return { totalBytes, fileCount, dirCount, pstCount, pstFiles };
}

const out = {};
for (const item of workerData.folders) {
  out[item.key] = scanFolder(item.path, item.key === 'documents');
}
parentPort.postMessage(out);
`;

// Tabela oficial OEM CP850 (0x80..0xFF) usada pelo robocopy.exe no Windows pt-BR/Ocidental em pipes
const CP850_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒ' +
  'áíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐' +
  '└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀' +
  'ÓßÔÒõÕµþÞÚÛÙýÝ¯´­±‗¾¶§÷¸°¨·¹³²■\u00A0';

const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });

function decodeRobocopyChunk(buf) {
  if (!buf || buf.length === 0) return '';
  // Remove eventual BOM FF FE / UTF-8 EF BB BF
  let slice = buf;
  if (slice.length >= 2 && slice[0] === 0xff && slice[1] === 0xfe) {
    slice = slice.subarray(2);
  }
  try {
    return UTF8_FATAL_DECODER.decode(slice);
  } catch {
    let out = '';
    for (let i = 0; i < slice.length; i++) {
      const b = slice[i];
      out += b < 0x80 ? String.fromCharCode(b) : CP850_HIGH[b - 0x80];
    }
    return out;
  }
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function normalizeWinPath(raw) {
  if (typeof raw !== 'string') return '';
  let p = raw.trim().replace(/\//g, '\\');
  p = p.replace(/\\{2,}/g, '\\');
  if (/^[A-Za-z]:$/.test(p)) {
    return `${p.toUpperCase()}\\`;
  }
  if (/^[A-Za-z]:\\/.test(p)) {
    p = p[0].toUpperCase() + p.slice(1);
    if (p.length > 3) {
      p = p.replace(/\\+$/, '');
    }
  }
  return p;
}

function isPureDriveRoot(winPath) {
  const norm = normalizeWinPath(winPath);
  return /^[A-Za-z]:\\$/.test(norm);
}

function getDriveLetter(winPath) {
  const m = /^([A-Za-z]:)/.exec(normalizeWinPath(winPath));
  return m ? m[1].toUpperCase() : '';
}

function pathsEqual(a, b) {
  return normalizeWinPath(a).toLowerCase() === normalizeWinPath(b).toLowerCase();
}

function isSubPathOf(child, parent) {
  const c = normalizeWinPath(child).toLowerCase().replace(/\\+$/, '');
  const p = normalizeWinPath(parent).toLowerCase().replace(/\\+$/, '');
  if (!c || !p) return false;
  return c.startsWith(`${p}\\`);
}

function validateWindowsBasePathSyntax(rawPath) {
  const trimmed = String(rawPath ?? '').trim();
  if (!trimmed) {
    return 'Informe o diretório base de destino (ex.: D:\\Armazenamento).';
  }
  if (trimmed.length > 200) {
    return 'O caminho de destino excede o limite seguro de 200 caracteres.';
  }
  const normalized = normalizeWinPath(trimmed);
  if (!/^[A-Za-z]:\\/.test(normalized)) {
    return 'O diretório de destino deve ser um caminho local absoluto do Windows (ex.: D:\\Armazenamento).';
  }
  const afterDrive = normalized.slice(3);
  if (/[<>"|?*]/.test(afterDrive) || afterDrive.includes(':')) {
    return 'O diretório de destino contém caracteres inválidos para o Windows (< > " | ? * :).';
  }
  const segments = afterDrive.split('\\').filter(Boolean);
  if (segments.some(seg => seg === '.' || seg === '..' || /[. ]$/.test(seg))) {
    return 'O diretório de destino contém segmentos inválidos ("..", "." ou terminado em ponto/espaço).';
  }
  return null;
}

function findNearestExistingDir(targetPath) {
  let current = normalizeWinPath(targetPath);
  const visited = new Set();
  while (current && !visited.has(current.toLowerCase())) {
    visited.add(current.toLowerCase());
    if (fs.existsSync(current)) {
      try {
        if (fs.statSync(current).isDirectory()) return current;
      } catch {}
    }
    const parent = path.dirname(current);
    if (!parent || parent === current) break;
    current = parent;
  }
  return null;
}

function testWritePermission(targetPath) {
  const checkDir = findNearestExistingDir(targetPath);
  if (!checkDir) {
    return {
      writable: false,
      checked_dir: null,
      error: `A unidade ou diretório raiz de '${targetPath}' não está acessível.`
    };
  }

  const probeName = `.dc_ti_write_probe_${crypto.randomBytes(6).toString('hex')}.tmp`;
  const probeFile = path.join(checkDir, probeName);
  try {
    fs.writeFileSync(probeFile, 'DC-TI write permission check', { encoding: 'utf8' });
    fs.unlinkSync(probeFile);
    return { writable: true, checked_dir: checkDir, error: null };
  } catch (err) {
    try {
      if (fs.existsSync(probeFile)) fs.unlinkSync(probeFile);
    } catch {}
    return {
      writable: false,
      checked_dir: checkDir,
      error: `Sem permissão de escrita em '${checkDir}': ${err.message}`
    };
  }
}

class KnownFoldersService {
  constructor() {
    this.nativeFolderPicker = null;
    this.activeOperation = null;
    this._cachedScript = null;
  }

  /**
   * Permite ao processo principal Electron registrar o dialog.showOpenDialog nativo.
   * @param {(initialPath?: string) => Promise<{ cancelled: boolean, path: string | null }>} pickerFn
   */
  setNativeFolderPicker(pickerFn) {
    this.nativeFolderPicker = typeof pickerFn === 'function' ? pickerFn : null;
  }

  /**
   * Garante um arquivo .ps1 executável fora do ASAR (em %APPDATA%\DC-TI\scripts\)
   * gravado com BOM UTF-8 para que o Windows PowerShell 5.1 interprete acentos
   * corretamente via -File em desenvolvimento e no executável empacotado.
   */
  _ensureRuntimePsScript() {
    const scriptBody = fs.readFileSync(SCRIPT_PATH, 'utf8');
    const hash = crypto.createHash('sha256').update(scriptBody, 'utf8').digest('hex').slice(0, 12);
    const runtimeDir = path.join(dataDir(), 'scripts');
    fs.mkdirSync(runtimeDir, { recursive: true });
    const runtimePath = path.join(runtimeDir, `known-folders-${hash}.ps1`);

    if (!fs.existsSync(runtimePath)) {
      const contentWithBom = scriptBody.startsWith('\uFEFF') ? scriptBody : `\uFEFF${scriptBody}`;
      fs.writeFileSync(runtimePath, contentWithBom, { encoding: 'utf8' });
    }
    return runtimePath;
  }

  /**
   * Executa o script known-folders.ps1 via execFile (shell: false — sem risco de injeção)
   * com saída estritamente em JSON UTF-8.
   */
  async _runPsAction(action, params = {}, options = {}) {
    if (process.platform !== 'win32') {
      throw new AppError('E_UNSUPPORTED_OS', 'A migração de Pastas Conhecidas é suportada apenas em sistemas Windows.');
    }

    const runtimeScriptPath = this._ensureRuntimePsScript();
    const psArgs = [];
    if (options.sta) psArgs.push('-STA');
    psArgs.push(
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy', 'Bypass',
      '-File', runtimeScriptPath,
      '-Action', String(action)
    );

    const allowedParamNames = [
      'FolderKey',
      'TargetPath',
      'OldPath',
      'UseEnvVarDefault',
      'RestartExplorer',
      'InitialPath'
    ];
    for (const key of allowedParamNames) {
      const val = params[key];
      if (val !== undefined && val !== null && String(val) !== '') {
        psArgs.push(`-${key}`, String(val));
      }
    }

    try {
      const { stdout } = await execFileAsync('powershell.exe', psArgs, {
        windowsHide: true,
        timeout: options.timeoutMs || 45000,
        maxBuffer: 10 * 1024 * 1024
      });

      const trimmed = (stdout || '').trim();
      if (!trimmed) {
        throw new AppError('E_PS_EMPTY', `Nenhuma resposta recebida do script Win32 na ação '${action}'.`);
      }

      const jsonLine = trimmed.split(/\r?\n/).reverse().find(l => l.trim().startsWith('{')) || trimmed;
      const parsed = JSON.parse(jsonLine);
      if (parsed && parsed.ok === false) {
        throw new AppError('E_KNOWN_FOLDER_OS', parsed.error || `Falha na ação '${action}'.`);
      }
      return parsed;
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (err.stdout) {
        try {
          const line = String(err.stdout).trim().split(/\r?\n/).reverse().find(l => l.trim().startsWith('{'));
          if (line) {
            const parsed = JSON.parse(line);
            if (parsed && parsed.error) {
              throw new AppError('E_KNOWN_FOLDER_OS', parsed.error);
            }
          }
        } catch (nested) {
          if (nested instanceof AppError) throw nested;
        }
      }
      throw new AppError('E_KNOWN_FOLDER_EXEC', `Erro ao executar camada Win32 (${action}): ${err.message}`);
    }
  }

  _scanFolderSizesAsync(foldersList) {
    return new Promise((resolve) => {
      const worker = new Worker(SIZE_SCAN_WORKER, {
        eval: true,
        workerData: {
          folders: foldersList.map(f => ({ key: f.key, path: f.current_path }))
        }
      });

      let settled = false;
      const finish = (val) => {
        if (!settled) {
          settled = true;
          resolve(val);
        }
      };

      worker.on('message', (data) => finish(data || {}));
      worker.on('error', () => finish({}));
      worker.on('exit', () => finish({}));
    });
  }

  /**
   * Inspeciona os caminhos oficiais (Win32 SHGetKnownFolderPath), calcula tamanhos,
   * detecta OneDrive e lista discos locais disponíveis com espaço livre.
   */
  async inspectState() {
    const raw = await this._runPsAction('Inspect', {}, { timeoutMs: 30000 });
    const rawFolders = Array.isArray(raw.folders) ? raw.folders : (raw.folders ? [raw.folders] : []);
    const rawDrives = Array.isArray(raw.drives) ? raw.drives : (raw.drives ? [raw.drives] : []);

    const sizeMap = await this._scanFolderSizesAsync(rawFolders);

    const folders = rawFolders.map((f) => {
      const meta = FOLDER_META[f.key] || {};
      const stats = sizeMap[f.key] || { totalBytes: 0, fileCount: 0, dirCount: 0, pstCount: 0, pstFiles: [] };
      const sizeBytes = Number(stats.totalBytes) || 0;
      const fileCount = Number(stats.fileCount) || 0;

      return {
        key: f.key,
        label: meta.label || f.label,
        default_dir_name: meta.default_dir_name || f.default_dir_name,
        guid: meta.guid || f.guid,
        current_path: normalizeWinPath(f.current_path),
        default_path: normalizeWinPath(f.default_path),
        registry_raw: f.registry_raw || null,
        source_api: f.source_api || 'SHGetKnownFolderPath',
        drive_letter: (f.drive_letter || getDriveLetter(f.current_path) || 'C:').toUpperCase(),
        exists: Boolean(f.exists),
        is_default: Boolean(f.is_default),
        recommended: Boolean(meta.recommended),
        default_selected: Boolean(meta.default_selected),
        warning_badge: meta.warning_badge || null,
        size_bytes: sizeBytes,
        size_mb: Math.round((sizeBytes / (1024 * 1024)) * 100) / 100,
        size_gb: Math.round((sizeBytes / (1024 * 1024 * 1024)) * 100) / 100,
        size_formatted: formatBytes(sizeBytes),
        file_count: fileCount,
        dir_count: Number(stats.dirCount) || 0,
        has_pst_files: Boolean(stats.pstCount > 0),
        pst_files: Array.isArray(stats.pstFiles) ? stats.pstFiles : [],
        onedrive_synced: Boolean(f.onedrive_synced),
        onedrive_reason: f.onedrive_reason || null
      };
    });

    const sourceDriveSet = new Set(folders.map(f => f.drive_letter));
    const systemDrive = (raw.system_drive || 'C:').toUpperCase();

    const drives = rawDrives.map((d) => {
      const letter = String(d.letter || '').toUpperCase();
      return {
        letter,
        root: `${letter}\\`,
        label: d.label || 'Disco Local',
        file_system: d.file_system || 'NTFS',
        drive_type: d.drive_type || 'Fixed',
        total_bytes: Number(d.total_bytes) || 0,
        free_bytes: Number(d.free_bytes) || 0,
        used_bytes: Number(d.used_bytes) || 0,
        total_gb: Number(d.total_gb) || 0,
        free_gb: Number(d.free_gb) || 0,
        used_gb: Number(d.used_gb) || 0,
        free_formatted: formatBytes(Number(d.free_bytes) || 0),
        total_formatted: formatBytes(Number(d.total_bytes) || 0),
        used_percent: Number(d.used_percent) || 0,
        is_system_drive: Boolean(d.is_system_drive) || letter === systemDrive,
        hosts_known_folders: sourceDriveSet.has(letter)
      };
    });

    // Discos locais secundarios disponiveis (exclui unidade do sistema)
    const secondaryDrives = drives.filter(d => !d.is_system_drive);
    const primarySourceDrive = drives.find(d => d.letter === (folders[0]?.drive_letter || systemDrive)) || drives[0] || null;
    const onedriveSyncedFolders = folders.filter(f => f.onedrive_synced).map(f => ({
      key: f.key,
      label: f.label,
      path: f.current_path,
      reason: f.onedrive_reason
    }));

    return {
      username: raw.username || process.env.USERNAME || 'Usuario',
      user_domain: raw.user_domain || process.env.USERDOMAIN || '',
      user_profile: normalizeWinPath(raw.user_profile || process.env.USERPROFILE || ''),
      system_drive: systemDrive,
      primary_source_drive: primarySourceDrive,
      onedrive: {
        installed: Boolean(raw.onedrive?.installed),
        process_running: Boolean(raw.onedrive?.process_running),
        user_folders: Array.isArray(raw.onedrive?.user_folders) ? raw.onedrive.user_folders : [],
        any_folder_synced: onedriveSyncedFolders.length > 0,
        synced_folders: onedriveSyncedFolders
      },
      folders,
      drives,
      secondary_drives: secondaryDrives,
      any_non_default: folders.some(f => !f.is_default),
      busy: Boolean(this.activeOperation),
      inspected_at_local: formatLocalDateTime()
    };
  }

  /**
   * Abre seletor de pastas nativo do Windows (Electron dialog ou PowerShell WinForms).
   */
  async browseFolder(initialPath = '') {
    const cleanInit = initialPath ? normalizeWinPath(initialPath) : '';
    const validInit = cleanInit && fs.existsSync(cleanInit) ? cleanInit : '';

    if (this.nativeFolderPicker) {
      return await this.nativeFolderPicker(validInit);
    }

    const res = await this._runPsAction('BrowseFolder', { InitialPath: validInit }, { sta: true, timeoutMs: 120000 });
    return {
      cancelled: Boolean(res.cancelled || !res.path),
      path: res.path ? normalizeWinPath(res.path) : null
    };
  }

  /**
   * Validação completa pré-execução (Safety Checks) no servidor.
   */
  async validateMigration(payload = {}, preloadedState = null) {
    const state = preloadedState || await this.inspectState();

    const rawFolders = Array.isArray(payload.folders) ? payload.folders : [];
    const selectedKeys = [...new Set(rawFolders.map(k => String(k).trim().toLowerCase()).filter(k => ALLOWED_FOLDER_KEYS.has(k)))];
    const createSubfolders = payload.create_subfolders !== false;
    const acknowledgeOneDrive = Boolean(payload.acknowledge_onedrive);
    const rawDest = String(payload.destination_base ?? '').trim();

    const errors = [];
    const warnings = [];

    if (selectedKeys.length === 0) {
      errors.push('Selecione pelo menos uma pasta de usuário para migrar.');
    }

    const pathSyntaxError = validateWindowsBasePathSyntax(rawDest);
    if (pathSyntaxError) {
      errors.push(pathSyntaxError);
    }

    const normalizedDest = pathSyntaxError ? '' : normalizeWinPath(rawDest);

    // Regra obrigatoria: impedir destino raiz pura (ex.: D:\) caso criar subpastas esteja desmarcado
    if (normalizedDest && !createSubfolders && isPureDriveRoot(normalizedDest)) {
      errors.push(`Não é permitido migrar diretamente para a raiz da unidade (${normalizedDest}) com a opção "Criar subpastas automaticamente" desmarcada.`);
    }

    if (selectedKeys.length > 1 && !createSubfolders) {
      errors.push('Para migrar múltiplas pastas simultaneamente, mantenha ativada a opção "Criar subpastas automaticamente" para não misturar os arquivos no mesmo diretório.');
    }

    const targetDriveLetter = normalizedDest ? getDriveLetter(normalizedDest) : '';
    const targetDrive = state.drives.find(d => d.letter === targetDriveLetter) || null;
    if (normalizedDest && !targetDrive) {
      errors.push(`A unidade de destino '${targetDriveLetter || normalizedDest}' não foi encontrada ou não é um disco local pronto.`);
    }

    const selectedFolders = selectedKeys
      .map(key => state.folders.find(f => f.key === key))
      .filter(Boolean);

    let totalSelectedBytes = 0;
    let totalFiles = 0;
    const mappings = [];
    const onedriveBlockers = [];

    for (const folder of selectedFolders) {
      totalSelectedBytes += folder.size_bytes;
      totalFiles += folder.file_count;

      const targetPath = normalizedDest
        ? normalizeWinPath(createSubfolders ? path.join(normalizedDest, folder.default_dir_name) : normalizedDest)
        : '';

      const alreadyAtTarget = Boolean(targetPath && pathsEqual(folder.current_path, targetPath));
      const nestedConflict = Boolean(
        targetPath && (isSubPathOf(targetPath, folder.current_path) || isSubPathOf(folder.current_path, targetPath))
      );

      if (nestedConflict) {
        errors.push(`Conflito de diretório em '${folder.label}': o destino '${targetPath}' está contido dentro ou engloba a origem '${folder.current_path}'.`);
      }

      if (folder.onedrive_synced) {
        const msg = `${folder.label}: ${folder.onedrive_reason || 'Pasta sincronizada com o Microsoft OneDrive.'}`;
        onedriveBlockers.push({
          key: folder.key,
          label: folder.label,
          path: folder.current_path,
          reason: folder.onedrive_reason || 'Sincronização OneDrive ativa'
        });
        warnings.push(msg);
      }

      if (folder.key === 'documents') {
        warnings.push(
          folder.has_pst_files
            ? `Documentos contém ${folder.pst_files.length} arquivo(s) .PST detectado(s). Feche o Microsoft Outlook antes de migrar e reconfigurar o caminho do arquivo de dados se necessário.`
            : 'Documentos selecionado: pode exigir reconfiguração de arquivos .PST no Microsoft Outlook.'
        );
      }

      mappings.push({
        key: folder.key,
        label: folder.label,
        default_dir_name: folder.default_dir_name,
        guid: folder.guid,
        source_path: folder.current_path,
        target_path: targetPath,
        size_bytes: folder.size_bytes,
        size_formatted: folder.size_formatted,
        file_count: folder.file_count,
        already_at_target: alreadyAtTarget,
        nested_conflict: nestedConflict,
        onedrive_synced: folder.onedrive_synced
      });
    }

    // Validacao de espaco livre no disco destino
    let hasEnoughSpace = true;
    if (targetDrive) {
      const requiredBytes = mappings
        .filter(m => !m.already_at_target)
        .reduce((acc, m) => acc + m.size_bytes, 0);

      if (targetDrive.free_bytes < requiredBytes) {
        hasEnoughSpace = false;
        const missing = requiredBytes - targetDrive.free_bytes;
        errors.push(
          `Espaço livre insuficiente em ${targetDrive.letter} (${targetDrive.free_formatted} livres para ${formatBytes(requiredBytes)} necessários — faltam ${formatBytes(missing)}).`
        );
      }
    }

    // Validacao real de permissao de escrita no destino
    let writeCheck = { writable: false, checked_dir: null, error: null };
    if (normalizedDest && targetDrive) {
      writeCheck = testWritePermission(normalizedDest);
      if (!writeCheck.writable) {
        errors.push(writeCheck.error || `Sem permissão de escrita em '${normalizedDest}'.`);
      }
    }

    // Regra OneDrive: alertar e bloquear ate pausar/desvincular (ou confirmacao explicita)
    const hasOneDriveBlocker = onedriveBlockers.length > 0 && !acknowledgeOneDrive;
    if (hasOneDriveBlocker) {
      errors.push(
        `OneDrive ativo em ${onedriveBlockers.map(b => b.label).join(', ')}. Pause ou desvincule o backup dessas pastas no OneDrive antes de prosseguir.`
      );
    }

    const actionableCount = mappings.filter(m => !m.already_at_target).length;
    if (selectedFolders.length > 0 && actionableCount === 0 && errors.length === 0) {
      errors.push('Todas as pastas selecionadas já estão localizadas no caminho de destino informado.');
    }

    return {
      valid: errors.length === 0,
      errors,
      warnings,
      has_onedrive_blocker: hasOneDriveBlocker,
      onedrive_blockers: onedriveBlockers,
      write_permission: writeCheck,
      has_enough_space: hasEnoughSpace,
      target_drive: targetDrive,
      destination_base: normalizedDest,
      create_subfolders: createSubfolders,
      total_selected_bytes: totalSelectedBytes,
      total_selected_formatted: formatBytes(totalSelectedBytes),
      total_files: totalFiles,
      mappings,
      checked_at_local: formatLocalDateTime()
    };
  }

  /**
   * Preserva o desktop.ini original na pasta destino antes/depois do robocopy.
   */
  _preserveDesktopIni(sourceDir, targetDir, emitLog) {
    try {
      const srcIni = path.join(sourceDir, 'desktop.ini');
      const dstIni = path.join(targetDir, 'desktop.ini');
      if (fs.existsSync(srcIni) && !fs.existsSync(dstIni)) {
        fs.copyFileSync(srcIni, dstIni);
        emitLog('info', `Metadado desktop.ini preservado em '${targetDir}'.`);
      }
    } catch (err) {
      emitLog('warning', `Aviso ao preservar desktop.ini: ${err.message}`);
    }
  }

  /**
   * Executa robocopy silencioso com flags seguras (/E /MOVE /COPY:DAT /R:2 /W:2 /NP /XJ /BYTES /UNICODE)
   * e streaming em tempo real de arquivo atual, bytes movidos, velocidade e arquivos bloqueados.
   */
  _runRobocopyMove({ sourcePath, targetPath, folderLabel, onFileMoved, onLockedFile, onRawLine }) {
    return new Promise((resolve, reject) => {
      const src = normalizeWinPath(sourcePath).replace(/\\+$/, '');
      const dst = normalizeWinPath(targetPath).replace(/\\+$/, '');

      const args = [
        src,
        dst,
        '/E',
        '/MOVE',
        '/COPY:DAT',
        '/R:2',
        '/W:2',
        '/NP',
        '/BYTES',
        '/FP',
        '/XJ',
        '/NDL',
        '/NJH',
        '/NJS'
      ];

      const child = spawn('robocopy.exe', args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });

      const lockedFiles = [];
      let stdoutBuf = '';
      let stderrBuf = '';
      let lastSeenFile = '';

      const processLine = (rawLine) => {
        const line = rawLine.replace(/\uFEFF/g, '').trim();
        if (!line) return;

        // Detecta erros de arquivo bloqueado / em uso / acesso negado no robocopy
        if (/ERROR\s+\d+|ERRO\s+\d+|sharing violation|violação de compartilhamento|acesso negado|access is denied|usado por outro processo|used by another process/i.test(line)) {
          const entry = lastSeenFile ? `${lastSeenFile} — ${line}` : line;
          if (!lockedFiles.includes(entry) && lockedFiles.length < 100) {
            lockedFiles.push(entry);
          }
          if (onLockedFile) onLockedFile(entry);
          return;
        }

        // Linhas padrao do robocopy com /BYTES /FP /NDL /NP:
        // "<Status>\t\t   12345\tC:\Users\...\arquivo.pdf"
        const fileMatch = line.match(/(?:^|\t)\s*(\d{1,15})\t+(.+)$/) || line.match(/(?:^|\t)\s*(\d{1,15})\s+([A-Za-z]:\\.+)$/);
        if (fileMatch) {
          const sizeBytes = Number(fileMatch[1]) || 0;
          const fileName = fileMatch[2].trim();
          if (fileName && !/^\d+(\.\d+)?%$/.test(fileName)) {
            lastSeenFile = fileName;
            if (onFileMoved) onFileMoved({ fileName, sizeBytes });
            return;
          }
        }

        if (onRawLine) onRawLine(line);
      };

      child.stdout.on('data', (chunk) => {
        stdoutBuf += decodeRobocopyChunk(chunk);
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() || '';
        for (const l of lines) processLine(l);
      });

      child.stderr.on('data', (chunk) => {
        stderrBuf += decodeRobocopyChunk(chunk);
        const lines = stderrBuf.split(/\r?\n/);
        stderrBuf = lines.pop() || '';
        for (const l of lines) {
          if (l.trim() && onLockedFile) onLockedFile(l.trim());
        }
      });

      child.on('error', (err) => {
        reject(new AppError('E_ROBOCOPY_SPAWN', `Falha ao iniciar robocopy para '${folderLabel}': ${err.message}`));
      });

      child.on('close', (code) => {
        if (stdoutBuf.trim()) processLine(stdoutBuf);
        if (stderrBuf.trim() && onLockedFile) onLockedFile(stderrBuf.trim());
        const exitCode = typeof code === 'number' ? code : 16;
        resolve({
          exitCode,
          // Codigos 0..7 do robocopy indicam sucesso (ou sucesso com arquivos extras/mismatch menores)
          // 8..15 indicam arquivos bloqueados/em uso ignorados (mantidos na origem com seguranca)
          // >= 16 indica falha critica
          success: exitCode < 8,
          partialLocked: exitCode >= 8 && exitCode < 16,
          fatal: exitCode >= 16,
          lockedFiles
        });
      });
    });
  }

  /**
   * Executa o pipeline completo de migração ou restauração de uma lista de planos de pasta.
   */
  async _executeFolderOperations({ operationTitle, plans, restartExplorer = true, closeBrowsers = true, isRestore = false }, onProgress = null) {
    if (this.activeOperation) {
      throw new AppError('E_BUSY', `Já existe uma operação de migração em andamento (${this.activeOperation}). Aguarde a conclusão.`);
    }

    this.activeOperation = operationTitle;
    const startedMs = Date.now();

    const emit = (patch) => {
      if (typeof onProgress === 'function') {
        onProgress(patch);
      }
    };

    const emitLog = (level, text) => {
      emit({ log: { level, text } });
    };

    try {
      const totalBytesAll = plans.reduce((acc, p) => acc + (p.size_bytes || 0), 0);
      const totalFilesAll = plans.reduce((acc, p) => acc + (p.file_count || 0), 0);
      let movedBytesAll = 0;
      let movedFilesAll = 0;

      emit({
        progress: 2,
        message: `Preparando ${isRestore ? 'restauração' : 'migração'} de ${plans.length} pasta(s)...`,
        transferred_text: `0 B / ${formatBytes(totalBytesAll)}`,
        speed_text: 'Calculando...'
      });
      emitLog('info', `Iniciando ${operationTitle} (${plans.length} pasta(s), ${totalFilesAll} arquivo(s), ${formatBytes(totalBytesAll)}).`);

      const results = [];
      const allLockedFiles = [];
      let anyPointerUpdated = false;

      for (let i = 0; i < plans.length; i++) {
        const plan = plans[i];
        const stepTag = `[${i + 1}/${plans.length}] ${plan.label}`;

        emit({
          current_folder: plan.label,
          current_file: '',
          message: `${stepTag}: Criando estrutura de destino...`
        });

        if (pathsEqual(plan.source_path, plan.target_path)) {
          emitLog('info', `${stepTag}: Já está em '${plan.target_path}'. Nenhuma movimentação necessária.`);
          results.push({
            key: plan.key,
            label: plan.label,
            guid: plan.guid,
            source_path: plan.source_path,
            target_path: plan.target_path,
            status: 'skipped',
            message: 'Pasta já estava no diretório de destino.',
            locked_files: [],
            pointer_updated: false
          });
          continue;
        }

        // 1. Criar diretorio destino (mkdir -p) e preservar desktop.ini
        try {
          fs.mkdirSync(plan.target_path, { recursive: true });
          emitLog('info', `${stepTag}: Diretório destino criado/verificado em '${plan.target_path}'.`);
          if (fs.existsSync(plan.source_path)) {
            this._preserveDesktopIni(plan.source_path, plan.target_path, emitLog);
          }
        } catch (err) {
          emitLog('error', `${stepTag}: Falha ao criar destino '${plan.target_path}': ${err.message}`);
          results.push({
            key: plan.key,
            label: plan.label,
            guid: plan.guid,
            source_path: plan.source_path,
            target_path: plan.target_path,
            status: 'error',
            message: `Falha ao criar diretório destino: ${err.message}`,
            locked_files: [],
            pointer_updated: false
          });
          continue;
        }

        // 2. Movimentacao segura via Robocopy (/E /MOVE /COPY:DAT /R:2 /W:2 /NP /XJ)
        let robocopyRes = { exitCode: 0, success: true, partialLocked: false, fatal: false, lockedFiles: [] };
        if (fs.existsSync(plan.source_path)) {
          emit({ message: `${stepTag}: Movendo arquivos via Robocopy (/E /MOVE /COPY:DAT /R:2 /W:2 /NP)...` });
          emitLog('info', `${stepTag}: Executando robocopy "${plan.source_path}" ➔ "${plan.target_path}"`);

          let lastUiEmitMs = 0;
          robocopyRes = await this._runRobocopyMove({
            sourcePath: plan.source_path,
            targetPath: plan.target_path,
            folderLabel: plan.label,
            onFileMoved: ({ fileName, sizeBytes }) => {
              movedFilesAll++;
              movedBytesAll += sizeBytes;
              const now = Date.now();
              if (now - lastUiEmitMs >= 180) {
                lastUiEmitMs = now;
                const elapsedSec = Math.max(0.25, (now - startedMs) / 1000);
                const mbPerSec = movedBytesAll / (1024 * 1024) / elapsedSec;
                const ratio = totalBytesAll > 0
                  ? Math.min(1, movedBytesAll / totalBytesAll)
                  : ((i + 0.5) / plans.length);
                const pct = Math.max(3, Math.min(90, Math.round(ratio * 87) + 3));

                emit({
                  progress: pct,
                  current_folder: plan.label,
                  current_file: fileName,
                  speed_text: `${mbPerSec.toFixed(1)} MB/s`,
                  transferred_text: `${formatBytes(movedBytesAll)} / ${formatBytes(totalBytesAll)} (${movedFilesAll}/${totalFilesAll} arq.)`,
                  message: `${stepTag}: Movendo ${path.basename(fileName)}...`
                });
              }
            },
            onLockedFile: (lockedEntry) => {
              emitLog('warning', `${stepTag} [Arquivo em uso/bloqueado]: ${lockedEntry}`);
            }
          });

          if (robocopyRes.lockedFiles.length > 0) {
            allLockedFiles.push(...robocopyRes.lockedFiles.map(item => `[${plan.label}] ${item}`));
          }

          if (robocopyRes.fatal) {
            emitLog('error', `${stepTag}: Erro crítico no Robocopy (exit code ${robocopyRes.exitCode}). Ponteiro do Windows NÃO foi alterado por segurança.`);
            results.push({
              key: plan.key,
              label: plan.label,
              guid: plan.guid,
              source_path: plan.source_path,
              target_path: plan.target_path,
              status: 'error',
              robocopy_exit_code: robocopyRes.exitCode,
              message: `Erro crítico no Robocopy (código ${robocopyRes.exitCode}). O ponteiro original foi mantido intacto.`,
              locked_files: robocopyRes.lockedFiles,
              pointer_updated: false
            });
            continue;
          }

          emitLog(
            robocopyRes.partialLocked ? 'warning' : 'success',
            robocopyRes.partialLocked
              ? `${stepTag}: Transferência concluída com ${robocopyRes.lockedFiles.length} arquivo(s) bloqueado(s)/em uso (código ${robocopyRes.exitCode}). Os arquivos bloqueados foram preservados na origem.`
              : `${stepTag}: Arquivos movidos com integridade via Robocopy (código ${robocopyRes.exitCode}).`
          );
        } else {
          emitLog('warning', `${stepTag}: Pasta de origem '${plan.source_path}' não existia no disco; atualizando ponteiro diretamente para '${plan.target_path}'.`);
        }

        // 3. Atualizacao Oficial Win32: SHSetKnownFolderPath + Registry User Shell Folders + SHChangeNotify
        emit({
          progress: Math.min(94, Math.round(((i + 1) / plans.length) * 88) + 4),
          current_folder: plan.label,
          current_file: '',
          message: `${stepTag}: Atualizando ponteiro oficial do Windows (SHSetKnownFolderPath)...`
        });

        try {
          const apiRes = await this._runPsAction('SetKnownFolder', {
            FolderKey: plan.key,
            TargetPath: plan.target_path,
            OldPath: plan.source_path,
            UseEnvVarDefault: isRestore ? '1' : '0'
          }, { timeoutMs: 30000 });

          anyPointerUpdated = true;
          emitLog(
            'success',
            `${stepTag}: SHSetKnownFolderPath (${plan.guid}) = ${apiRes.hresult_hex} | Registro User Shell Folders: ${apiRes.registry_confirmed ? 'CONFIRMADO' : 'N/A'} | Verificado: '${apiRes.verified_path}'.`
          );

          // Se a pasta migrada/restaurada for Downloads, redireciona também os navegadores (Chrome, Edge, Brave, Opera, Firefox)
          if (plan.key === 'downloads') {
            try {
              if (!isRestore) {
                const bdRes = await browserDownloadsService.apply({
                  targetPath: plan.target_path,
                  createDirectory: true,
                  applyChromiumPolicies: true,
                  updateFirefox: true,
                  closeBrowsers
                });
                const appliedCount = (bdRes.appliedPolicies || []).filter((p) => p.applied).length;
                const closedText = (bdRes.closedProcesses || []).length > 0
                  ? ` | Navegadores encerrados: ${bdRes.closedProcesses.map((c) => c.processName).join(', ')}`
                  : '';
                emitLog(
                  bdRes.success ? 'success' : 'warning',
                  `${stepTag}: Navegadores redirecionados para '${plan.target_path}' (${appliedCount} política(s) Chromium, ${bdRes.chromiumProfilesUpdated || 0} perfil(is) Chromium, ${bdRes.firefoxProfiles || 0} perfil(is) Firefox${closedText}).`
                );
              } else {
                const bdRes = await browserDownloadsService.restore({ closeBrowsers });
                emitLog(
                  bdRes.success ? 'success' : 'warning',
                  `${stepTag}: Políticas de downloads dos navegadores removidas e perfis Firefox restaurados ao padrão.`
                );
              }
            } catch (bdErr) {
              emitLog('warning', `${stepTag}: Pasta Downloads migrada, porém falha ao atualizar navegadores: ${bdErr.message}`);
            }
          }

          // Remove diretorio origem vazio residual apenas se nao houver arquivos bloqueados
          if (robocopyRes.lockedFiles.length === 0 && fs.existsSync(plan.source_path)) {
            try {
              const remaining = fs.readdirSync(plan.source_path);
              if (remaining.length === 0) {
                fs.rmdirSync(plan.source_path);
              }
            } catch {}
          }

          results.push({
            key: plan.key,
            label: plan.label,
            guid: plan.guid,
            source_path: plan.source_path,
            target_path: plan.target_path,
            verified_path: apiRes.verified_path,
            hresult_hex: apiRes.hresult_hex,
            registry_confirmed: Boolean(apiRes.registry_confirmed),
            robocopy_exit_code: robocopyRes.exitCode,
            status: robocopyRes.partialLocked ? 'completed_with_warnings' : 'success',
            message: robocopyRes.partialLocked
              ? `Ponteiro atualizado, porém ${robocopyRes.lockedFiles.length} arquivo(s) em uso permaneceram em '${plan.source_path}'.`
              : 'Pasta migrada e ponteiro oficial do Windows atualizado com sucesso.',
            locked_files: robocopyRes.lockedFiles,
            pointer_updated: true
          });
        } catch (err) {
          emitLog('error', `${stepTag}: Falha ao atualizar ponteiro SHSetKnownFolderPath: ${err.message}`);
          results.push({
            key: plan.key,
            label: plan.label,
            guid: plan.guid,
            source_path: plan.source_path,
            target_path: plan.target_path,
            status: 'error',
            robocopy_exit_code: robocopyRes.exitCode,
            message: `Arquivos movidos, porém falha ao atualizar ponteiro Win32: ${err.message}`,
            locked_files: robocopyRes.lockedFiles,
            pointer_updated: false
          });
        }
      }

      // 4. Broadcast SHChangeNotify global e reinicio suave do explorer.exe
      let explorerRestarted = false;
      if (anyPointerUpdated) {
        emit({
          progress: 96,
          current_folder: 'Windows Shell',
          current_file: '',
          message: restartExplorer
            ? 'Notificando Shell (SHChangeNotify) e reiniciando Windows Explorer suavemente...'
            : 'Disparando broadcast SHChangeNotify para o Windows Shell...'
        });
        try {
          const notifyRes = await this._runPsAction('NotifyShell', {
            RestartExplorer: restartExplorer ? '1' : '0'
          }, { timeoutMs: 20000 });
          explorerRestarted = Boolean(notifyRes.explorer_restarted);
          emitLog(
            'success',
            explorerRestarted
              ? 'Broadcast SHChangeNotify enviado e explorer.exe reiniciado suavemente. Novos caminhos já ativos.'
              : 'Broadcast SHChangeNotify (SHCNE_UPDATEDIR / SHCNE_ASSOCCHANGED) concluído.'
          );
        } catch (err) {
          emitLog('warning', `Aviso ao notificar Shell: ${err.message}`);
        }
      }

      const elapsedSec = Math.max(1, Math.round((Date.now() - startedMs) / 1000));
      const succeededCount = results.filter(r => r.status === 'success' || r.status === 'completed_with_warnings').length;
      const failedCount = results.filter(r => r.status === 'error').length;

      emit({
        progress: 100,
        current_folder: '',
        current_file: '',
        transferred_text: `${formatBytes(movedBytesAll)} / ${formatBytes(totalBytesAll)}`,
        message: failedCount > 0
          ? `Concluído com ${succeededCount} sucesso(s) e ${failedCount} erro(s).`
          : `Concluído com sucesso: ${succeededCount} pasta(s) atualizada(s) em ${elapsedSec}s.`
      });

      return {
        ok: failedCount === 0,
        is_restore: isRestore,
        succeeded_count: succeededCount,
        failed_count: failedCount,
        total_moved_bytes: movedBytesAll,
        total_moved_formatted: formatBytes(movedBytesAll),
        total_moved_files: movedFilesAll,
        locked_files: allLockedFiles,
        explorer_restarted: explorerRestarted,
        duration_seconds: elapsedSec,
        executed_at_local: formatLocalDateTime(),
        results
      };
    } finally {
      this.activeOperation = null;
    }
  }

  /**
   * Inicia migração completa das pastas selecionadas para o diretório destino.
   */
  async migrateFolders(payload = {}, onProgress = null) {
    const state = await this.inspectState();
    const validation = await this.validateMigration(payload, state);

    if (!validation.valid) {
      throw validationError(validation.errors[0] || 'Falha nas verificações de segurança pré-migração.', validation.errors);
    }

    const plans = validation.mappings
      .filter(m => !m.already_at_target)
      .map(m => ({
        key: m.key,
        label: m.label,
        guid: m.guid,
        source_path: m.source_path,
        target_path: m.target_path,
        size_bytes: m.size_bytes,
        file_count: m.file_count
      }));

    if (plans.length === 0) {
      throw validationError('Nenhuma pasta elegível para migração.');
    }

    return await this._executeFolderOperations({
      operationTitle: 'Migração de Pastas de Usuário (Known Folders)',
      plans,
      restartExplorer: payload.restart_explorer !== false,
      closeBrowsers: payload.close_browsers !== false,
      isRestore: false
    }, onProgress);
  }

  /**
   * Restaura uma ou mais pastas de volta para o local padrão oficial %USERPROFILE%\<Pasta>.
   */
  async restoreDefaultFolders(payload = {}, onProgress = null) {
    const state = await this.inspectState();
    const rawFolders = Array.isArray(payload.folders) ? payload.folders : [];
    const requestedKeys = [...new Set(rawFolders.map(k => String(k).trim().toLowerCase()).filter(k => ALLOWED_FOLDER_KEYS.has(k)))];

    if (requestedKeys.length === 0) {
      throw validationError('Selecione ao menos uma pasta para restaurar ao padrão.');
    }

    const selectedFolders = requestedKeys
      .map(key => state.folders.find(f => f.key === key))
      .filter(Boolean);

    const nonDefault = selectedFolders.filter(f => !f.is_default);
    if (nonDefault.length === 0) {
      throw validationError('As pastas selecionadas já estão configuradas no caminho padrão (%USERPROFILE%).');
    }

    const ackOneDrive = Boolean(payload.acknowledge_onedrive);
    const odSynced = nonDefault.filter(f => f.onedrive_synced);
    if (odSynced.length > 0 && !ackOneDrive) {
      throw validationError(
        `OneDrive ativo em ${odSynced.map(f => f.label).join(', ')}. Desvincule o backup no OneDrive antes de restaurar ao padrão.`
      );
    }

    // Valida espaco livre na unidade do perfil (ex.: C:)
    const profileDriveLetter = getDriveLetter(state.user_profile) || state.system_drive;
    const profileDrive = state.drives.find(d => d.letter === profileDriveLetter);
    const neededBytes = nonDefault
      .filter(f => f.drive_letter !== profileDriveLetter)
      .reduce((acc, f) => acc + f.size_bytes, 0);

    if (profileDrive && profileDrive.free_bytes < neededBytes) {
      throw validationError(
        `Espaço insuficiente em ${profileDrive.letter} (${profileDrive.free_formatted} disponíveis para restaurar ${formatBytes(neededBytes)}).`
      );
    }

    const writeCheck = testWritePermission(state.user_profile);
    if (!writeCheck.writable) {
      throw validationError(writeCheck.error || `Sem permissão de escrita em '${state.user_profile}'.`);
    }

    const plans = nonDefault.map(f => ({
      key: f.key,
      label: f.label,
      guid: f.guid,
      source_path: f.current_path,
      target_path: f.default_path,
      size_bytes: f.size_bytes,
      file_count: f.file_count
    }));

    return await this._executeFolderOperations({
      operationTitle: 'Restauração Padrão de Pastas de Usuário (%USERPROFILE%)',
      plans,
      restartExplorer: payload.restart_explorer !== false,
      isRestore: true
    }, onProgress);
  }
}

const knownFoldersService = new KnownFoldersService();

module.exports = { KnownFoldersService, knownFoldersService };
