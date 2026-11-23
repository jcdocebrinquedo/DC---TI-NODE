'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { AiAgentService } = require('../src/services/ai-agent.service');
const { aiConfigService } = require('../src/services/ai-config.service');

function createMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        server,
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; });
    req.on('end', () => {
      try {
        resolve(JSON.parse(data));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function createStubToolRegistry(execImpl) {
  return {
    getToolsDefinitions: () => [
      {
        name: 'get_system_overview',
        description: 'Status do sistema',
        parameters: { type: 'object', properties: {} }
      }
    ],
    executeTool: execImpl || (async () => ({ ok: true }))
  };
}

test('consumes SSE stream with : ping heartbeats and delta.content, sending stream: true', async (t) => {
  let receivedPayload = null;
  const srv = await createMockServer(async (req, res) => {
    receivedPayload = await readJsonBody(req);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache'
    });
    res.write(': ping\n\n');
    res.write('data: {"model":"gemini-3.1-flash-lite","choices":[{"delta":{"content":"Olá, "}}]}\n\n');
    res.write(': heartbeat\n\n');
    res.write('data: {"choices":[{"delta":{"content":"tudo bem!"}}],"usage":{"total_tokens":15}}\n\n');
    res.write('data: [DONE]\n\n');
    res.end();
  });
  t.after(() => srv.close());

  const originalGetConfig = aiConfigService.getConfig.bind(aiConfigService);
  aiConfigService.getConfig = () => ({
    gatewayUrl: srv.url,
    apiKey: 'test-token',
    provider: 'GEMINI',
    model: 'gemini-3.1-flash-lite',
    temperature: 0.2
  });
  t.after(() => { aiConfigService.getConfig = originalGetConfig; });

  const service = new AiAgentService(createStubToolRegistry(), { retryDelayMs: 10 });
  const result = await service.chat({ messages: [{ role: 'user', content: 'Oi' }] });

  assert.equal(receivedPayload.stream, true);
  assert.equal(result.reply, 'Olá, tudo bem!');
  assert.equal(result.model, 'gemini-3.1-flash-lite');
  assert.deepEqual(result.usage, { total_tokens: 15 });
});

test('handles delta.tool_calls in SSE stream and executes toolRegistry', async (t) => {
  let callCount = 0;
  let executedTool = null;

  const srv = await createMockServer(async (req, res) => {
    await readJsonBody(req);
    callCount++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });

    if (callCount === 1) {
      res.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"get_system_overview","arguments":"{\\"detail\\":"}}]}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"true}"}}]}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    res.write('data: {"choices":[{"delta":{"content":"Sistema verificado com sucesso."}}]}\n\n');
    res.write('data: [DONE]\n\n');
    res.end();
  });
  t.after(() => srv.close());

  const originalGetConfig = aiConfigService.getConfig.bind(aiConfigService);
  aiConfigService.getConfig = () => ({
    gatewayUrl: srv.url,
    apiKey: 'test-token',
    provider: 'GEMINI',
    model: 'gemini-3.1-flash-lite'
  });
  t.after(() => { aiConfigService.getConfig = originalGetConfig; });

  const registry = createStubToolRegistry(async (name, args) => {
    executedTool = { name, args };
    return { cpu: 'ok' };
  });

  const service = new AiAgentService(registry, { retryDelayMs: 10 });
  const result = await service.chat({ messages: [{ role: 'user', content: 'Verifique o sistema' }] });

  assert.equal(callCount, 2);
  assert.deepEqual(executedTool, { name: 'get_system_overview', args: { detail: true } });
  assert.equal(result.reply, 'Sistema verificado com sucesso.');
});

