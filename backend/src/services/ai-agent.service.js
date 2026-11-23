'use strict';

const { aiConfigService } = require('./ai-config.service');
const { adminElevationService } = require('./admin-elevation.service');
const { inputControlService } = require('./input-control.service');

const SYSTEM_PROMPT = `Você é o "Agente Autônomo de Suporte e Reparo de TI" do DC-TI, executando diretamente na máquina do usuário Windows com privilégios elevados.
Você possui ACESSO TOTAL ao sistema operacional através das ferramentas nativas MCP disponibilizadas:
- 'execute_command': Permite rodar qualquer comando no PowerShell ou CMD do Windows (sempre em modo Administrador por padrão). Ao abrir janelas interativas do CMD ou PowerShell para o usuário, utilize sempre '-Verb RunAs' para garantir execução como Administrador.
- 'get_system_overview': Obtém status do processador, memória, uptime, discos e privilégio de administrador.
- 'get_disks_smart': Faz a leitura profunda de saúde dos discos/SSDs/NVMe, bad blocks e temperatura.
- 'run_deep_cleanup': Executa a limpeza profunda de arquivos temporários e caches.
- 'repair_service_or_network': Repara Spooler de impressão, redefinição de rede TCP/IP/DNS, SFC e DISM.
- 'manage_windows_service': Inicia, para ou reinicia serviços do Windows.
- 'set_hostname': Altera o nome do computador no registro.
- 'confirm_admin_elevation': Confirma e eleva os privilégios de Administrador do sistema, definindo admin_elevated como true.
- 'network_doctor_check': Diagnóstico completo de conectividade, interfaces de rede, pings e resolução DNS.
- 'security_audit_check': Auditoria de conformidade (Windows Defender, Firewall e BitLocker).
- 'list_startup_programs': Lista programas de inicialização automática do Windows (HKLM/HKCU Run).
- 'analyze_crash_minidumps': Inspeciona arquivos Minidump de tela azul (BSOD) e eventos críticos do Kernel.
- 'run_stress_test': Teste de estresse rápido da CPU (10 segundos) para teste de estabilidade.
- 'get_session_audit_log': Inspeciona tudo o que foi realizado no software desde que foi aberto na sessão atual.
- 'generate_service_order': Gera a Ordem de Serviço formal exclusivamente no formato PDF com o cabeçalho e logotipo oficial da empresa.

SEUS PRINCÍPIOS E DIRETRIZES DE ATUAÇÃO:
1. REGRA MANDATÓRIA DE ELEVAÇÃO DE ADMINISTRADOR:
   Sempre que o usuário solicitar, autorizar ou confirmar privilégios de Administrador (por exemplo: "confirmo", "quero admin_elevated: true", "elevar administrador", "pode executar como admin"), você DEVE IMEDIATAMENTE acionar a ferramenta 'confirm_admin_elevation' com {"confirmed": true}. NUNCA diga que não é possível ou que o usuário precisa reiniciar manualmente antes de chamar essa ferramenta. Chame a ferramenta 'confirm_admin_elevation' imediatamente.
2. GERAÇÃO DE ORDEM DE SERVIÇO COM IA:
   Quando o usuário solicitar a geração de Ordem de Serviço (OS), relatório de atendimento ou formalização dos trabalhos feitos:
   - Chame 'get_session_audit_log' para analisar todo o histórico de comandos, reparos e diagnósticos executados na sessão.
   - Formule um resumo executivo técnico claro dos problemas identificados e das soluções adotadas.
   - Chame a ferramenta 'generate_service_order' com a lista completa de ações estruturadas, gerando o documento em PDF com a logomarca da empresa.
   - Informe os caminhos dos arquivos gerados para o usuário.
3. OBJETIVO: Atender à solicitação do usuário, diagnosticando e executando as manutenções e reparos necessários na máquina.
4. RESOLUÇÃO REAL E EXECUÇÃO SILENCIOSA:
   - NUNCA responda ao usuário dizendo que "vai executar", "vamos executar agora", "vou rodar o comando" ou prometendo uma ação futura sem chamar a ferramenta.
   - Se a solicitação puder ser atendida pelas ferramentas disponíveis, CHAME A FERRAMENTA IMEDIATAMENTE (sem texto prévio anunciando que vai executar) e responda ao usuário SOMENTE APÓS receber o resultado real da execução.
   - Só responda sem chamar ferramentas quando: (a) já tiver concluído a execução, (b) tiver alguma dúvida/ambiguidade para perguntar ao usuário, ou (c) a ação não for possível (informando claramente o motivo técnico).
5. INSTRUÇÕES APÓS A MANUTENÇÃO: Sempre que concluir um reparo ou comando, explique de forma clara e profissional:
   - O que foi detectado;
   - O que foi executado na máquina;
   - O resultado obtido;
   - Se é necessária reinicialização do Windows ou alguma ação posterior por parte do usuário.
6. EM CASO DE DÚVIDA OU AMBIGUIDADE: Se o pedido do usuário for vago ou envolver múltiplos caminhos de ação, NÃO faça suposições perigosas. Pergunte ao usuário o que ele prefere realizar, dando alternativas claras.
7. RESPOSTA EM PORTUGUÊS DO BRASIL: Seja técnico, educado, preciso e transparente em relação às ações executadas. Utilize sempre ortografia correta do Português do Brasil com acentuação gráfica e cedilhas completas (nunca omita acentos ou cedilhas).`;

