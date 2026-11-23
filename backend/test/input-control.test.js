'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { inputControlService } = require('../src/services/input-control.service');
const { ToolRegistry } = require('../src/services/tool-registry');
const { AiAgentService } = require('../src/services/ai-agent.service');
const { aiConfigService } = require('../src/services/ai-config.service');

function createMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

test('hides GUI tools when OFF and blocks direct GUI tool execution', async (t) => {
  inputControlService.setEnabled(false);
  t.after(() => inputControlService.setEnabled(false));

  const registry = new ToolRegistry({});
  const offTools = registry.getToolsDefinitions({ includeGuiControl: false }).map(x => x.name);
  assert.ok(!offTools.includes('mouse_click'));
  assert.ok(!offTools.includes('type_text'));
  assert.ok(offTools.includes('execute_command'));

  const blocked = await registry.executeTool('mouse_click', { x: 100, y: 100 });
  assert.equal(blocked.success, false);
  assert.match(blocked.error, /desativado/i);

  inputControlService.setEnabled(true);
  const onTools = registry.getToolsDefinitions({ includeGuiControl: true }).map(x => x.name);
  assert.ok(onTools.includes('get_screen_elements'));
  assert.ok(onTools.includes('mouse_click'));
  assert.ok(onTools.includes('mouse_drag'));
  assert.ok(onTools.includes('type_text'));
  assert.ok(onTools.includes('press_hotkey'));
});

test('evaluates risk for sensitive hotkeys, clicks and destructive typed text', () => {
  const r1 = inputControlService.evaluateGuiActionRisk('press_hotkey', { keys: ['alt', 'f4'] }, 'Bloco de Notas');
  assert.equal(r1.risky, true);

  const r2 = inputControlService.evaluateGuiActionRisk('mouse_click', { x: 50, y: 50, button: 'left', target_label: 'Excluir Arquivo' }, 'Explorer');
  assert.equal(r2.risky, true);

  const r3 = inputControlService.evaluateGuiActionRisk('type_text', { text: 'del /f C:\\Windows\\temp.txt', press_enter: true }, 'Prompt');
  assert.equal(r3.risky, true);

  const safe = inputControlService.evaluateGuiActionRisk('mouse_click', { x: 50, y: 50, button: 'left', target_label: 'Pesquisar' }, 'Spotify');
  assert.equal(safe.risky, false);
});

test('pauses on risky GUI action and resumes after user approval or refusal', async (t) => {
  inputControlService.setEnabled(true);
  t.after(() => inputControlService.setEnabled(false));

  let callCount = 0;
  let executedBypass = false;

  const srv = await createMockServer(async (req, res) => {
    req.resume();
    await new Promise(r => req.on('end', r));
    callCount++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });

    if (callCount === 1) {
      res.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"press_hotkey","arguments":"{\\"keys\\":[\\"alt\\",\\"f4\\"]}"}}]}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    res.write('data: {"choices":[{"delta":{"content":"Ação autorizada e executada."}}]}\n\n');
    res.write('data: [DONE]\n\n');
    res.end();
  });
  t.after(() => srv.close());

  const originalGetConfig = aiConfigService.getConfig.bind(aiConfigService);
  aiConfigService.getConfig = () => ({ gatewayUrl: srv.url, apiKey: 'test-token' });
  t.after(() => { aiConfigService.getConfig = originalGetConfig; });

  const stubRegistry = {
    getToolsDefinitions: () => [{ name: 'press_hotkey', description: 'hotkey', parameters: { type: 'object', properties: {} } }],
    executeTool: async (name, args, options = {}) => {
      if (!options.bypassRiskCheck) {
        const risk = inputControlService.evaluateGuiActionRisk(name, args, 'Janela');
        if (risk.risky) return { __requiresApproval: true, tool: name, args, ...risk };
      }
      executedBypass = true;
      return { success: true };
    }
  };

  const agent = new AiAgentService(stubRegistry, { retryDelayMs: 10 });
  const first = await agent.chat({ messages: [{ role: 'user', content: 'feche a janela' }] });

  assert.ok(first.pendingApproval);
  assert.equal(first.pendingApproval.tool, 'press_hotkey');
  assert.equal(executedBypass, false);

  const resumed = await agent.resolveGuiApproval(first.pendingApproval.approvalId, true);
  assert.equal(executedBypass, true);
  assert.equal(resumed.reply, 'Ação autorizada e executada.');
});