test('retries once on HTTP 502 HTML from IIS and succeeds on second attempt', async (t) => {
  let attempts = 0;
  const srv = await createMockServer(async (req, res) => {
    await readJsonBody(req);
    attempts++;
    if (attempts === 1) {
      res.writeHead(502, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!DOCTYPE html><html><head><title>502 - Web server received an invalid response while acting as a gateway or proxy server.</title></head><body>502 Bad Gateway</body></html>');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
    res.write('data: {"choices":[{"delta":{"content":"Recuperado após retry."}}]}\n\n');
    res.write('data: [DONE]\n\n');
    res.end();
  });
  t.after(() => srv.close());

  const originalGetConfig = aiConfigService.getConfig.bind(aiConfigService);
  aiConfigService.getConfig = () => ({ gatewayUrl: srv.url, apiKey: 'test-token' });
  t.after(() => { aiConfigService.getConfig = originalGetConfig; });

  const service = new AiAgentService(createStubToolRegistry(), { retryDelayMs: 20 });
  const result = await service.chat({ messages: [{ role: 'user', content: 'Teste 502' }] });

  assert.equal(attempts, 2);
  assert.equal(result.reply, 'Recuperado após retry.');
});

test('never exposes raw IIS 502 HTML when retries are exhausted', async (t) => {
  let attempts = 0;
  const srv = await createMockServer(async (req, res) => {
    await readJsonBody(req);
    attempts++;
    res.writeHead(502, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body>IIS Raw Error</body></html>');
  });
  t.after(() => srv.close());

  const originalGetConfig = aiConfigService.getConfig.bind(aiConfigService);
  aiConfigService.getConfig = () => ({ gatewayUrl: srv.url, apiKey: 'test-token' });
  t.after(() => { aiConfigService.getConfig = originalGetConfig; });

  const service = new AiAgentService(createStubToolRegistry(), { retryDelayMs: 20 });
  await assert.rejects(
    () => service.chat({ messages: [{ role: 'user', content: 'Teste 502 persistente' }] }),
    (err) => {
      assert.equal(attempts, 2);
      assert.ok(!err.message.includes('<!DOCTYPE html'));
      assert.ok(!err.message.includes('<html>'));
      assert.match(err.message, /502|indisponível|proxy\/gateway/i);
      return true;
    }
  );
});

test('handles SSE error event (type === "error") gracefully', async (t) => {
  const srv = await createMockServer(async (req, res) => {
    await readJsonBody(req);
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
    res.write('data: {"type":"error","error":{"message":"Provedor temporariamente sobrecarregado."}}\n\n');
    res.end();
  });
  t.after(() => srv.close());

  const originalGetConfig = aiConfigService.getConfig.bind(aiConfigService);
  aiConfigService.getConfig = () => ({ gatewayUrl: srv.url, apiKey: 'test-token' });
  t.after(() => { aiConfigService.getConfig = originalGetConfig; });

  const service = new AiAgentService(createStubToolRegistry(), { retryDelayMs: 10 });
  await assert.rejects(
    () => service.chat({ messages: [{ role: 'user', content: 'Teste erro SSE' }] }),
    (err) => {
      assert.equal(err.message, 'Provedor temporariamente sobrecarregado.');
      return true;
    }
  );
});

test('retries once on transient socket/network error', async (t) => {
  let attempts = 0;
  const mockFetch = async () => {
    attempts++;
    if (attempts === 1) {
      const err = new TypeError('fetch failed');
      err.cause = { code: 'ECONNRESET', message: 'socket hang up' };
      throw err;
    }
    return new Response(
      'data: {"choices":[{"delta":{"content":"Ok após ECONNRESET"}}]}\n\ndata: [DONE]\n\n',
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
    );
  };

  const originalGetConfig = aiConfigService.getConfig.bind(aiConfigService);
  aiConfigService.getConfig = () => ({ gatewayUrl: 'http://127.0.0.1:9999', apiKey: 'test-token' });
  t.after(() => { aiConfigService.getConfig = originalGetConfig; });

  const service = new AiAgentService(createStubToolRegistry(), { fetchFn: mockFetch, retryDelayMs: 10 });
  const result = await service.chat({ messages: [{ role: 'user', content: 'Oi' }] });

  assert.equal(attempts, 2);
  assert.equal(result.reply, 'Ok após ECONNRESET');
});

test('keeps stream alive with : ping heartbeats beyond inactivityTimeoutMs and aborts on true inactivity', async (t) => {
  // 1. Stream with : ping every 40ms for 160ms total should succeed when inactivityTimeoutMs is 90ms
  const srvAlive = await createMockServer(async (req, res) => {
    await readJsonBody(req);
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
    for (let i = 0; i < 4; i++) {
      await new Promise(r => setTimeout(r, 40));
      res.write(': ping\n\n');
    }
    res.write('data: {"choices":[{"delta":{"content":"Mantido vivo!"}}]}\n\n');
    res.write('data: [DONE]\n\n');
    res.end();
  });
  t.after(() => srvAlive.close());

  const originalGetConfig = aiConfigService.getConfig.bind(aiConfigService);
  aiConfigService.getConfig = () => ({ gatewayUrl: srvAlive.url, apiKey: 'test-token' });
  t.after(() => { aiConfigService.getConfig = originalGetConfig; });

  const serviceAlive = new AiAgentService(createStubToolRegistry(), {
    inactivityTimeoutMs: 90,
    retryDelayMs: 10
  });
  const aliveRes = await serviceAlive.chat({ messages: [{ role: 'user', content: 'Demorado' }] });
  assert.equal(aliveRes.reply, 'Mantido vivo!');

  // 2. Stream that stalls completely should abort with friendly timeout error
  const srvStalled = await createMockServer(async (req, res) => {
    await readJsonBody(req);
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
    res.write(': ping\n\n');
    // Stalls without closing
    setTimeout(() => { if (!res.writableEnded) res.end(); }, 500);
  });
  t.after(() => srvStalled.close());

  aiConfigService.getConfig = () => ({ gatewayUrl: srvStalled.url, apiKey: 'test-token' });
  const serviceStalled = new AiAgentService(createStubToolRegistry(), {
    inactivityTimeoutMs: 70,
    retryDelayMs: 10
  });
  await assert.rejects(
    () => serviceStalled.chat({ messages: [{ role: 'user', content: 'Travado' }] }),
    /inatividade/i
  );
});

test('sanitizes messages stripping tool_calls, tool_call_id, role tool and empty content', async (t) => {
  const capturedPayloads = [];
  let callCount = 0;

  const srv = await createMockServer(async (req, res) => {
    const body = await readJsonBody(req);
    capturedPayloads.push(body);
    callCount++;

    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
    if (callCount === 1) {
      res.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_cmd","type":"function","function":{"name":"execute_command","arguments":"{\\"command\\":\\"start cmd\\",\\"shell\\":\\"cmd\\"}"}}]}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    res.write('data: {"choices":[{"delta":{"content":"5 abas abertas com sucesso."}}]}\n\n');
    res.write('data: [DONE]\n\n');
    res.end();
  });
  t.after(() => srv.close());

  const originalGetConfig = aiConfigService.getConfig.bind(aiConfigService);
  aiConfigService.getConfig = () => ({ gatewayUrl: srv.url, apiKey: 'test-token', model: 'gemini-3.5-flash-lite' });
  t.after(() => { aiConfigService.getConfig = originalGetConfig; });

  const registry = createStubToolRegistry(async () => ({ success: true, stdout: '', stderr: '' }));
  const service = new AiAgentService(registry, { retryDelayMs: 10 });

  const result = await service.chat({
    messages: [
      { role: 'assistant', content: 'Olá!' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'old_1' }] },
      { role: 'tool', tool_call_id: 'old_1', content: '{"ok":true}' },
      { role: 'user', content: 'abra 5 abas do cmd', extraField: 'ignored' }
    ]
  });

  assert.equal(result.reply, '5 abas abertas com sucesso.');
  assert.equal(capturedPayloads.length, 2);

  for (const payload of capturedPayloads) {
    for (const msg of payload.messages) {
      assert.deepEqual(Object.keys(msg).sort(), ['content', 'role']);
      assert.ok(['user', 'assistant', 'model'].includes(msg.role));
      assert.ok(msg.content.trim().length >= 1);
    }
  }
});

test('returns valid fallback instruction when tool succeeds but follow-up Gateway call returns HTTP 400 or empty', async (t) => {
  let callCount = 0;

  const srv = await createMockServer(async (req, res) => {
    await readJsonBody(req);
    callCount++;

    if (callCount === 1) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_cmd","type":"function","function":{"name":"execute_command","arguments":"{\\"command\\":\\"for /l %i in (1,1,5) do start cmd\\",\\"shell\\":\\"cmd\\"}"}}]}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ success: false, error: 'Dados inválidos no Gateway' }));
  });
  t.after(() => srv.close());

  const originalGetConfig = aiConfigService.getConfig.bind(aiConfigService);
  aiConfigService.getConfig = () => ({ gatewayUrl: srv.url, apiKey: 'test-token', model: 'gemini-3.5-flash-lite' });
  t.after(() => { aiConfigService.getConfig = originalGetConfig; });

  const registry = createStubToolRegistry(async () => ({ success: true, stdout: '', stderr: '' }));
  const service = new AiAgentService(registry, { retryDelayMs: 10 });

  const result = await service.chat({
    messages: [{ role: 'user', content: 'abra 5 abas do cmd no meu computador' }]
  });

  assert.equal(callCount, 2);
  assert.equal(result.fallbackFromTools, true);
  assert.match(result.reply, /execute_command/);
  assert.match(result.reply, /Concluído com sucesso/);
});

test('queries Gateway chat history list and session detail using Bearer Token', async (t) => {
  const requests = [];
  const srv = await createMockServer(async (req, res) => {
    requests.push({
      method: req.method,
      url: req.url,
      auth: req.headers['authorization']
    });

    if (req.url.startsWith('/api/v1/chat/history?')) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        success: true,
        sectorName: 'TI',
        data: [{ sessionId: 'sess-123', title: 'Diagnóstico SSD', messageCount: 2 }],
        pagination: { page: 1, limit: 20, total: 1, totalPages: 1 }
      }));
      return;
    }

    if (req.url === '/api/v1/chat/history/sess-123') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        success: true,
        sessionId: 'sess-123',
        messages: [
          { role: 'user', content: 'Verifique o disco' },
          { role: 'model', content: 'Disco saudável.' }
        ]
      }));
      return;
    }

    res.writeHead(404);
    res.end();
  });
  t.after(() => srv.close());

  const originalGetConfig = aiConfigService.getConfig.bind(aiConfigService);
  aiConfigService.getConfig = () => ({ gatewayUrl: srv.url, apiKey: 'app-bearer-key' });
  t.after(() => { aiConfigService.getConfig = originalGetConfig; });

  const service = new AiAgentService(createStubToolRegistry());

  const list = await service.getChatHistory({ page: 1, limit: 20, search: 'SSD' });
  assert.equal(list.success, true);
  assert.equal(list.data[0].sessionId, 'sess-123');

  const detail = await service.getChatHistorySession('sess-123');
  assert.equal(detail.success, true);
  assert.equal(detail.messages.length, 2);

  assert.equal(requests[0].method, 'GET');
  assert.equal(requests[0].auth, 'Bearer app-bearer-key');
  assert.match(requests[0].url, /page=1/);
  assert.match(requests[0].url, /limit=20/);
  assert.match(requests[0].url, /onlyApp=true/);
  assert.match(requests[0].url, /search=SSD/);

  assert.equal(requests[1].method, 'GET');
  assert.equal(requests[1].auth, 'Bearer app-bearer-key');
  assert.equal(requests[1].url, '/api/v1/chat/history/sess-123');
});