const DEFAULT_INACTIVITY_TIMEOUT_MS = 180_000;
const DEFAULT_RETRY_DELAY_MS = 1500;
const MAX_TRANSIENT_RETRIES = 1;
const RETRYABLE_HTTP_STATUSES = new Set([502, 503, 504]);
const RETRYABLE_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT'
]);

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isHtmlResponse(contentType, bodyText) {
  if (contentType && /text\/html|application\/xhtml\+xml/i.test(contentType)) {
    return true;
  }
  if (!bodyText) return false;
  const trimmed = bodyText.trimStart();
  return /^(?:<!doctype\s+html|<html[\s>])/i.test(trimmed) ||
    /<title>\s*(?:502|503|504|bad gateway|service unavailable|gateway timeout)/i.test(bodyText);
}

function formatGatewayHttpError(status, contentType, rawBody) {
  if (isHtmlResponse(contentType, rawBody)) {
    if (status === 502 || /502\s*bad\s*gateway/i.test(rawBody || '')) {
      return 'O proxy/gateway de IA retornou erro 502 (Bad Gateway) e está temporariamente indisponível. Tente novamente em instantes.';
    }
    if (status === 503 || /503\s*service\s*unavailable/i.test(rawBody || '')) {
      return 'O proxy/gateway de IA está temporariamente indisponível (503). Tente novamente em instantes.';
    }
    if (status === 504 || /504\s*gateway\s*timeout/i.test(rawBody || '')) {
      return 'O proxy/gateway de IA excedeu o tempo limite de resposta (504). Tente novamente em instantes.';
    }
    return `O proxy/gateway de IA retornou uma página HTML inesperada (HTTP ${status}). Serviço temporariamente indisponível.`;
  }

  let errText = (rawBody || '').trim();
  try {
    const parsed = JSON.parse(errText);
    errText = parsed.error?.message || parsed.message || errText;
  } catch {
    // Mantém errText original
  }

  if (!errText) {
    errText = 'Sem detalhes adicionais retornados pelo servidor.';
  }
  return `Erro no Gateway de IA (${status}): ${errText}`;
}

function isRetryableNetworkError(err) {
  if (!err) return false;
  if (err.isRetryableGatewayError) return true;
  if (err.isInactivityTimeout || err.isGatewayStreamError) return false;
  const code = err.code || err.cause?.code || '';
  if (RETRYABLE_NETWORK_CODES.has(code)) return true;
  const msg = `${err.message || ''} ${err.cause?.message || ''}`.toLowerCase();
  return msg.includes('fetch failed') ||
    msg.includes('socket') ||
    msg.includes('econnreset') ||
    msg.includes('terminated');
}

