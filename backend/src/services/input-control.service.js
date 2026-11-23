'use strict';

const crypto = require('node:crypto');

const RISKY_HOTKEY_PATTERNS = [
  /alt\s*\+\s*f4/i,
  /win\s*\+\s*r/i,
  /win\s*\+\s*x/i,
  /ctrl\s*\+\s*shift\s*\+\s*esc/i,
  /ctrl\s*\+\s*alt\s*\+\s*del/i,
  /shift\s*\+\s*del/i,
  /^(?:del|delete)$/i
];

const RISKY_CLICK_WORDS = /\b(?:excluir|deletar|apagar|remover|formatar|desinstalar|reiniciar|desligar|confirmar|permitir|executar|salvar|enviar|sim|delete|remove|format|uninstall|restart|shutdown|allow|confirm|yes)\b/i;
const RISKY_TEXT_PATTERNS = /\b(?:del\s+\/|rmdir|rd\s+\/|format\s+|reg\s+delete|shutdown|restart-computer|stop-computer|remove-item|taskkill|c:\\windows|hklm|hkcu)\b/i;

class InputControlService {
  constructor() {
    this.enabled = false;
    this.pendingApprovals = new Map();
    this.activeAbortControllers = new Set();
  }

  isEnabled() {
    return this.enabled;
  }

  setEnabled(value) {
    this.enabled = Boolean(value);
    if (!this.enabled) {
      this.pendingApprovals.clear();
    }
    return this.enabled;
  }

  toggle() {
    return this.setEnabled(!this.enabled);
  }

  registerAbortController(controller) {
    this.activeAbortControllers.add(controller);
    return () => this.activeAbortControllers.delete(controller);
  }

  abortAllActive() {
    let count = 0;
    for (const ctrl of this.activeAbortControllers) {
      try {
        ctrl.abort();
        count++;
      } catch {
        // Ignora
      }
    }
    this.activeAbortControllers.clear();
    this.pendingApprovals.clear();
    return count;
  }

  evaluateGuiActionRisk(toolName, args = {}, activeWindowTitle = '') {
    if (toolName === 'press_hotkey') {
      const keys = Array.isArray(args.keys) ? args.keys.map(k => String(k).trim()).filter(Boolean) : [];
      const combo = keys.join('+');
      if (RISKY_HOTKEY_PATTERNS.some(rx => rx.test(combo))) {
        return {
          risky: true,
          riskReason: `O atalho "${combo}" pode fechar janelas, abrir comandos do sistema ou excluir itens.`,
          targetDescription: `Pressionar atalho: ${combo}`,
          targetWindow: activeWindowTitle || 'Janela ativa'
        };
      }
    }

    if (toolName === 'mouse_click') {
      const targetLabel = String(args.target_label || '').trim();
      const combined = `${targetLabel} ${activeWindowTitle}`.trim();
      if (args.button === 'right' || RISKY_CLICK_WORDS.test(combined)) {
        const desc = targetLabel
          ? `Clique (${args.button || 'left'}) em "${targetLabel}" na posição (${args.x ?? 'atual'}, ${args.y ?? 'atual'})`
          : `Clique (${args.button || 'left'}) na posição (${args.x ?? 'atual'}, ${args.y ?? 'atual'})`;
        return {
          risky: true,
          riskReason: args.button === 'right'
            ? 'Clique com botão direito abre menus de contexto que podem conter ações sensíveis.'
            : `O elemento ou janela ("${combined}") contém uma ação potencialmente sensível ou destrutiva.`,
          targetDescription: desc,
          targetWindow: activeWindowTitle || 'Janela ativa'
        };
      }
    }

    if (toolName === 'type_text') {
      const text = String(args.text || '');
      if (RISKY_TEXT_PATTERNS.test(text) || (args.press_enter && text.length > 0 && RISKY_CLICK_WORDS.test(activeWindowTitle))) {
        return {
          risky: true,
          riskReason: 'O texto a ser digitado contém comandos de sistema, caminhos críticos ou confirmação automática com Enter.',
          targetDescription: `Digitar: "${text.slice(0, 120)}"${args.press_enter ? ' + [Enter]' : ''}`,
          targetWindow: activeWindowTitle || 'Janela ativa'
        };
      }
    }

    return { risky: false };
  }

  createPendingApproval(payload) {
    const approvalId = crypto.randomUUID();
    this.pendingApprovals.set(approvalId, {
      ...payload,
      approvalId,
      createdAt: Date.now()
    });
    return approvalId;
  }

  consumePendingApproval(approvalId) {
    const entry = this.pendingApprovals.get(approvalId) || null;
    if (entry) {
      this.pendingApprovals.delete(approvalId);
    }
    return entry;
  }
}

const inputControlService = new InputControlService();

module.exports = { InputControlService, inputControlService };