test('nudges LLM to execute tool instead of returning an unfulfilled execution promise', async (t) => {
  let callCount = 0;
  let toolExecuted = false;

  const srv = await createMockServer(async (req, res) => {
    await readJsonBody(req);
    callCount++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });

    if (callCount === 1) {
      res.write('data: {"choices":[{"delta":{"content":"Vamos executar esse comando agora mesmo:"}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    if (callCount === 2) {
      res.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"execute_command","arguments":"{\\"command\\":\\"Start-Process spotify:\\"}"}}]}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    res.write('data: {"choices":[{"delta":{"content":"Spotify aberto com sucesso."}}]}\n\n');
    res.write('data: [DONE]\n\n');
    res.end();
  });
  t.after(() => srv.close());

  const originalGetConfig = aiConfigService.getConfig.bind(aiConfigService);
  aiConfigService.getConfig = () => ({ gatewayUrl: srv.url, apiKey: 'test-token' });
  t.after(() => { aiConfigService.getConfig = originalGetConfig; });

  const registry = createStubToolRegistry(async () => {
    toolExecuted = true;
    return { success: true, stdout: '' };
  });

  const service = new AiAgentService(registry, { retryDelayMs: 10 });
  const result = await service.chat({ messages: [{ role: 'user', content: 'abra meu spotify' }] });

  assert.equal(callCount, 3);
  assert.equal(toolExecuted, true);
  assert.equal(result.reply, 'Spotify aberto com sucesso.');
});