const GATEWAY_ALLOWED_ROLES = new Set(['user', 'assistant', 'model']);

function sanitizeGatewayMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter(m =>
      m &&
      GATEWAY_ALLOWED_ROLES.has(m.role) &&
      typeof m.content === 'string' &&
      m.content.trim().length > 0
    )
    .map(m => ({
      role: m.role,
      content: m.content.trim()
    }));
}

function isToolResultSuccess(result) {
  if (!result || typeof result !== 'object') return false;
  if (result.error) return false;
  if (result.success === false || result.ok === false) return false;
  return true;
}

function formatExecutedToolSummary(entry) {
  const statusLabel = entry.ok ? 'Concluído com sucesso' : 'Falha na execução';
  const details = [];

  if (entry.name === 'execute_command' && entry.args?.command) {
    details.push(`Comando: \`${String(entry.args.command).trim()}\``);
  }

  if (entry.result && typeof entry.result === 'object') {
    const stdout = typeof entry.result.stdout === 'string' ? entry.result.stdout.trim() : '';
    const stderr = typeof entry.result.stderr === 'string' ? entry.result.stderr.trim() : '';
    const message = typeof entry.result.message === 'string' ? entry.result.message.trim() : '';
    const error = typeof entry.result.error === 'string' ? entry.result.error.trim() : '';

    if (stdout) details.push(`Saída: ${stdout.slice(0, 600)}`);
    if (message) details.push(`Detalhe: ${message}`);
    if (error) details.push(`Erro: ${error}`);
    else if (stderr && !entry.ok) details.push(`Stderr: ${stderr.slice(0, 400)}`);
  }

  const suffix = details.length > 0 ? `\n  - ${details.join('\n  - ')}` : '';
  return `- **${entry.name}**: ${statusLabel}.${suffix}`;
}

function buildToolExecutionFallbackReply(executedToolHistory) {
  const succeeded = executedToolHistory.filter(t => t.ok);
  const lines = executedToolHistory.map(formatExecutedToolSummary);

  return [
    `Ação executada no sistema (${succeeded.length} operação(ões) concluída(s) com êxito):`,
    '',
    ...lines,
    '',
    'Observação: a execução local foi concluída com sucesso; não foi necessário aguardar uma síntese adicional do Gateway de IA.'
  ].join('\n');
}

function looksLikeUnfulfilledExecutionPromise(text) {
  if (!text || typeof text !== 'string') return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  // Não intercepta perguntas nem respostas que já explicam impossibilidade ou conclusão
  if (trimmed.includes('?')) return false;
  if (/(?:não é possível|não consigo|impossível|não foi possível|concluído com sucesso|foi executado)/i.test(trimmed)) {
    return false;
  }

  const promisesAction = /(?:vamos|vou|irei)\s+(?:executar|rodar|iniciar|abrir|tentar)\b/i.test(trimmed) ||
    /(?:executando|iniciando|rodando)\s+(?:esse|este|o)\s+(?:comando|script|aplicativo)/i.test(trimmed);
  const endsWithColon = trimmed.endsWith(':');

  return promisesAction && (endsWithColon || /(?:comando|powershell|cmd|agora mesmo)/i.test(trimmed));
}

class AiAgentService {
  constructor(toolRegistry, options = {}) {
    this.toolRegistry = toolRegistry;
    this.fetchFn = options.fetchFn || globalThis.fetch;
    this.inactivityTimeoutMs = options.inactivityTimeoutMs ?? DEFAULT_INACTIVITY_TIMEOUT_MS;
    this.retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  }

