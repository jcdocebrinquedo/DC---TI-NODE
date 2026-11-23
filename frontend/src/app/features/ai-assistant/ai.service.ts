import { Injectable } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';

export interface AiConfig {
  gatewayUrl: string;
  apiKey: string;
  provider: string;
  model: string;
  temperature: number;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'model' | 'tool';
  content: string;
  tool_call_id?: string;
  name?: string;
  timestamp?: string;
}

export interface PendingGuiApproval {
  approvalId: string;
  tool: string;
  riskReason: string;
  targetDescription: string;
  targetWindow: string;
}

export interface ChatResponse {
  reply?: string;
  usage?: any;
  messagesHistory?: ChatMessage[];
  pendingApproval?: PendingGuiApproval;
}

export interface GatewayHistorySessionSummary {
  sessionId: string;
  title: string;
  provider?: string;
  model?: string;
  sectorName?: string;
  applicationName?: string;
  messageCount?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface GatewayHistoryListResponse {
  success: boolean;
  sectorGroupId?: string;
  sectorName?: string;
  data: GatewayHistorySessionSummary[];
  pagination?: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface GatewayHistorySessionDetail {
  success: boolean;
  sessionId: string;
  sectorGroupId?: string;
  messages: Array<{
    role: 'user' | 'model' | 'assistant' | 'system';
    content: string;
    timestamp?: string;
  }>;
}

export const DEFAULT_WELCOME_MESSAGE: ChatMessage = {
  role: 'assistant',
  content: 'Olá! Sou o Assistente Autônomo de TI do DC-TI. Possuo acesso direto ao sistema para executar diagnósticos, limpezas, reparos e comandos no Windows conforme suas instruções.\n\nComo posso ajudar você na manutenção deste computador hoje?'
};

@Injectable({
  providedIn: 'root'
})
export class AiService {
  private readonly apiUrl = '/api/ai';

  // Estado da conversa mantido apenas em memória durante a sessão da aplicação (reseta ao fechar o app)
  activeMessages: ChatMessage[] = [{ ...DEFAULT_WELCOME_MESSAGE }];
  activeUserInput = '';
  activeLoading = false;

  constructor(private http: HttpClient) {}

  resetConversation(): void {
    this.activeMessages = [{ ...DEFAULT_WELCOME_MESSAGE }];
    this.activeUserInput = '';
  }

  setConversationMessages(messages: ChatMessage[]): void {
    const normalized = messages
      .filter(m => m && typeof m.content === 'string' && m.content.trim().length > 0)
      .map(m => ({
        role: (m.role === 'model' ? 'assistant' : m.role) as ChatMessage['role'],
        content: m.content,
        timestamp: m.timestamp
      }));

    this.activeMessages = normalized.length > 0 ? normalized : [{ ...DEFAULT_WELCOME_MESSAGE }];
    this.activeUserInput = '';
  }

  getHistory(options: { page?: number; limit?: number; onlyApp?: boolean; search?: string } = {}): Observable<{ ok: boolean; data: GatewayHistoryListResponse }> {
    let params = new HttpParams()
      .set('page', String(options.page ?? 1))
      .set('limit', String(options.limit ?? 20));

    if (options.onlyApp !== undefined) {
      params = params.set('onlyApp', String(options.onlyApp));
    }
    if (options.search && options.search.trim()) {
      params = params.set('search', options.search.trim());
    }

    return this.http.get<{ ok: boolean; data: GatewayHistoryListResponse }>(`${this.apiUrl}/history`, { params });
  }

  getHistorySession(sessionId: string): Observable<{ ok: boolean; data: GatewayHistorySessionDetail }> {
    return this.http.get<{ ok: boolean; data: GatewayHistorySessionDetail }>(
      `${this.apiUrl}/history/${encodeURIComponent(sessionId)}`
    );
  }

  getConfig(): Observable<{ ok: boolean; data: AiConfig }> {
    return this.http.get<{ ok: boolean; data: AiConfig }>(`${this.apiUrl}/config`);
  }

  saveConfig(config: Partial<AiConfig>): Observable<{ ok: boolean; data: AiConfig }> {
    return this.http.post<{ ok: boolean; data: AiConfig }>(`${this.apiUrl}/config`, config);
  }

  sendMessage(messages: ChatMessage[]): Observable<{ ok: boolean; data: ChatResponse }> {
    return this.http.post<{ ok: boolean; data: ChatResponse }>(`${this.apiUrl}/chat`, { messages });
  }

  getAdminStatus(): Observable<{ ok: boolean; data: { elevated: boolean; native_elevated: boolean; user_confirmed: boolean } }> {
    return this.http.get<{ ok: boolean; data: { elevated: boolean; native_elevated: boolean; user_confirmed: boolean } }>('/api/system/admin-check');
  }

  confirmAdmin(triggerWindowsUac: boolean = false): Observable<{ ok: boolean; data: { elevated: boolean; user_confirmed: boolean } }> {
    return this.http.post<{ ok: boolean; data: { elevated: boolean; user_confirmed: boolean } }>('/api/system/admin-confirm', { trigger_windows_uac: triggerWindowsUac });
  }

  toggleAdmin(): Observable<{ ok: boolean; data: { elevated: boolean; user_confirmed: boolean } }> {
    return this.http.post<{ ok: boolean; data: { elevated: boolean; user_confirmed: boolean } }>('/api/system/admin-toggle', {});
  }

  openTerminal(shell: 'cmd' | 'powershell', asAdmin: boolean = true, count: number = 1): Observable<{ ok: boolean; data: { success: boolean; shell: string; asAdmin: boolean; count: number; message: string } }> {
    return this.http.post<{ ok: boolean; data: { success: boolean; shell: string; asAdmin: boolean; count: number; message: string } }>(
      '/api/system/open-terminal',
      { shell, asAdmin, count }
    );
  }

  getInputControlStatus(): Observable<{ ok: boolean; data: { enabled: boolean } }> {
    return this.http.get<{ ok: boolean; data: { enabled: boolean } }>('/api/system/input-control-status');
  }

  setInputControl(enabled: boolean): Observable<{ ok: boolean; data: { enabled: boolean } }> {
    return this.http.post<{ ok: boolean; data: { enabled: boolean } }>('/api/system/input-control-set', { enabled });
  }

  abortActiveChat(): Observable<{ ok: boolean; data: { aborted: number } }> {
    return this.http.post<{ ok: boolean; data: { aborted: number } }>(`${this.apiUrl}/abort`, {});
  }

  resolveGuiApproval(approvalId: string, approved: boolean): Observable<{ ok: boolean; data: ChatResponse }> {
    return this.http.post<{ ok: boolean; data: ChatResponse }>(`${this.apiUrl}/gui-approval`, {
      approvalId,
      approved
    });
  }
}

