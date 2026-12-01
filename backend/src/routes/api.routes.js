'use strict';

const express = require('express');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const { validateHostname } = require('../validators/hostname.validator');
const { sessionStore } = require('../services/session.service');
const { adminElevationService } = require('../services/admin-elevation.service');
const { inputControlService } = require('../services/input-control.service');
const { terminalService } = require('../services/terminal.service');
const { normalizeDiskSmartHealth } = require('../services/diagnostic.service');
const { networkDoctorService } = require('../services/network-doctor.service');
const { softwareOptimizerService } = require('../services/software-optimizer.service');
const { revoUninstallerService } = require('../services/revo-uninstaller.service');
const { provisioningService } = require('../services/provisioning.service');
const { helpdeskToolkitService } = require('../services/helpdesk-toolkit.service');
const { driverManagerService } = require('../services/driver-manager.service');
const { printerManagerService } = require('../services/printer-manager.service');
const { windowsUpdateService } = require('../services/windows-update.service');
const { userManagementService } = require('../services/user-management.service');
const { jobManagerService } = require('../services/job-manager.service');
const { knownFoldersService } = require('../services/known-folders.service');
const { browserDownloadsService } = require('../services/browser-downloads.service');
const outlookConfigService = require('../services/outlook-config.service');

function createApiRouter(bridge, diagnosticService, cleanupService, repairService, serviceOrderService, aiAgentService, aiConfigService) {
  const router = express.Router();

  // --- CORE & SAÚDE ---
  router.get('/core/status', async (req, res, next) => {
    try {
      const ping = await bridge.call('core.ping');
      res.json({ ok: true, data: ping });
    } catch (e) {
      next(e);
    }
  });

  router.get('/system/admin-check', async (req, res, next) => {
    try {
      const check = await bridge.call('system.admin.check');
      const isElevated = adminElevationService.isElevated(check?.elevated);
      res.json({
        ok: true,
        data: {
          elevated: isElevated,
          native_elevated: Boolean(check?.elevated),
          user_confirmed: adminElevationService.userConfirmed
        }
      });
    } catch (e) {
      next(e);
    }
  });

  router.post('/system/admin-confirm', async (req, res) => {
    adminElevationService.confirmElevation();
    sessionStore.addAction('Privilégios de Administrador confirmados e ativados pelo usuário.');
    if (req.body?.trigger_windows_uac) {
      await adminElevationService.triggerWindowsUac();
    }
    res.json({
      ok: true,
      data: {
        elevated: true,
        user_confirmed: true
      }
    });
  });

  router.post('/system/admin-toggle', (req, res) => {
    const newState = adminElevationService.toggleElevation();
    sessionStore.addAction(`Privilégios de Administrador alternados para: ${newState ? 'TRUE (Ativo)' : 'FALSE (Inativo)'}`);
    res.json({
      ok: true,
      data: {
        elevated: newState,
        user_confirmed: newState
      }
    });
  });

  router.post('/system/admin-set', (req, res) => {
    const enable = Boolean(req.body?.elevated);
    const state = adminElevationService.setElevation(enable);
    sessionStore.addAction(`Privilégios de Administrador definidos como: ${state ? 'TRUE' : 'FALSE'}`);
    res.json({
      ok: true,
      data: {
        elevated: state,
        user_confirmed: state
      }
    });
  });

  router.post('/system/relaunch-elevated', async (req, res, next) => {
    try {
      adminElevationService.confirmElevation();
      const result = await adminElevationService.relaunchElevated();
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  // --- CONTROLE DE MOUSE / TECLADO (GUI ON/OFF) ---
  router.get('/system/input-control-status', (req, res) => {
    res.json({ ok: true, data: { enabled: inputControlService.isEnabled() } });
  });

  router.post('/system/input-control-toggle', (req, res) => {
    const enabled = inputControlService.toggle();
    sessionStore.addAction(`Controle de Mouse/Teclado (GUI) pela IA alterado para: ${enabled ? 'ON (Controle Total)' : 'OFF (Somente Comandos)'}`);
    res.json({ ok: true, data: { enabled } });
  });

  router.post('/system/input-control-set', (req, res) => {
    const enabled = inputControlService.setEnabled(Boolean(req.body?.enabled));
    sessionStore.addAction(`Controle de Mouse/Teclado (GUI) pela IA definido como: ${enabled ? 'ON' : 'OFF'}`);
    res.json({ ok: true, data: { enabled } });
  });

  router.post('/system/open-terminal', async (req, res, next) => {
    try {
      const shell = req.body?.shell === 'powershell' ? 'powershell' : 'cmd';
      const asAdmin = req.body?.asAdmin !== false;
      const count = req.body?.count;
      const result = await adminElevationService.openTerminal(shell, { asAdmin, count });
      if (!result.success) {
        return res.status(400).json({
          ok: false,
          error: { message: result.error || 'Não foi possível abrir o terminal solicitado.' }
        });
      }
      sessionStore.addAction(
        `Terminal ${shell === 'powershell' ? 'PowerShell' : 'CMD'} aberto${asAdmin ? ' como Administrador' : ''} (${result.count}x).`
      );
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  // --- TERMINAL INTEGRADO (CMD & POWERSHELL NA APLICAÇÃO) ---
  router.post('/terminal/sessions', (req, res) => {
    const shell = req.body?.shell === 'cmd' ? 'cmd' : 'powershell';
    const cwd = typeof req.body?.cwd === 'string' && req.body.cwd.trim() ? req.body.cwd.trim() : undefined;
    const session = terminalService.createSession({ shell, cwd });
    sessionStore.addAction(
      `Sessão de Terminal Integrado iniciada: ${shell === 'cmd' ? 'CMD' : 'PowerShell'} (${session.elevated ? 'Administrador' : 'Padrão'}).`
    );
    res.json({ ok: true, data: session });
  });

  router.get('/terminal/sessions/:sessionId/stream', (req, res) => {
    const ok = terminalService.subscribe(req.params.sessionId, res);
    if (!ok) {
      res.status(404).json({ ok: false, error: { message: 'Sessão de terminal não encontrada.' } });
    }
  });

  router.post('/terminal/sessions/:sessionId/input', (req, res) => {
    const result = terminalService.sendInput(req.params.sessionId, req.body?.input ?? '');
    if (!result.ok) {
      return res.status(400).json({ ok: false, error: { message: result.error } });
    }
    res.json({ ok: true });
  });

  router.delete('/terminal/sessions/:sessionId', (req, res) => {
    const closed = terminalService.closeSession(req.params.sessionId);
    res.json({ ok: true, data: { closed } });
  });

  // --- HOSTNAME ---
  router.get('/system/hostname', async (req, res, next) => {
    try {
      const info = await bridge.call('system.hostname.get');
      res.json({ ok: true, data: info });
    } catch (e) {
      next(e);
    }
  });

  router.post('/system/hostname', async (req, res, next) => {
    try {
      const { new_hostname } = req.body || {};
      validateHostname(new_hostname);
      const result = await bridge.call('system.hostname.set', { name: new_hostname });
      sessionStore.addAction(`Alteração de Hostname no HKLM de '${result.previous_name}' para '${result.new_name}'.`);
      sessionStore.setStationName(result.new_name);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  // --- DISCOS E SMART ---
  router.get('/system/disks/smart', async (req, res, next) => {
    try {
      const smart = normalizeDiskSmartHealth(await bridge.call('system.disk.smart'));
      res.json({ ok: true, data: smart });
    } catch (e) {
      next(e);
    }
  });

  // --- USUÁRIOS LOCAIS ---
  router.get('/system/users', async (req, res, next) => {
    try {
      const users = await bridge.call('system.users.list');
      res.json({ ok: true, data: users });
    } catch (e) {
      next(e);
    }
  });

  router.post('/system/users/create', async (req, res, next) => {
    try {
      const result = await userManagementService.createUser(req.body || {});
      sessionStore.addAction(
        `Criação de conta local '${result.username}'${result.is_admin ? ' (Administrador)' : ''}.`
      );
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/system/users/update', async (req, res, next) => {
    try {
      const result = await bridge.call('system.users.update', req.body);
      sessionStore.addAction(`Atualização/renomeação de conta local para o usuário '${req.body.target_username}'.`);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.get('/system/users/groups', async (req, res, next) => {
    try {
      const groups = await userManagementService.listLocalGroups();
      res.json({ ok: true, data: groups });
    } catch (e) {
      next(e);
    }
  });

  router.get('/system/users/:username/groups', async (req, res, next) => {
    try {
      const groups = await userManagementService.getUserGroups(req.params.username);
      res.json({ ok: true, data: groups });
    } catch (e) {
      next(e);
    }
  });

  router.post('/system/users/:username/groups', async (req, res, next) => {
    try {
      const result = await userManagementService.setUserGroups(req.params.username, req.body?.groups || []);
      sessionStore.addAction(`Alteração de grupos/permissões do usuário '${req.params.username}'.`);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.delete('/system/users/:username', async (req, res, next) => {
    try {
      const result = await userManagementService.deleteUser(req.params.username);
      sessionStore.addAction(`Remoção da conta local de usuário '${req.params.username}'.`);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  // --- DIAGNÓSTICO COMPLETO ---
  router.get('/diagnostic/full', async (req, res, next) => {
    try {
      const report = await diagnosticService.runFullDiagnostic();
      res.json({ ok: true, data: report });
    } catch (e) {
      next(e);
    }
  });

  router.post('/diagnostic/clear-event-log', async (req, res, next) => {
    try {
      const channel = req.body?.channel || 'System';
      const result = await diagnosticService.clearEventLog(channel);
      sessionStore.addAction(`Registro de eventos do Windows (${result.cleared_channel}) limpo para reiniciar verificação de saúde.`);
      res.json({ ok: true, data: result });
    } catch (e) {
      if (e?.statusCode) {
        return res.status(e.statusCode).json({ ok: false, error: e.message });
      }
      next(e);
    }
  });

  router.get('/diagnostic/helpdesk-agent-status', async (req, res, next) => {
    try {
      const status = await diagnosticService.checkHelpDeskAgentStatus();
      res.json({ ok: true, data: status });
    } catch (e) {
      next(e);
    }
  });

  router.post('/diagnostic/helpdesk-agent-install', async (req, res, next) => {
    try {
      const result = await diagnosticService.launchHelpDeskInstaller();
      sessionStore.addAction('Instalador do HelpDesk (HelpDesk.Installer.exe) iniciado via compartilhamento de rede.');
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  // --- LIMPEZA ---
  router.post('/cleanup/deep', async (req, res, next) => {
    try {
      const report = await cleanupService.runDeepCleanup(req.body);
      sessionStore.addAction(`Limpeza profunda de temporários: ${report.megabytes_freed} MB liberados.`);
      res.json({ ok: true, data: report });
    } catch (e) {
      next(e);
    }
  });

  // --- REPAROS E INTEGRIDADE ---
  router.post('/repair/spooler', async (req, res, next) => {
    try {
      const result = await repairService.repairPrintSpooler();
      sessionStore.addAction('Reparo do Spooler de Impressão executado.');
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/repair/network', async (req, res, next) => {
    try {
      const result = await repairService.repairNetworkStack();
      sessionStore.addAction('Redefinição de Rede e DNS efetuada.');
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/repair/sfc', async (req, res, next) => {
    try {
      const result = await repairService.runSfcScan();
      sessionStore.addAction('Verificação SFC de integridade do sistema executada.');
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/repair/dism', async (req, res, next) => {
    try {
      const result = await repairService.runDismRestoreHealth();
      sessionStore.addAction('Restauração de imagem do Windows via DISM executada.');
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/repair/full-suite', async (req, res, next) => {
    try {
      const report = await repairService.runFullSuite();
      sessionStore.addAction('Execução da suíte completa de integridade e reparo do sistema.');
      res.json({ ok: true, data: report });
    } catch (e) {
      next(e);
    }
  });

  // --- CONFIGURAÇÃO DE E-MAIL OUTLOOK ---
  router.get('/email/outlook/detect', async (req, res, next) => {
    try {
      const detection = await outlookConfigService.detectProfile();
      res.json({ ok: true, data: detection });
    } catch (e) {
      next(e);
    }
  });

  router.get('/email/outlook/pst-candidates', async (req, res, next) => {
    try {
      const email = req.query.email || '';
      const candidates = await outlookConfigService.findPstCandidates(email);
      res.json({ ok: true, data: candidates });
    } catch (e) {
      next(e);
    }
  });

  router.post('/email/outlook/test-auth', async (req, res, next) => {
    try {
      const result = await outlookConfigService.testAuthentication(req.body);
      res.json({ ok: result.ok, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/email/outlook/configure', async (req, res, next) => {
    try {
      const result = await outlookConfigService.configureEmail(req.body);
      const modeStr = req.body.use_existing_pst ? ' (PST sincronizado/vinculado)' : ' (novo PST padrão)';
      sessionStore.addAction(`Configuração corporativa de e-mail Outlook: '${req.body.email_address}'${modeStr}.`);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/email/outlook/account/:slot/delete', async (req, res, next) => {
    try {
      const deletePst = Boolean(req.body?.delete_pst_file);
      const result = await outlookConfigService.removeAccount(req.params.slot, deletePst);
      const fileInfo = result.pst_file_deleted ? ' e arquivo .pst excluído do disco' : '';
      sessionStore.addAction(`Remoção da conta Outlook '${result.removed_account}' (slot ${result.removed_slot})${fileInfo}.`);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/email/outlook/data-file/:key/delete', async (req, res, next) => {
    try {
      const deletePst = Boolean(req.body?.delete_pst_file);
      const result = await outlookConfigService.removeDataFile(req.params.key, deletePst);
      const fileInfo = result.pst_file_deleted ? ' e arquivo .pst excluído do disco' : '';
      sessionStore.addAction(`Remoção do arquivo de dados Outlook '${result.removed_key}'${fileInfo}.`);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  // --- ORDEM DE SERVIÇO ---
  router.get('/service-order/session', (req, res) => {
    res.json({
      ok: true,
      data: {
        stationName: sessionStore.stationName,
        actions: sessionStore.getActions()
      }
    });
  });

  router.post('/service-order/session/clear', (req, res) => {
    sessionStore.clear();
    res.json({
      ok: true,
      data: {
        stationName: sessionStore.stationName,
        actions: []
      }
    });
  });

  router.post('/service-order/session/add-action', (req, res) => {
    const desc = (req.body?.description || '').trim();
    if (!desc) {
      return res.status(400).json({ ok: false, error: { message: 'Descrição da ação é obrigatória.' } });
    }
    const item = sessionStore.addAction(desc);
    res.json({ ok: true, data: item });
  });

  router.post('/service-order/generate', async (req, res, next) => {
    try {
      const output = await serviceOrderService.generateOrder(req.body);
      // Após gerar e salvar no histórico, limpa a sessão atual para o próximo atendimento começar do zero
      sessionStore.clear();
      res.json({ ok: true, data: output });
    } catch (e) {
      next(e);
    }
  });

  router.get('/service-order/history', (req, res) => {
    res.json({ ok: true, data: serviceOrderService.getHistory() });
  });

  router.post('/service-order/history/:orderId/restore', (req, res) => {
    const item = serviceOrderService.getHistoryById(req.params.orderId);
    if (!item) {
      return res.status(404).json({ ok: false, error: { message: 'Ordem de Serviço não encontrada no histórico.' } });
    }
    sessionStore.restoreActions(item.actions_performed, item.station_name);
    res.json({ ok: true, data: item });
  });

  router.delete('/service-order/history/:orderId', (req, res) => {
    const deleted = serviceOrderService.deleteHistory(req.params.orderId);
    res.json({ ok: true, data: { deleted } });
  });

  router.post('/service-order/ai-summary', async (req, res, next) => {
    try {
      const actions = Array.isArray(req.body?.actions) && req.body.actions.length > 0
        ? req.body.actions
        : sessionStore.getActions().map(a => a.description);
      if (actions.length === 0) {
        return res.json({ ok: true, data: { summary: '' } });
      }
      const prompt = `Gere uma síntese executiva técnica e concisa (máximo 4 linhas, sem markdown) para constar no campo "Resumo Técnico" de uma Ordem de Serviço de TI, baseada nos seguintes procedimentos executados:\n- ${actions.join('\n- ')}\n\nREGRAS OBRIGATÓRIAS DE REDAÇÃO:\n1. Escreva em Português do Brasil formal e ortograficamente perfeito.\n2. Utilize OBRIGATORIAMENTE todos os acentos gráficos e cedilhas corretos (ex.: remoção, temporários, êxito, liberação, espaço, diagnóstico, configuração, manutenção, conclusão).\n3. NUNCA remova acentos ou cedilhas das palavras.`;
      try {
        const aiRes = await aiAgentService.chat({
          messages: [{ role: 'user', content: prompt }]
        });
        return res.json({ ok: true, data: { summary: (aiRes.reply || '').trim(), used_ai: true } });
      } catch {
        // Fallback estruturado caso a API Key de IA não esteja configurada
        const fallback = `Atendimento técnico realizado na estação ${req.body?.station_name || sessionStore.stationName}, contemplando ${actions.length} procedimento(s) de diagnóstico, otimização e correção operacional.`;
        return res.json({ ok: true, data: { summary: fallback, used_ai: false } });
      }
    } catch (e) {
      next(e);
    }
  });

  // Abre arquivo ou pasta no explorer do Windows
  router.post('/service-order/open-file', async (req, res) => {
    const targetPath = (req.body?.path || '').trim();
    if (!targetPath) {
      return res.status(404).json({ ok: false, error: { message: 'Arquivo ou pasta não encontrado no disco.' } });
    }

    try {
      const { ensureKryptoShareConnection, KRYPTO_SHARE_PATH } = require('../utils/network-share');
      if (targetPath.toLowerCase().startsWith(KRYPTO_SHARE_PATH.toLowerCase())) {
        await ensureKryptoShareConnection();
      }
      if (!fs.existsSync(targetPath)) {
        return res.status(404).json({ ok: false, error: { message: 'Arquivo ou pasta não encontrado no disco.' } });
      }

      const isDir = fs.statSync(targetPath).isDirectory();
      if (isDir) {
        const p = spawn('explorer.exe', [targetPath], { detached: true, stdio: 'ignore' });
        p.unref();
      } else {
        const p = spawn('explorer.exe', ['/select,', targetPath], { detached: true, stdio: 'ignore' });
        p.unref();
      }
      res.json({ ok: true, data: { opened: targetPath } });
    } catch (err) {
      res.status(500).json({ ok: false, error: { message: err.message } });
    }
  });

  // Abre a pasta de Ordens de Serviço
  router.post('/service-order/open-folder', async (req, res) => {
    try {
      const { ensureKryptoShareConnection, KRYPTO_SHARE_PATH } = require('../utils/network-share');
      if (!process.env.DCTI_OS_DIR || process.env.DCTI_OS_DIR.toLowerCase().startsWith(KRYPTO_SHARE_PATH.toLowerCase())) {
        await ensureKryptoShareConnection();
      }
      const { serviceOrdersDir } = require('../utils/paths');
      const folder = serviceOrdersDir();
      const p = spawn('explorer.exe', [folder], { detached: true, stdio: 'ignore' });
      p.unref();
      res.json({ ok: true, data: { folder } });
    } catch (err) {
      res.status(500).json({ ok: false, error: { message: err.message } });
    }
  });

  // --- INTELIGÊNCIA ARTIFICIAL (DOCE LLM AI GATEWAY & MCP) ---
  router.get('/ai/config', (req, res) => {
    res.json({ ok: true, data: aiConfigService.getConfig() });
  });

  router.post('/ai/config', (req, res) => {
    const updated = aiConfigService.save(req.body);
    res.json({ ok: true, data: updated });
  });

  router.post('/ai/chat', async (req, res, next) => {
    try {
      const { messages } = req.body;
      if (!Array.isArray(messages)) {
        return res.status(400).json({ ok: false, error: { message: 'Formato de mensagens inválido.' } });
      }
      const response = await aiAgentService.chat({ messages });
      res.json({ ok: true, data: response });
    } catch (e) {
      next(e);
    }
  });

  router.post('/ai/abort', (req, res) => {
    const aborted = inputControlService.abortAllActive();
    res.json({ ok: true, data: { aborted } });
  });

  router.post('/ai/gui-approval', async (req, res, next) => {
    try {
      const { approvalId, approved } = req.body || {};
      if (!approvalId) {
        return res.status(400).json({ ok: false, error: { message: 'approvalId é obrigatório.' } });
      }
      const response = await aiAgentService.resolveGuiApproval(approvalId, Boolean(approved));
      res.json({ ok: true, data: response });
    } catch (e) {
      next(e);
    }
  });

  router.get('/ai/history', async (req, res, next) => {
    try {
      const result = await aiAgentService.getChatHistory({
        page: req.query.page,
        limit: req.query.limit,
        onlyApp: req.query.onlyApp,
        search: req.query.search
      });
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.get('/ai/history/:sessionId', async (req, res, next) => {
    try {
      const result = await aiAgentService.getChatHistorySession(req.params.sessionId);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  // --- NOVAS FEATURES DE SUPORTE CORPORATIVO ---
  // 1. Network Doctor
  router.get('/network/doctor', async (req, res, next) => {
    try {
      const diag = await networkDoctorService.runFullDiagnostics();
      res.json({ ok: true, data: diag });
    } catch (e) {
      next(e);
    }
  });

  // 2. Auditoria de Segurança
  router.get('/security/audit', async (req, res, next) => {
    try {
      const audit = await softwareOptimizerService.auditSecurity();
      res.json({ ok: true, data: audit });
    } catch (e) {
      next(e);
    }
  });

  // 3. Programas de Inicialização
  router.get('/startup/list', async (req, res, next) => {
    try {
      const list = await softwareOptimizerService.listStartupPrograms();
      res.json({ ok: true, data: list });
    } catch (e) {
      next(e);
    }
  });

  // 4. Verificação de Updates via Winget
  router.get('/software/winget-updates', async (req, res, next) => {
    try {
      const updates = await softwareOptimizerService.checkWingetUpdates();
      res.json({ ok: true, data: updates });
    } catch (e) {
      next(e);
    }
  });

  // 5. Crash Minidumps & Event Viewer
  router.get('/helpdesk/crashes', async (req, res, next) => {
    try {
      const crashes = await helpdeskToolkitService.getCrashMinidumps();
      res.json({ ok: true, data: crashes });
    } catch (e) {
      next(e);
    }
  });

  // 6. Teste de Estresse da CPU
  router.post('/helpdesk/stress-test', async (req, res, next) => {
    try {
      const duration = parseInt(req.body?.duration, 10) || 10;
      const result = await helpdeskToolkitService.runQuickStressTest(duration);
      sessionStore.addAction(`Execução do Teste de Estresse e Estabilidade da CPU (${duration}s).`);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  // 7. Estimativa de Backup do Perfil
  router.get('/helpdesk/backup-estimate', async (req, res, next) => {
    try {
      const estimate = await helpdeskToolkitService.calculateProfileBackupSize();
      res.json({ ok: true, data: estimate });
    } catch (e) {
      next(e);
    }
  });

  // 8. Execução de Backup do Perfil (.tar)
  router.post('/helpdesk/backup-run', async (req, res, next) => {
    try {
      const result = await helpdeskToolkitService.runProfileBackup(req.body || {});
      sessionStore.addAction(`Backup do perfil gerado em .tar: '${result.tar_path}'.`);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  // 9. Parar Teste de Estresse
  router.post('/helpdesk/stress-test/stop', async (req, res, next) => {
    try {
      const result = await helpdeskToolkitService.stopStressTest();
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  // 10. IDs de Acesso Remoto e Ferramentas Nativas
  router.get('/helpdesk/remote-ids', async (req, res, next) => {
    try {
      const ids = await helpdeskToolkitService.getRemoteAccessIds();
      res.json({ ok: true, data: ids });
    } catch (e) {
      next(e);
    }
  });

  router.post('/helpdesk/native-tool', (req, res, next) => {
    try {
      const result = helpdeskToolkitService.openNativeTool(req.body?.tool);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  // 11. Winget Upgrade & Softwares Instalados & Boot
  router.post('/software/winget-upgrade', async (req, res, next) => {
    try {
      const result = await softwareOptimizerService.upgradeWingetPackage(req.body?.package_id);
      sessionStore.addAction(`Atualização via Winget executada: ${req.body?.package_id || 'Todos'}.`);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/startup/remove', async (req, res, next) => {
    try {
      const result = await softwareOptimizerService.removeStartupProgram(req.body || {});
      sessionStore.addAction(`Item de inicialização removido/desabilitado: '${req.body?.name}'.`);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.get('/software/installed', async (req, res, next) => {
    try {
      const list = await revoUninstallerService.listInstalledSoftware();
      res.json({ ok: true, data: list });
    } catch (e) {
      next(e);
    }
  });

  router.post('/software/revo/start', (req, res) => {
    const payload = req.body || {};
    const appName = payload.name || 'Programa';
    const job = jobManagerService.createJob(`Desinstalador Avançado: ${appName}`);
    revoUninstallerService.runUninstallAndScan(payload, (p) => jobManagerService.updateJob(job.id, p))
      .then((result) => {
        jobManagerService.completeJob(job.id, result, `Varredura concluída para '${appName}'.`);
      })
      .catch((err) => jobManagerService.failJob(job.id, err.message));
    res.json({ ok: true, data: { job_id: job.id } });
  });

  router.post('/software/revo/cleanup', (req, res) => {
    const payload = req.body || {};
    const appName = payload.name || 'Programa';
    const job = jobManagerService.createJob(`Limpeza de Rastros (Fase 5): ${appName}`);
    revoUninstallerService.executeLeftoverCleanup(payload, (p) => jobManagerService.updateJob(job.id, p))
      .then((result) => {
        sessionStore.addAction(`Desinstalação avançada (Revo) concluída: '${appName}' — ${result.message}`);
        jobManagerService.completeJob(job.id, result, result.message);
      })
      .catch((err) => jobManagerService.failJob(job.id, err.message));
    res.json({ ok: true, data: { job_id: job.id } });
  });

  // Provisionamento & Implantação de Perfis Corporativos
  router.get('/provisioning/profiles', async (req, res, next) => {
    try {
      const profiles = provisioningService.loadProfiles();
      const network = await provisioningService.checkNetworkShare();
      res.json({ ok: true, data: { profiles, network } });
    } catch (e) {
      next(e);
    }
  });

  router.post('/provisioning/run', (req, res) => {
    const payload = req.body || {};
    const job = jobManagerService.createJob('Provisionamento de Softwares (DC-TI)');
    provisioningService.runProvisioning(payload, (p) => jobManagerService.updateJob(job.id, p))
      .then((result) => {
        sessionStore.addAction(`Provisionamento finalizado: ${result.succeeded}/${result.total} software(s) instalado(s).`);
        jobManagerService.completeJob(job.id, result, result.message);
      })
      .catch((err) => jobManagerService.failJob(job.id, err.message));
    res.json({ ok: true, data: { job_id: job.id } });
  });

  router.post('/software/uninstall', async (req, res, next) => {
    try {
      const result = await softwareOptimizerService.uninstallSoftware(req.body || {});
      const modeLabel = req.body?.deep ? 'profunda (Revo)' : 'normal';
      sessionStore.addAction(`Desinstalação ${modeLabel} executada: '${req.body?.name || 'Programa'}'.`);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/software/uninstall-batch', async (req, res, next) => {
    try {
      const items = Array.isArray(req.body?.items) ? req.body.items : [];
      const deep = Boolean(req.body?.deep);
      const result = await softwareOptimizerService.uninstallMultipleSoftware(items, deep);
      const modeLabel = deep ? 'profunda (Revo)' : 'normal';
      sessionStore.addAction(`Desinstalação em lote (${modeLabel}) de ${result.succeeded}/${result.total} software(s).`);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  // 12. Drivers (Estilo DriverEasy)
  router.get('/drivers/scan', async (req, res, next) => {
    try {
      const data = await driverManagerService.scanDrivers();
      res.json({ ok: true, data });
    } catch (e) {
      next(e);
    }
  });

  router.get('/drivers/updates', async (req, res, next) => {
    try {
      const data = await driverManagerService.checkDriverUpdates();
      res.json({ ok: true, data });
    } catch (e) {
      next(e);
    }
  });

  router.post('/drivers/install', async (req, res, next) => {
    try {
      const result = await driverManagerService.installDriverUpdate({
        updateId: req.body?.update_id,
        infPath: req.body?.inf_path
      });
      if (result.ok) {
        sessionStore.addAction(`Atualização de driver instalada: ${req.body?.title || req.body?.inf_path || req.body?.update_id}.`);
      }
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/drivers/open-external', (req, res, next) => {
    try {
      const url = req.body?.url || driverManagerService.resolveExternalDriverUrl(req.body || {});
      const result = driverManagerService.openExternalUrl(url);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  // 13. Inventário Técnico Completo
  router.get('/system/inventory', async (req, res, next) => {
    try {
      const inventory = await diagnosticService.getFullInventory();
      res.json({ ok: true, data: inventory });
    } catch (e) {
      next(e);
    }
  });

  // 14. Rede DHCP & Analisador de Espaço
  router.post('/network/dhcp-renew', async (req, res, next) => {
    try {
      const result = await networkDoctorService.renewDhcp();
      sessionStore.addAction('Renovação de endereço IP via DHCP (ipconfig /release & /renew).');
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/network/static-ip', async (req, res, next) => {
    try {
      const result = await networkDoctorService.setStaticIpFromCurrent('192.168.13.1', '8.8.8.8');
      sessionStore.addAction(
        `IP fixado como estático (${result.ip_address}/${result.prefix_length}, Gateway ${result.gateway}, DNS 192.168.13.1 / 8.8.8.8) na interface '${result.interface_alias}'.`
      );
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/system/install-krypto', async (req, res, next) => {
    try {
      const result = await helpdeskToolkitService.installKrypto();
      sessionStore.addAction('Instalador do Krypto (ATS Sistemas) e dependências iniciado via rede.');
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.get('/storage/analyze', async (req, res, next) => {
    try {
      const analysis = await cleanupService.analyzeDiskSpace(req.query?.drive || 'C:\\');
      res.json({ ok: true, data: analysis });
    } catch (e) {
      next(e);
    }
  });

  // 15. Gerenciador de Impressoras
  router.get('/printers', async (req, res, next) => {
    try {
      const list = await printerManagerService.listPrinters();
      res.json({ ok: true, data: list });
    } catch (e) {
      next(e);
    }
  });

  router.post('/printers/clear-queue', async (req, res, next) => {
    try {
      const result = await printerManagerService.clearQueue(req.body?.name);
      sessionStore.addAction(`Fila da impressora '${req.body?.name}' limpa.`);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/printers/set-default', async (req, res, next) => {
    try {
      const result = await printerManagerService.setDefault(req.body?.name);
      sessionStore.addAction(`Impressora '${req.body?.name}' definida como padrão.`);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/printers/test-page', async (req, res, next) => {
    try {
      const result = await printerManagerService.printTestPage(req.body?.name);
      sessionStore.addAction(`Página de teste enviada para '${req.body?.name}'.`);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.get('/printers/drivers', (req, res, next) => {
    try {
      const catalog = printerManagerService.getDriversCatalog();
      res.json({ ok: true, data: catalog });
    } catch (e) {
      next(e);
    }
  });

  router.post('/printers/drivers/install', async (req, res, next) => {
    try {
      const result = await printerManagerService.launchDriver(req.body?.driverId);
      const extraNote = result.autoShareWatching
        ? " Usuário administrador 'impressora' configurado e compartilhamento automático da HL-1202 agendado."
        : '';
      sessionStore.addAction(
        `Instalador de driver de impressora '${result.driver.model} (${result.driver.windowsLabel})' iniciado via credencial temporária (${result.driver.fileName}).${extraNote}`
      );
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.get('/printers/hl1202-share-status', (req, res) => {
    res.json({ ok: true, data: printerManagerService.getHl1202AutoShareState() });
  });

  router.post('/printers/hl1202-share-now', async (req, res, next) => {
    try {
      const result = await printerManagerService.shareHl1202Printer();
      if (result.ok && result.found) {
        const names = (result.shared || []).map((s) => `${s.name} (\\\\${s.shareName})`).join(', ');
        sessionStore.addAction(`Impressora HL-1202 compartilhada na rede: ${names}.`);
      }
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  // Impressoras Compartilhadas por IP (Conectar Impressora)
  router.get('/printers/shared', async (req, res, next) => {
    try {
      const list = await printerManagerService.listRegisteredSharedPrinters();
      res.json({ ok: true, data: list });
    } catch (e) {
      next(e);
    }
  });

  router.post('/printers/shared', async (req, res, next) => {
    try {
      const created = await printerManagerService.registerSharedPrinter(req.body || {});
      res.json({ ok: true, data: created });
    } catch (e) {
      next(e);
    }
  });

  router.put('/printers/shared/:id', async (req, res, next) => {
    try {
      const updated = await printerManagerService.updateRegisteredSharedPrinter(req.params.id, req.body || {});
      res.json({ ok: true, data: updated });
    } catch (e) {
      next(e);
    }
  });

  router.delete('/printers/shared/:id', async (req, res, next) => {
    try {
      const result = await printerManagerService.removeRegisteredSharedPrinter(req.params.id);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/printers/shared/connect', async (req, res, next) => {
    try {
      const result = await printerManagerService.connectSharedPrinterByIp(req.body || {});
      const installedNames = (result.installed || []).map((i) => i.uncPath).join(', ');
      if (installedNames) {
        sessionStore.addAction(`Impressora compartilhada conectada e instalada via IP (${result.ip}): ${installedNames}.`);
      }
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/printers/drivers/open-folder', async (req, res, next) => {
    try {
      const result = await printerManagerService.openDriversFolder();
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  // 16. Windows Update (Status, Reparo, Desabilitação Permanente e Reativação)
  router.get('/windows-update/status', async (req, res, next) => {
    try {
      const status = await windowsUpdateService.getStatus();
      res.json({ ok: true, data: status });
    } catch (e) {
      next(e);
    }
  });

  router.post('/windows-update/repair', async (req, res, next) => {
    try {
      const result = await windowsUpdateService.repairWindowsUpdate();
      sessionStore.addAction('Reparo completo do Windows Update executado (SoftwareDistribution/catroot2).');
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/windows-update/disable-permanent', async (req, res, next) => {
    try {
      const result = await windowsUpdateService.disablePermanently();
      sessionStore.addAction('Windows Update desabilitado permanentemente (serviços, Registro e tarefas).');
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/windows-update/enable', async (req, res, next) => {
    try {
      const result = await windowsUpdateService.enableDefault();
      sessionStore.addAction('Windows Update reativado para o modo padrão.');
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  // 17. Ponto de Restauração e CHKDSK
  router.post('/repair/restore-point', async (req, res, next) => {
    try {
      const result = await repairService.createRestorePoint(req.body?.description);
      sessionStore.addAction('Ponto de Restauração do Windows criado.');
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/repair/chkdsk-schedule', async (req, res, next) => {
    try {
      const result = await repairService.scheduleChkdsk(req.body?.drive || 'C:');
      sessionStore.addAction(`Verificação CHKDSK agendada para o próximo boot (${req.body?.drive || 'C:'}).`);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  // 18. Jobs Assíncronos com Progresso em Tempo Real (ProgressBar)
  router.get('/jobs/:id', (req, res) => {
    const job = jobManagerService.getJob(req.params.id);
    if (!job) {
      return res.status(404).json({ ok: false, error: { message: 'Tarefa não encontrada.' } });
    }
    res.json({ ok: true, data: job });
  });

  router.post('/repair/sfc-async', (req, res) => {
    const job = jobManagerService.createJob('Verificação de Arquivos de Sistema (SFC)');
    repairService.runSfcScan((p) => jobManagerService.updateJob(job.id, p))
      .then((result) => {
        sessionStore.addAction('Verificação SFC de integridade do sistema executada.');
        jobManagerService.completeJob(job.id, result, result.output_summary);
      })
      .catch((err) => jobManagerService.failJob(job.id, err.message));
    res.json({ ok: true, data: { job_id: job.id } });
  });

  router.post('/repair/dism-async', (req, res) => {
    const job = jobManagerService.createJob('Restauração da Imagem do Windows (DISM)');
    repairService.runDismRestoreHealth((p) => jobManagerService.updateJob(job.id, p))
      .then((result) => {
        sessionStore.addAction('Restauração de imagem do Windows via DISM executada.');
        jobManagerService.completeJob(job.id, result, result.output_summary);
      })
      .catch((err) => jobManagerService.failJob(job.id, err.message));
    res.json({ ok: true, data: { job_id: job.id } });
  });

  router.post('/repair/full-suite-async', (req, res) => {
    const job = jobManagerService.createJob('Suíte Completa de Reparo');
    repairService.runFullSuite((p) => jobManagerService.updateJob(job.id, p))
      .then((result) => {
        sessionStore.addAction('Execução da suíte completa de integridade e reparo do sistema.');
        jobManagerService.completeJob(job.id, result, 'Suíte completa concluída.');
      })
      .catch((err) => jobManagerService.failJob(job.id, err.message));
    res.json({ ok: true, data: { job_id: job.id } });
  });

  router.post('/software/winget-upgrade-async', (req, res) => {
    const pkgId = req.body?.package_id || '__ALL__';
    const pkgIds = Array.isArray(req.body?.package_ids) ? req.body.package_ids : [];
    const job = jobManagerService.createJob(pkgId === '__ALL__' ? 'Atualização de Todos os Softwares (Winget)' : `Atualização Winget: ${pkgId}`);
    const runner = pkgId === '__ALL__'
      ? softwareOptimizerService.upgradeAllWingetPackages(pkgIds, (p) => jobManagerService.updateJob(job.id, p))
      : softwareOptimizerService.upgradeWingetPackage(pkgId, (p) => jobManagerService.updateJob(job.id, p));

    runner
      .then((result) => {
        sessionStore.addAction(`Atualização via Winget concluída: ${result.output}`);
        jobManagerService.completeJob(job.id, result, result.output);
      })
      .catch((err) => jobManagerService.failJob(job.id, err.message));
    res.json({ ok: true, data: { job_id: job.id } });
  });

  router.post('/helpdesk/backup-run-async', (req, res) => {
    const job = jobManagerService.createJob('Backup do Perfil (.tar)');
    helpdeskToolkitService.runProfileBackup(req.body || {}, (p) => jobManagerService.updateJob(job.id, p))
      .then((result) => {
        sessionStore.addAction(`Backup do perfil gerado em .tar: '${result.tar_path}' (${result.archived_files_count} arquivos).`);
        jobManagerService.completeJob(job.id, result, `Backup concluído: ${result.archived_files_count} arquivo(s) em ${result.size_mb} MB.`);
      })
      .catch((err) => jobManagerService.failJob(job.id, err.message));
    res.json({ ok: true, data: { job_id: job.id } });
  });

  // 19. Migração de Pastas de Usuário (Windows Known Folders)
  router.get('/known-folders/inspect', async (req, res, next) => {
    try {
      const state = await knownFoldersService.inspectState();
      res.json({ ok: true, data: state });
    } catch (e) {
      next(e);
    }
  });

  router.post('/known-folders/validate', async (req, res, next) => {
    try {
      const validation = await knownFoldersService.validateMigration(req.body || {});
      res.json({ ok: true, data: validation });
    } catch (e) {
      next(e);
    }
  });

  router.post('/known-folders/browse', async (req, res, next) => {
    try {
      const initialPath = typeof req.body?.initial_path === 'string' ? req.body.initial_path : '';
      const result = await knownFoldersService.browseFolder(initialPath);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/known-folders/migrate-async', async (req, res, next) => {
    try {
      // Pré-validação síncrona antes de abrir o job para retornar HTTP 422 imediatamente em caso de bloqueio
      const precheck = await knownFoldersService.validateMigration(req.body || {});
      if (!precheck.valid) {
        return res.status(422).json({
          ok: false,
          error: {
            code: 'E_VALIDATION',
            message: precheck.errors[0] || 'Falha nas verificações de segurança pré-migração.',
            details: { errors: precheck.errors, has_onedrive_blocker: precheck.has_onedrive_blocker }
          }
        });
      }

      const job = jobManagerService.createJob('Migração de Pastas de Usuário (Known Folders)');
      knownFoldersService.migrateFolders(req.body || {}, (p) => jobManagerService.updateJob(job.id, p))
        .then((result) => {
          const movedNames = (result.results || [])
            .filter(r => r.pointer_updated)
            .map(r => `${r.label} -> ${r.target_path}`)
            .join('; ');
          if (movedNames) {
            sessionStore.addAction(`Migração de Pastas de Usuário (Known Folders) via SHSetKnownFolderPath: ${movedNames}.`);
          }
          const summary = result.ok
            ? `Migração concluída com sucesso (${result.succeeded_count} pasta(s), ${result.total_moved_formatted}).`
            : `Migração finalizada com ${result.succeeded_count} sucesso(s) e ${result.failed_count} erro(s).`;
          jobManagerService.completeJob(job.id, result, summary);
        })
        .catch((err) => jobManagerService.failJob(job.id, err.message));

      res.json({ ok: true, data: { job_id: job.id } });
    } catch (e) {
      next(e);
    }
  });

  router.post('/known-folders/restore-async', (req, res) => {
    const job = jobManagerService.createJob('Restauração Padrão de Pastas de Usuário (%USERPROFILE%)');
    knownFoldersService.restoreDefaultFolders(req.body || {}, (p) => jobManagerService.updateJob(job.id, p))
      .then((result) => {
        const restoredNames = (result.results || [])
          .filter(r => r.pointer_updated)
          .map(r => `${r.label} -> ${r.target_path}`)
          .join('; ');
        if (restoredNames) {
          sessionStore.addAction(`Restauração de Pastas de Usuário ao padrão (%USERPROFILE%): ${restoredNames}.`);
        }
        const summary = result.ok
          ? `Restauração padrão concluída (${result.succeeded_count} pasta(s)).`
          : `Restauração finalizada com ${result.succeeded_count} sucesso(s) e ${result.failed_count} erro(s).`;
        jobManagerService.completeJob(job.id, result, summary);
      })
      .catch((err) => jobManagerService.failJob(job.id, err.message));

    res.json({ ok: true, data: { job_id: job.id } });
  });

  // 20. Redirecionamento Global de Downloads de Navegadores
  router.get('/browser-downloads/inspect', async (req, res, next) => {
    try {
      const state = await browserDownloadsService.inspect();
      res.json({ ok: true, data: state });
    } catch (e) {
      next(e);
    }
  });

  router.post('/browser-downloads/browse', async (req, res, next) => {
    try {
      const initialPath = typeof req.body?.initialPath === 'string' ? req.body.initialPath : '';
      const result = await knownFoldersService.browseFolder(initialPath);
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/browser-downloads/apply', async (req, res, next) => {
    try {
      const result = await browserDownloadsService.apply(req.body || {});
      const appliedCount = (result.appliedPolicies || []).filter((p) => p.applied).length;
      if (result.success) {
        sessionStore.addAction(
          `Redirecionamento Global de Downloads de Navegadores para "${result.targetPath}" (${appliedCount} política(s) Chromium, ${result.firefoxProfiles || 0} perfil(is) Firefox).`
        );
      }
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  router.post('/browser-downloads/restore', async (req, res, next) => {
    try {
      const result = await browserDownloadsService.restore(req.body || {});
      if (result.success) {
        sessionStore.addAction(
          'Restauração padrão do diretório de Downloads dos navegadores e Known Folder (%USERPROFILE%\\Downloads).'
        );
      }
      res.json({ ok: true, data: result });
    } catch (e) {
      next(e);
    }
  });

  return router;
}

module.exports = { createApiRouter };
