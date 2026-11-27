'use strict';

const { spawn, exec } = require('node:child_process');
const crypto = require('node:crypto');
const os = require('node:os');
const { adminElevationService } = require('./admin-elevation.service');

const MAX_BUFFER_CHUNKS = 500;

class TerminalService {
  constructor() {
    this.sessions = new Map();
  }

  createSession({ shell = 'powershell', cwd } = {}) {
    const normalizedShell = String(shell).toLowerCase() === 'cmd' ? 'cmd' : 'powershell';
    const workingDir = cwd || process.env.USERPROFILE || os.homedir() || process.cwd();
    const sessionId = crypto.randomUUID();
    const elevated = adminElevationService.isProcessElevated();

    const isWin = process.platform === 'win32';
    let exe;
    let args;

    if (isWin) {
      if (normalizedShell === 'cmd') {
        exe = 'cmd.exe';
        args = ['/Q', '/K', 'chcp 65001 >nul'];
      } else {
        exe = 'powershell.exe';
        args = [
          '-NoLogo',
          '-NoExit',
          '-Command',
          '[Console]::InputEncoding = [System.Text.Encoding]::UTF8; [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8'
        ];
      }
    } else {
      exe = process.env.SHELL || '/bin/bash';
      args = [];
    }

    const child = spawn(exe, args, {
      cwd: workingDir,
      env: { ...process.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });

    const session = {
      sessionId,
      shell: normalizedShell,
      cwd: workingDir,
      elevated,
      child,
      closed: false,
      buffer: [],
      subscribers: new Set(),
      createdAt: new Date().toISOString()
    };

    const pushEvent = (event) => {
      session.buffer.push(event);
      if (session.buffer.length > MAX_BUFFER_CHUNKS) {
        session.buffer.shift();
      }
      const payload = `data: ${JSON.stringify(event)}\n\n`;
      for (const res of session.subscribers) {
        try {
          if (!res.writableEnded) {
            res.write(payload);
          }
        } catch {
          session.subscribers.delete(res);
        }
      }
    };

    const banner = normalizedShell === 'powershell'
      ? `Windows PowerShell (${elevated ? 'Administrador' : 'Usuário Padrão'}) — Sessão integrada DC-TI\r\nDiretório: ${workingDir}\r\n`
      : `Prompt de Comando CMD (${elevated ? 'Administrador' : 'Usuário Padrão'}) — Sessão integrada DC-TI\r\nDiretório: ${workingDir}\r\n`;

    pushEvent({ type: 'output', stream: 'system', data: banner });

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    child.stdout.on('data', (chunk) => {
      let clean = String(chunk).replace(/\0/g, '');
      if (session.pendingEcho) {
        const escaped = session.pendingEcho.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const stripped = clean.replace(new RegExp(`^\\s*${escaped}\\r?\\n?`), '');
        if (stripped !== clean) {
          session.pendingEcho = null;
          clean = stripped;
        }
      }
      if (clean) {
        pushEvent({ type: 'output', stream: 'stdout', data: clean });
      }
    });

    child.stderr.on('data', (chunk) => {
      const clean = String(chunk).replace(/\0/g, '');
      if (clean) {
        pushEvent({ type: 'output', stream: 'stderr', data: clean });
      }
    });

    child.on('error', (err) => {
      pushEvent({ type: 'output', stream: 'stderr', data: `\r\n[Erro no processo]: ${err.message}\r\n` });
    });

    child.on('exit', (code) => {
      session.closed = true;
      pushEvent({ type: 'exit', code: code ?? 0, data: `\r\n[Sessão encerrada com código ${code ?? 0}]\r\n` });
      for (const res of session.subscribers) {
        try {
          if (!res.writableEnded) res.end();
        } catch {
          // Ignora
        }
      }
      session.subscribers.clear();
    });

    this.sessions.set(sessionId, session);

    return {
      sessionId,
      shell: normalizedShell,
      cwd: workingDir,
      elevated,
      createdAt: session.createdAt
    };
  }

  getSession(sessionId) {
    return this.sessions.get(sessionId) || null;
  }

  subscribe(sessionId, res) {
    const session = this.sessions.get(sessionId);
    if (!session) return false;

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive'
    });

    // Envia histórico recente do buffer desta sessão
    for (const evt of session.buffer) {
      res.write(`data: ${JSON.stringify(evt)}\n\n`);
    }

    if (session.closed) {
      res.end();
      return true;
    }

    session.subscribers.add(res);
    const heartbeat = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': ping\n\n');
      }
    }, 20000);

    res.on('close', () => {
      clearInterval(heartbeat);
      session.subscribers.delete(res);
    });

    return true;
  }

  sendInput(sessionId, input) {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return { ok: false, error: 'Sessão de terminal não encontrada.' };
    }
    if (session.closed || !session.child.stdin.writable) {
      return { ok: false, error: 'Sessão de terminal já foi encerrada.' };
    }

    const text = String(input ?? '');
    session.pendingEcho = text.trim() || null;
    const echoLine = `${session.shell === 'powershell' ? 'PS>' : '>'} ${text}\r\n`;
    const echoEvent = { type: 'output', stream: 'input', data: echoLine };
    session.buffer.push(echoEvent);
    if (session.buffer.length > MAX_BUFFER_CHUNKS) {
      session.buffer.shift();
    }
    const payload = `data: ${JSON.stringify(echoEvent)}\n\n`;
    for (const res of session.subscribers) {
      try {
        if (!res.writableEnded) res.write(payload);
      } catch {
        session.subscribers.delete(res);
      }
    }

    session.child.stdin.write(`${text}\r\n`);
    return { ok: true };
  }

  closeSession(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) return false;

    session.closed = true;
    for (const res of session.subscribers) {
      try {
        if (!res.writableEnded) res.end();
      } catch {}
    }
    session.subscribers.clear();

    if (session.child && !session.child.killed && session.child.pid) {
      if (process.platform === 'win32') {
        exec(`taskkill /pid ${session.child.pid} /T /F`, () => {});
      } else {
        try { session.child.kill('SIGTERM'); } catch {}
      }
    }

    this.sessions.delete(sessionId);
    return true;
  }
}

const terminalService = new TerminalService();

module.exports = { TerminalService, terminalService };