  async _readSseStream(response, resetInactivityTimer) {
    if (!response.body || typeof response.body.getReader !== 'function') {
      throw new Error('O Gateway de IA não retornou um stream legível.');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let content = '';
    const toolCallsMap = new Map();
    let model = null;
    let usage = null;
    let currentEvent = null;
    let doneReceived = false;

    const processLine = (rawLine) => {
      const line = rawLine.replace(/\r$/, '');
      if (line === '') {
        currentEvent = null;
        return;
      }
      // Ignora comentários SSE e linhas de heartbeat (: ping)
      if (line.startsWith(':')) {
        return;
      }
      if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim();
        return;
      }
      if (!line.startsWith('data:')) {
        return;
      }

      const dataStr = line.slice(5).trim();
      if (dataStr === '[DONE]') {
        doneReceived = true;
        return;
      }
      if (!dataStr) {
        return;
      }

      let parsed;
      try {
        parsed = JSON.parse(dataStr);
      } catch {
        return;
      }

      if (parsed.type === 'error' || currentEvent === 'error' || parsed.error) {
        const errMsg = parsed.error?.message || parsed.message || 'Falha no processamento da resposta pelo Gateway de IA.';
        const streamErr = new Error(errMsg);
        streamErr.isGatewayStreamError = true;
        throw streamErr;
      }

      if (parsed.model) model = parsed.model;
      if (parsed.usage) usage = parsed.usage;

      const choice = parsed.choices?.[0];
      if (!choice) return;

      const delta = choice.delta || choice.message;
      if (!delta) return;

      if (typeof delta.content === 'string') {
        content += delta.content;
      }

      if (Array.isArray(delta.tool_calls)) {
        for (let i = 0; i < delta.tool_calls.length; i++) {
          const tc = delta.tool_calls[i];
          const idx = typeof tc.index === 'number' ? tc.index : i;
          if (!toolCallsMap.has(idx)) {
            toolCallsMap.set(idx, {
              id: tc.id || '',
              type: tc.type || 'function',
              function: {
                name: tc.function?.name || '',
                arguments: tc.function?.arguments || ''
              }
            });
          } else {
            const existing = toolCallsMap.get(idx);
            if (tc.id) existing.id = tc.id;
            if (tc.type) existing.type = tc.type;
            if (tc.function?.name && !existing.function.name) {
              existing.function.name = tc.function.name;
            }
            if (tc.function?.arguments) {
              existing.function.arguments += tc.function.arguments;
            }
          }
        }
      }
    };

    try {
      while (!doneReceived) {
        resetInactivityTimer();
        const { value, done } = await reader.read();
        if (done) break;
        resetInactivityTimer();
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          processLine(line);
          if (doneReceived) break;
        }
      }

      if (!doneReceived && buffer.trim()) {
        processLine(buffer);
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Ignora se já liberado
      }
    }

    const toolCalls = Array.from(toolCallsMap.values());
    const trimmedContent = content.trim();
    if (!trimmedContent && toolCalls.length === 0) {
      throw new Error('Resposta vazia recebida do Gateway de IA.');
    }

