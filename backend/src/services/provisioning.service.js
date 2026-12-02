'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const PROFILES_PATH = path.join(__dirname, '..', 'config', 'perfis.json');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function runPs(script, timeout = 60000) {
  const tmp = path.join(os.tmpdir(), `dcti_prov_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.ps1`);
  try {
    fs.writeFileSync(tmp, '\uFEFF' + script, 'utf8');
    return await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmp],
      { timeout, windowsHide: true, maxBuffer: 20 * 1024 * 1024 }
    );
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
}

function psQuote(v) {
  return String(v ?? '').replace(/'/g, "''");
}

class ProvisioningService {
  loadProfiles() {
    const raw = fs.readFileSync(PROFILES_PATH, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  }

  async checkNetworkShare() {
    const cfg = this.loadProfiles();
    const share = cfg.network_share;
    try {
      await fs.promises.access(share);
      return { ok: true, share };
    } catch (e) {
      return { ok: false, share, error: e.code || e.message };
    }
  }

  _resolveVars(value, vars) {
    if (typeof value !== 'string') return value;
    return value.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? vars[k] : `{${k}}`));
  }

  async _pathExists(p) {
    try {
      await fs.promises.access(p);
      return true;
    } catch {
      return false;
    }
  }

  async _withRetry(fn, attempts = 3, delayMs = 2500) {
    let lastErr;
    for (let i = 1; i <= attempts; i++) {
      try {
        return await fn(i);
      } catch (e) {
        lastErr = e;
        const busy = ['EBUSY', 'EPERM', 'EACCES'].includes(e.code);
        if (!busy || i === attempts) break;
        await sleep(delayMs);
      }
    }
    throw lastErr;
  }

  _spawnAndWait(file, args = [], timeoutMin = 60, cwd, onOutput = null) {
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(file, args, {
          cwd: cwd || path.dirname(file),
          windowsHide: false,
          shell: false,
          stdio: onOutput ? ['ignore', 'pipe', 'pipe'] : 'ignore'
        });
      } catch (e) {
        reject(e);
        return;
      }
      if (onOutput) {
        child.stdout?.on('data', (chunk) => onOutput(chunk.toString('utf8')));
        child.stderr?.on('data', (chunk) => onOutput(chunk.toString('utf8')));
      }
      const timer = setTimeout(() => {
        try { child.kill(); } catch {}
        reject(new Error(`Tempo limite excedido (${timeoutMin} min).`));
      }, timeoutMin * 60 * 1000);
      child.on('error', (e) => { clearTimeout(timer); reject(e); });
      child.on('exit', (code) => { clearTimeout(timer); resolve(code ?? 0); });
    });
  }

  async _waitProcessesGone(names, timeoutMin, log) {
    if (!Array.isArray(names) || names.length === 0) return;
    const deadline = Date.now() + timeoutMin * 60 * 1000;
    const list = names.map((n) => `'${psQuote(n)}'`).join(',');
    await sleep(4000);
    log('info', `Aguardando encerramento dos processos: ${names.join(', ')}...`);
    while (Date.now() < deadline) {
      try {
        const { stdout } = await runPs(`@(Get-Process -Name @(${list}) -ErrorAction SilentlyContinue).Count`, 15000);
        if (Number((stdout || '0').trim()) === 0) return;
      } catch {}
      await sleep(5000);
    }
    throw new Error('Tempo limite aguardando o instalador encerrar.');
  }

  async _resolveExecutable(step, vars) {
    if (step.caminho) return this._resolveVars(step.caminho, vars);
    const dir = this._resolveVars(step.pasta, vars);
    if (!dir) throw new Error('Passo sem "caminho" ou "pasta".');
    if (step.executavel) return path.join(dir, step.executavel);
    const entries = await fs.promises.readdir(dir);
    const ext = (step.padrao_executavel || '*.exe').replace('*', '').toLowerCase();
    const found = entries.filter((f) => f.toLowerCase().endsWith(ext));
    if (found.length === 0) throw new Error(`Nenhum executável "${step.padrao_executavel}" encontrado em ${dir}.`);
    if (found.length > 1) {
      throw new Error(`Mais de um executável encontrado em ${dir} (${found.join(', ')}). Defina "executavel" no perfis.json.`);
    }
    return path.join(dir, found[0]);
  }

  _calcDirSizeFast(dirPath, deadlineMs) {
    let total = 0;
    const stack = [dirPath];
    while (stack.length > 0) {
      if (Date.now() > deadlineMs) break;
      const cur = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(cur, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        const full = path.join(cur, e.name);
        if (e.isDirectory()) {
          stack.push(full);
        } else if (e.isFile()) {
          try {
            total += fs.statSync(full).size;
          } catch {}
        }
      }
    }
    return total;
  }

  _startAdobeProgressMonitor(startedAtMs, log, appName = 'Adobe', logKey = 'adobe_progress') {
    const installLogPath = path.join(
      process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
      'Common Files', 'Adobe', 'Installers', 'Install.log'
    );
    let initialOffset = 0;
    try {
      if (fs.existsSync(installLogPath)) {
        initialOffset = fs.statSync(installLogPath).size;
      }
    } catch {}

    let lastPct = -1;

    const updatePct = (pct) => {
      if (typeof pct !== 'number' || pct < 0 || pct > 100) return;
      if (pct !== lastPct) {
        lastPct = pct;
        const elapsedSec = Math.round((Date.now() - startedAtMs) / 1000);
        log('info', `${appName}: ${pct}% concluído (${elapsedSec}s)`, pct, logKey);
      }
    };

    const onStdoutChunk = (text) => {
      const matches = [...String(text).matchAll(/Progress:\s*(\d{1,3})\s*%/gi)];
      if (matches.length > 0) {
        updatePct(Number(matches[matches.length - 1][1]));
      }
    };

    const timer = setInterval(() => {
      try {
        const elapsedSec = Math.round((Date.now() - startedAtMs) / 1000);
        let pct = null;

        if (fs.existsSync(installLogPath)) {
          const st = fs.statSync(installLogPath);
          const startPos = st.size >= initialOffset ? initialOffset : 0;
          const bytesToRead = st.size - startPos;
          if (bytesToRead > 0) {
            const fd = fs.openSync(installLogPath, 'r');
            try {
              const buf = Buffer.alloc(bytesToRead);
              fs.readSync(fd, buf, 0, bytesToRead, startPos);
              const chunk = buf.toString('utf8');

              const totalPkgs = (chunk.match(/selected for install/gi) || []).length ||
                (chunk.match(/Starting 'DOWNLOAD' task for Package/g) || []).length;
              const extractedPkgs = (chunk.match(/Completed 'EXTRACT' task for Package/g) || []).length;
              const installedPkgs = (chunk.match(/Completed 'INSTALL' task for Package/g) || []).length;

              let activeExtractFraction = 0;
              const extractMatches = [...chunk.matchAll(/ExtractSize:\s*(\d+),\s*ExtractPath:'([^']+)'/gi)];
              if (extractMatches.length > 0) {
                const lastEx = extractMatches[extractMatches.length - 1];
                const expectedBytes = Number(lastEx[1]);
                const extractDir = lastEx[2];
                if (expectedBytes > 0 && extractDir && fs.existsSync(extractDir)) {
                  const currentBytes = this._calcDirSizeFast(extractDir, Date.now() + 250);
                  activeExtractFraction = Math.min(0.99, Math.max(0, currentBytes / expectedBytes));
                }
              }

              if (totalPkgs > 0) {
                const doneUnits = extractedPkgs + installedPkgs + (extractedPkgs < totalPkgs ? activeExtractFraction : 0);
                const ratio = doneUnits / (totalPkgs * 2);
                pct = Math.min(98, Math.max(2, Math.round(ratio * 95) + 2));
              }
            } finally {
              fs.closeSync(fd);
            }
          }
        }

        if (pct !== null && pct > lastPct) {
          updatePct(pct);
        } else if (lastPct < 0 && elapsedSec >= 2) {
          lastPct = 0;
          log('info', `${appName}: 0% concluído (preparando...)`, 0, logKey);
        }
      } catch {}
    }, 2000);

    return {
      onOutput: onStdoutChunk,
      stop: () => clearInterval(timer)
    };
  }

  async _runStep(step, vars, log, appName = 'Adobe') {
    switch (step.tipo) {
      case 'winget': {
        const ids = Array.isArray(step.ids) ? step.ids : [];
        let lastErr = null;
        for (const id of ids) {
          log('info', `winget install --id ${id}`);
          try {
            await execFileAsync('winget', [
              'install', '--id', id, '-e', '--silent',
              '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'
            ], { timeout: 30 * 60 * 1000, windowsHide: true, maxBuffer: 20 * 1024 * 1024 });
            return `Instalado via winget (${id}).`;
          } catch (e) {
            const out = `${e.stdout || ''}${e.stderr || ''}`;
            if (/already installed|já está instalado|No available upgrade|Nenhuma atualiza/i.test(out)) {
              return `Já instalado (${id}).`;
            }
            lastErr = e;
            log('warning', `ID "${id}" falhou, tentando próximo/fallback...`);
          }
        }
        if (step.busca_nome) {
          log('info', `Buscando ID no winget por nome: "${step.busca_nome}"...`);
          try {
            const { stdout } = await execFileAsync('winget', [
              'search', step.busca_nome, '--accept-source-agreements', '--disable-interactivity'
            ], { timeout: 120000, windowsHide: true });
            const line = (stdout || '').split(/\r?\n/).find((l) => l.toLowerCase().includes(step.busca_nome.toLowerCase()) && !/^(Name|Nome)\s/i.test(l));
            const idMatch = line && line.match(/\s([A-Za-z0-9][\w.-]+\.[\w.-]+)\s/);
            if (idMatch) {
              const id = idMatch[1];
              log('info', `ID encontrado: ${id}. Instalando...`);
              await execFileAsync('winget', [
                'install', '--id', id, '-e', '--silent',
                '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'
              ], { timeout: 30 * 60 * 1000, windowsHide: true, maxBuffer: 20 * 1024 * 1024 });
              return `Instalado via winget (${id}).`;
            }
          } catch (e) {
            lastErr = e;
          }
        }
        throw new Error(`Falha no winget: ${lastErr?.message || 'pacote não encontrado'}`);
      }

      case 'mount_iso': {
        const img = this._resolveVars(step.caminho, vars);
        if (!(await this._pathExists(img))) throw new Error(`Imagem não encontrada/sem acesso: ${img}`);
        log('info', `Montando imagem: ${img}`);
        const { stdout } = await runPs(`
          $ErrorActionPreference = 'Stop'
          $img = '${psQuote(img)}'
          $existing = Get-DiskImage -ImagePath $img -ErrorAction SilentlyContinue
          if (-not $existing -or -not $existing.Attached) { Mount-DiskImage -ImagePath $img -PassThru | Out-Null }
          Start-Sleep -Seconds 2
          $vol = Get-DiskImage -ImagePath $img | Get-Volume
          ($vol | Where-Object DriveLetter | Select-Object -First 1).DriveLetter
        `, 120000);
        const letter = (stdout || '').trim().replace(/[^A-Za-z]/g, '').slice(-1);
        if (!letter) throw new Error('Não foi possível obter a letra da unidade montada.');
        if (step.salvar_como) vars[step.salvar_como] = `${letter.toUpperCase()}:`;
        return `Imagem montada em ${letter.toUpperCase()}:`;
      }

      case 'unmount_iso': {
        const img = this._resolveVars(step.caminho, vars);
        await runPs(`Dismount-DiskImage -ImagePath '${psQuote(img)}' -ErrorAction SilentlyContinue | Out-Null`, 60000);
        return 'Imagem desmontada.';
      }

      case 'run_process': {
        const exe = await this._resolveExecutable(step, vars);
        if (!(await this._pathExists(exe))) throw new Error(`Executável não encontrado/sem acesso: ${exe}`);
        const args = Array.isArray(step.argumentos) ? step.argumentos.map((a) => this._resolveVars(a, vars)) : [];
        const timeoutMin = Number(step.timeout_min) || 60;
        log('info', `Executando: ${exe} ${args.join(' ')}`.trim());
        const monitor = step.monitorar_progresso === 'adobe'
          ? this._startAdobeProgressMonitor(Date.now(), log, appName, `adobe:${appName}`)
          : null;
        let code;
        try {
          code = await this._spawnAndWait(exe, args, timeoutMin, undefined, monitor ? monitor.onOutput : null);
          await this._waitProcessesGone(step.aguardar_processos, timeoutMin, log);
        } finally {
          if (monitor) monitor.stop();
        }
        const okCodes = Array.isArray(step.codigos_sucesso) ? step.codigos_sucesso : [0, 3010, 1641];
        if (!okCodes.includes(code)) throw new Error(`Instalador retornou código ${code}.`);
        return code === 3010 || code === 1641 ? 'Concluído (requer reinicialização).' : 'Concluído.';
      }

      case 'run_powershell': {
        const script = this._resolveVars(step.script || '', vars);
        await runPs(script, (Number(step.timeout_min) || 10) * 60 * 1000);
        return 'Script PowerShell executado.';
      }

      case 'copy_file': {
        const origem = this._resolveVars(step.origem, vars);
        const destinos = (Array.isArray(step.destinos) ? step.destinos : [step.destino])
          .filter(Boolean)
          .map((d) => this._resolveVars(d, vars));
        if (!(await this._pathExists(origem))) throw new Error(`Arquivo de origem não encontrado: ${origem}`);
        const copied = [];
        for (const dest of destinos) {
          const destDir = path.dirname(dest);
          if (!(await this._pathExists(destDir))) {
            if (step.criar_pasta) await fs.promises.mkdir(destDir, { recursive: true });
            else { log('warning', `Pasta de destino inexistente, ignorado: ${destDir}`); continue; }
          }
          await this._withRetry(() => fs.promises.copyFile(origem, dest));
          copied.push(dest);
          log('success', `Copiado: ${dest}`);
        }
        if (copied.length === 0) throw new Error('Nenhum destino válido para cópia.');
        return `${copied.length} arquivo(s) copiado(s).`;
      }

      case 'run_reg': {
        const regFile = this._resolveVars(step.caminho, vars);
        if (!(await this._pathExists(regFile))) throw new Error(`Arquivo .reg não encontrado: ${regFile}`);
        await execFileAsync('reg.exe', ['import', regFile], { timeout: 60000, windowsHide: true });
        return 'Registro importado.';
      }

      case 'add_hosts': {
        const hostsPath = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'drivers', 'etc', 'hosts');
        const ip = (step.ip || '127.0.0.1').trim();
        const dominios = Array.isArray(step.dominios) ? step.dominios.map((d) => String(d).trim()).filter(Boolean) : [];
        if (dominios.length === 0) return 'Nenhum domínio informado.';

        let content = '';
        try {
          content = await fs.promises.readFile(hostsPath, 'utf8');
        } catch (e) {
          if (e.code !== 'ENOENT') throw e;
        }

        const existingLines = content.split(/\r?\n/).map((l) => l.replace(/#.*/, '').trim().toLowerCase());
        const toAdd = [];
        for (const dom of dominios) {
          const domLower = dom.toLowerCase();
          const alreadyExists = existingLines.some((l) => l.split(/\s+/).includes(domLower));
          if (!alreadyExists) {
            toAdd.push(`${ip} ${dom}`);
          }
        }

        if (toAdd.length === 0) {
          return 'Domínios já presentes no arquivo hosts.';
        }

        const prefix = content.length > 0 && !/\r?\n$/.test(content) ? '\r\n' : '';
        await this._withRetry(() => fs.promises.writeFile(hostsPath, `${content}${prefix}${toAdd.join('\r\n')}\r\n`, 'utf8'));
        return `${toAdd.length} domínio(s) adicionado(s) ao hosts.`;
      }

      default:
        throw new Error(`Tipo de passo não suportado: ${step.tipo}`);
    }
  }

  _buildPlan({ padrao_ids = [], departamento = 'nenhum', departamento_ids = null }) {
    const cfg = this.loadProfiles();
    const plan = [];
    for (const item of cfg.padrao.itens) {
      if (padrao_ids.includes(item.id)) plan.push({ ...item, perfil: cfg.padrao.nome });
    }
    if (departamento && departamento !== 'nenhum') {
      const dep = cfg.departamentos.find((d) => d.id === departamento);
      if (!dep) throw new Error(`Departamento inválido: ${departamento}`);
      for (const item of dep.itens) {
        const sel = Array.isArray(departamento_ids) ? departamento_ids.includes(item.id) : item.selecionado !== false;
        if (sel) plan.push({ ...item, perfil: dep.nome });
      }
    }
    return plan;
  }

  async runProvisioning(payload, onProgress = () => {}) {
    const plan = this._buildPlan(payload || {});
    if (plan.length === 0) throw new Error('Nenhum software selecionado para instalação.');

    const results = [];
    const total = plan.length;
    const emit = (progress, message, level, text, key = null) =>
      onProgress({ progress, message, log: text ? { ...(key ? { key } : {}), level: level || 'info', text } : undefined });

    const net = await this.checkNetworkShare();
    emit(2, 'Verificando acesso à rede...', net.ok ? 'success' : 'warning',
      net.ok ? `Compartilhamento acessível: ${net.share}` : `Sem acesso a ${net.share} (${net.error}). Itens de rede podem falhar.`);

    for (let i = 0; i < total; i++) {
      const item = plan[i];
      const base = Math.round((i / total) * 96) + 3;
      const span = 96 / total;
      emit(base, `[${i + 1}/${total}] Instalando ${item.nome}...`, 'info', `▶ ${item.perfil} → ${item.nome}`);

      const vars = { temp: os.tmpdir() };
      const stepNotes = [];
      let failed = null;
      const steps = item.passos || [];

      for (let s = 0; s < steps.length; s++) {
        const step = steps[s];
        if (failed && !step.sempre_executar) continue;
        const log = (level, text, stepPct = null, logKey = null) => {
          const pctProgress = typeof stepPct === 'number'
            ? Math.round(base + span * ((s + Math.min(100, Math.max(0, stepPct)) / 100) / steps.length))
            : Math.round(base + span * ((s + 0.5) / steps.length));
          emit(pctProgress, `[${i + 1}/${total}] ${item.nome}: ${text}`, level, `   ${text}`, logKey);
        };
        try {
          const note = await this._runStep(step, vars, log, item.nome);
          stepNotes.push(note);
          log('success', note);
        } catch (e) {
          const msg = e.code === 'ENOENT' ? `Arquivo/caminho não encontrado (${e.path || e.message}).` : e.message;
          if (!failed) failed = msg;
          log('error', `Falha no passo "${step.tipo}": ${msg}`);
        }
      }

      results.push({
        id: item.id,
        nome: item.nome,
        perfil: item.perfil,
        ok: !failed,
        mensagem: failed || stepNotes[stepNotes.length - 1] || 'Concluído.'
      });
      emit(Math.round(base + span), `${item.nome}: ${failed ? 'falhou' : 'concluído'}`, failed ? 'error' : 'success',
        failed ? `✖ ${item.nome}: ${failed}` : `✔ ${item.nome} instalado com sucesso.`);
    }

    const succeeded = results.filter((r) => r.ok).length;
    return {
      total,
      succeeded,
      failed: total - succeeded,
      results,
      message: `Provisionamento finalizado: ${succeeded}/${total} instalado(s) com sucesso.`
    };
  }
}

module.exports = { provisioningService: new ProvisioningService() };