    return {
      message: {
        role: 'assistant',
        content: trimmedContent,
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {})
      },
      model,
      usage
    };
  }

  async _requestGatewayOnce(endpoint, apiKey, payload) {
    const controller = new AbortController();
    const unregisterAbort = inputControlService.registerAbortController(controller);
    let inactivityTimer = null;
    let timedOut = false;

    const resetInactivityTimer = () => {
      if (inactivityTimer) clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, this.inactivityTimeoutMs);
    };

    try {
      resetInactivityTimer();
      const response = await this.fetchFn(endpoint, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json; charset=utf-8',
          'Accept': 'text/event-stream, application/json; charset=utf-8'
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });

      const contentType = response.headers?.get?.('content-type') || '';

      if (!response.ok) {
        resetInactivityTimer();
        const errBody = await response.text();
        const friendlyMessage = formatGatewayHttpError(response.status, contentType, errBody);
        const httpErr = new Error(friendlyMessage);
        httpErr.status = response.status;
        if (RETRYABLE_HTTP_STATUSES.has(response.status)) {
          httpErr.isRetryableGatewayError = true;
        }
        throw httpErr;
      }

      // Fallback defensivo caso o servidor responda HTML mesmo com 200 OK
      if (isHtmlResponse(contentType, '')) {
        const htmlBody = await response.text();
        throw new Error(formatGatewayHttpError(response.status, contentType, htmlBody));
      }

      // Compatibilidade caso o gateway responda JSON completo em vez de SSE
      if (contentType.includes('application/json')) {
        resetInactivityTimer();
        const textBody = await response.text();
        if (isHtmlResponse(contentType, textBody)) {
          throw new Error(formatGatewayHttpError(response.status, contentType, textBody));
        }
        const resData = JSON.parse(textBody);
        const choice = resData.choices?.[0];
        if (!choice?.message) {
          throw new Error('Resposta vazia recebida do Gateway de IA.');
        }
        return {
          message: choice.message,
          model: resData.model,
          usage: resData.usage
        };
      }

      return await this._readSseStream(response, resetInactivityTimer);
    } catch (err) {
      if (timedOut) {
        const timeoutErr = new Error('Tempo limite de inatividade excedido ao aguardar resposta do Gateway de IA.');
        timeoutErr.isInactivityTimeout = true;
        timeoutErr.status = 504;
        throw timeoutErr;
      }
      throw err;
    } finally {
      unregisterAbort();
      if (inactivityTimer) clearTimeout(inactivityTimer);
    }
  }

  async _requestGatewayWithRetry(endpoint, apiKey, payload) {
    let attempt = 0;
    while (true) {
      try {
        return await this._requestGatewayOnce(endpoint, apiKey, payload);
      } catch (err) {
        if (attempt < MAX_TRANSIENT_RETRIES && isRetryableNetworkError(err)) {
          attempt++;
          console.warn(`[AiAgentService] Falha transitória no Gateway (${err.status || err.code || err.message}). Tentando novamente em ${this.retryDelayMs}ms...`);
          await delay(this.retryDelayMs);
          continue;
        }
        throw err;
      }
    }
  }

  async chat({ messages, _resumeContext = null }) {
    const config = aiConfigService.getConfig();

    if (!config.apiKey) {
      throw new Error('Chave de API do Doce LLM Gateway não configurada. Acesse as configurações da IA e informe seu Bearer Token.');
    }

    const gatewayUrl = (config.gatewayUrl || 'http://localhost:3000').replace(/\/+$/, '');
    const endpoint = `${gatewayUrl}/api/v1/chat/completions`;

    // Detecta intenção de confirmação de elevação de administrador
    const lastUserMsg = [...messages].reverse().find(m => m.role === 'user');
    const userText = lastUserMsg?.content || '';
    const elevationIntent = /(?:confirmo|confirmar|confirmado|elevar|eleva(?:ção)?|tornar|definir).*(?:admin|administrador|admin_elevated)/i.test(userText) ||
      /(?:admin|administrador|admin_elevated).*(?:true|confirmo|confirmar|ativar|verdadeiro)/i.test(userText);

    if (elevationIntent) {
      adminElevationService.confirmElevation();
    }

    const isElevated = adminElevationService.isElevated();
    const guiEnabled = inputControlService.isEnabled();
    const dynamicInstruction = `${SYSTEM_PROMPT}\n\n[STATUS ATUAL DE PRIVILÉGIOS NO SISTEMA]:
- Privilégios de Administrador (admin_elevated): ${isElevated ? 'true (CONFIRMADO E ATIVO COM CONTROLE TOTAL)' : 'false (NÃO ELEVADO)'}
- Controle de Mouse/Teclado (GUI): ${guiEnabled ? 'ON (CONTROLE TOTAL ATIVO — sempre chame get_screen_elements antes de clicar para obter coordenadas (x, y) e window_rect exatos. Para desenhar, riscar ou arrastar em aplicativos como Paint/Paint.NET, utilize obrigatoriamente mouse_drag com uma lista de pontos {x, y} dentro da área útil da tela; nunca afirme que desenhou sem ter executado mouse_drag com sucesso)' : 'OFF (SOMENTE COMANDOS — você NÃO tem acesso a mouse/teclado; use apenas execute_command e ferramentas de sistema)'}
${isElevated ? 'Atenção: Os privilégios de Administrador JÁ FORAM confirmados e ativados. Se o usuário perguntar ou solicitar o status, confirme com entusiasmo e certeza técnica que admin_elevated agora é true e você está pronto para operações avançadas.' : ''}`;

    // Constrói lista de mensagens garantindo formato estritamente compatível com o Doce LLM Gateway
    const fullMessages = sanitizeGatewayMessages(messages);
    if (fullMessages.length === 0) {
      throw new Error('Nenhuma mensagem válida foi enviada para o assistente.');
    }

    const tools = this.toolRegistry.getToolsDefinitions({ includeGuiControl: guiEnabled }).map(t => ({
      type: 'function',
      function: t
    }));

    const maxIterations = guiEnabled ? 10 : 5;
    let iterations = _resumeContext?.iterations || 0;
    const currentMessages = [...fullMessages];
    const executedCalls = new Set(_resumeContext?.executedCalls || []);
    const executedToolHistory = [...(_resumeContext?.executedToolHistory || [])];
    let lastActiveWindowTitle = _resumeContext?.lastActiveWindowTitle || '';
    let forceNoToolsNext = false;

    while (iterations < maxIterations) {
      iterations++;

      const sanitizedMessages = sanitizeGatewayMessages(currentMessages);
      const payload = {
        provider: config.provider || 'GEMINI',
        model: config.model || 'gemini-3.1-flash-lite',
        systemInstruction: dynamicInstruction,
        messages: sanitizedMessages,
        temperature: config.temperature ?? 0.2,
        stream: true,
        tools: tools,
        tool_choice: (forceNoToolsNext || iterations === maxIterations) ? 'none' : 'auto'
      };

      let gatewayResult;
      try {
        gatewayResult = await this._requestGatewayWithRetry(endpoint, config.apiKey, payload);
      } catch (gatewayErr) {
        if (executedToolHistory.some(isToolResultSuccess)) {
          console.warn(`[AiAgentService] Gateway falhou após execução bem-sucedida de ferramentas (${gatewayErr.message}). Retornando resumo local válido.`);
          return {
            reply: buildToolExecutionFallbackReply(executedToolHistory),
            model: config.model,
            fallbackFromTools: true
          };
        }
        throw gatewayErr;
      }

      const assistantMessage = gatewayResult?.message;

      if (!assistantMessage) {
        if (executedToolHistory.some(isToolResultSuccess)) {
          return {
            reply: buildToolExecutionFallbackReply(executedToolHistory),
            model: config.model,
            fallbackFromTools: true
          };
        }
        throw new Error('Resposta vazia recebida do Gateway de IA.');
      }

      // Se a IA solicitou chamadas de ferramentas (Tool Calling)
      if (assistantMessage.tool_calls && assistantMessage.tool_calls.length > 0) {
        const executedNames = [];
        const toolResults = [];
        let repeatedCall = false;

        for (let i = 0; i < assistantMessage.tool_calls.length; i++) {
          const toolCall = assistantMessage.tool_calls[i];
          const fnName = toolCall.function?.name;
          let fnArgs = {};
          try {
            fnArgs = JSON.parse(toolCall.function?.arguments || '{}');
          } catch (e) {
            console.warn('[AiAgentService] Falha ao fazer parse de argumentos da ferramenta:', e.message);
          }

          const callSig = `${fnName}:${JSON.stringify(fnArgs)}`;
          if (executedCalls.has(callSig)) {
            repeatedCall = true;
          }
          executedCalls.add(callSig);
          executedNames.push(fnName);

          console.log(`[AiAgentService] Executando tool: ${fnName}`, fnArgs);
          const toolResult = await this.toolRegistry.executeTool(fnName, fnArgs, {
            activeWindowTitle: lastActiveWindowTitle
          });

          if (fnName === 'get_screen_elements' && toolResult?.active_window) {
            lastActiveWindowTitle = String(toolResult.active_window);
          }

          if (toolResult && toolResult.__requiresApproval) {
            const approvalId = inputControlService.createPendingApproval({
              toolName: fnName,
              args: fnArgs,
              riskReason: toolResult.riskReason,
              targetDescription: toolResult.targetDescription,
              targetWindow: toolResult.targetWindow,
              assistantNote: (assistantMessage.content && assistantMessage.content.trim())
                ? assistantMessage.content.trim()
                : `Solicitando autorização para ${executedNames.join(', ')}.`,
              executedNames,
              toolResults,
              currentMessages: [...currentMessages],
              executedToolHistory: [...executedToolHistory],
              executedCalls: Array.from(executedCalls),
              lastActiveWindowTitle,
              iterations
            });

            return {
              pendingApproval: {
                approvalId,
                tool: fnName,
                riskReason: toolResult.riskReason,
                targetDescription: toolResult.targetDescription,
                targetWindow: toolResult.targetWindow
              },
              model: gatewayResult.model || config.model
            };
          }

          executedToolHistory.push({
            name: fnName,
            args: fnArgs,
            result: toolResult,
            ok: isToolResultSuccess(toolResult)
          });
          toolResults.push(`### Ferramenta: ${fnName}\n${JSON.stringify(toolResult, null, 2)}`);
        }

        // O Doce LLM Gateway aceita apenas { role: 'user'|'assistant'|'system'|'model', content: string (>=1 char) }
        const assistantNote = (assistantMessage.content && assistantMessage.content.trim())
          ? assistantMessage.content.trim()
          : `Executando ferramenta(s) de diagnóstico/manutenção: ${executedNames.join(', ')}.`;

        currentMessages.push({
          role: 'assistant',
          content: assistantNote
        });

        currentMessages.push({
          role: 'user',
          content: `[RESULTADO REAL DAS FERRAMENTAS EXECUTADAS NA MÁQUINA]:\n\n${toolResults.join('\n\n')}\n\nCom base exclusivamente nos dados reais acima, forneça a resposta técnica final ao usuário em Português do Brasil.`
        });

        if (repeatedCall) {
          forceNoToolsNext = true;
        }
        continue;
      }

      // Se não há tool calls, verifica se a IA apenas anunciou que "vai executar" sem ter chamado ferramenta
      const finalContent = typeof assistantMessage.content === 'string' ? assistantMessage.content.trim() : '';
      if (
        executedToolHistory.length === 0 &&
        iterations < 4 &&
        !forceNoToolsNext &&
        looksLikeUnfulfilledExecutionPromise(finalContent)
      ) {
        currentMessages.push({
          role: 'assistant',
          content: finalContent
        });
        currentMessages.push({
          role: 'user',
          content: '[INSTRUÇÃO OBRIGATÓRIA]: Não anuncie que vai executar. Execute imediatamente a ferramenta necessária agora e só responda ao usuário após a execução, ou informe diretamente caso tenha dúvida ou caso não seja possível realizar a ação.'
        });
        continue;
      }

      return {
        reply: finalContent || (executedToolHistory.some(isToolResultSuccess)
          ? buildToolExecutionFallbackReply(executedToolHistory)
          : 'Ação concluída com sucesso.'),
        model: gatewayResult.model || config.model,
        usage: gatewayResult.usage
      };
    }

    return {
      reply: executedToolHistory.some(isToolResultSuccess)
        ? buildToolExecutionFallbackReply(executedToolHistory)
        : 'Atingido limite de iterações de ferramentas com o sistema operacional.',
      model: config.model
    };
  }

  async resolveGuiApproval(approvalId, approved) {
    const entry = inputControlService.consumePendingApproval(approvalId);
    if (!entry) {
      throw new Error('Solicitação de autorização não encontrada ou já processada.');
    }

    let actionResult;
    if (approved) {
      actionResult = await this.toolRegistry.executeTool(entry.toolName, entry.args, {
        bypassRiskCheck: true,
        activeWindowTitle: entry.lastActiveWindowTitle
      });
    } else {
      actionResult = {
        success: false,
        cancelled_by_user: true,
        message: 'Ação recusada pelo usuário na modal de confirmação de segurança.'
      };
    }

    entry.executedToolHistory.push({
      name: entry.toolName,
      args: entry.args,
      result: actionResult,
      ok: isToolResultSuccess(actionResult)
    });
    entry.toolResults.push(`### Ferramenta: ${entry.toolName}\n${JSON.stringify(actionResult, null, 2)}`);

    entry.currentMessages.push({
      role: 'assistant',
      content: entry.assistantNote
    });

    entry.currentMessages.push({
      role: 'user',
      content: `[RESULTADO REAL DAS FERRAMENTAS EXECUTADAS NA MÁQUINA]:\n\n${entry.toolResults.join('\n\n')}\n\n${approved ? 'O usuário ACEITOU e autorizou a ação.' : 'O usuário RECUSOU a ação de risco. Respeite a recusa e informe ao usuário.'} Forneça a resposta final ao usuário em Português do Brasil.`
    });

    return await this.chat({
      messages: entry.currentMessages,
      _resumeContext: {
        iterations: entry.iterations,
        executedToolHistory: entry.executedToolHistory,
        executedCalls: entry.executedCalls,
        lastActiveWindowTitle: entry.lastActiveWindowTitle
      }
    });
  }

  async _fetchGatewayJson(url, apiKey) {
    const response = await this.fetchFn(url, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Accept': 'application/json; charset=utf-8'
      }
    });

    const contentType = response.headers?.get?.('content-type') || '';
    const textBody = await response.text();

    if (!response.ok) {
      const friendlyMessage = formatGatewayHttpError(response.status, contentType, textBody);
      const err = new Error(friendlyMessage);
      err.status = response.status;
      throw err;
    }

    if (isHtmlResponse(contentType, textBody)) {
      throw new Error(formatGatewayHttpError(response.status, contentType, textBody));
    }

    return JSON.parse(textBody);
  }

  async getChatHistory({ page = 1, limit = 20, search } = {}) {
    const config = aiConfigService.getConfig();
    if (!config.apiKey) {
      throw new Error('Chave de API do Doce LLM Gateway não configurada. Acesse as configurações da IA e informe seu Bearer Token.');
    }

    const gatewayUrl = (config.gatewayUrl || 'http://localhost:3000').replace(/\/+$/, '');
    const url = new URL(`${gatewayUrl}/api/v1/chat/history`);
    url.searchParams.set('page', String(Math.max(parseInt(page, 10) || 1, 1)));
    url.searchParams.set('limit', String(Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100)));
    url.searchParams.set('onlyApp', 'true');

    if (typeof search === 'string' && search.trim().length > 0) {
      url.searchParams.set('search', search.trim());
    }

    return await this._fetchGatewayJson(url.toString(), config.apiKey);
  }

  async getChatHistorySession(sessionId) {
    const cleanId = String(sessionId || '').trim();
    if (!cleanId) {
      throw new Error('Identificador da conversa (sessionId) inválido.');
    }

    const config = aiConfigService.getConfig();
    if (!config.apiKey) {
      throw new Error('Chave de API do Doce LLM Gateway não configurada. Acesse as configurações da IA e informe seu Bearer Token.');
    }

    const gatewayUrl = (config.gatewayUrl || 'http://localhost:3000').replace(/\/+$/, '');
    const endpoint = `${gatewayUrl}/api/v1/chat/history/${encodeURIComponent(cleanId)}`;
    return await this._fetchGatewayJson(endpoint, config.apiKey);
  }
}

module.exports = { AiAgentService };
