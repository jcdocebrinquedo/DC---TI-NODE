import { Component, OnInit, AfterViewInit, ChangeDetectorRef, ViewChild, ElementRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { finalize } from 'rxjs';
import {
  AiService,
  AiConfig,
  ChatMessage,
  ChatResponse,
  GatewayHistorySessionSummary
} from './ai.service';
import { ToastService } from '../../shared/services/toast.service';
import { ConfirmDialogComponent } from '../../shared/components/confirm-dialog/confirm-dialog.component';

@Component({
  selector: 'app-ai-assistant',
  standalone: true,
  imports: [CommonModule, FormsModule, MatIconModule, MatProgressSpinnerModule, MatProgressBarModule, MatDialogModule],
  templateUrl: './ai-assistant.component.html',
  styleUrls: ['./ai-assistant.component.css']
})
export class AiAssistantComponent implements OnInit, AfterViewInit {
  @ViewChild('messagesContainer') messagesContainer?: ElementRef<HTMLDivElement>;

  config: AiConfig = {
    gatewayUrl: 'http://localhost:3000',
    apiKey: '',
    provider: 'GEMINI',
    model: 'gemini-2.5-flash',
    temperature: 0.2
  };

  showSettings = false;
  loadingConfig = false;
  adminElevated = false;
  loadingAdmin = false;
  inputControlEnabled = false;
  loadingInputControl = false;

  // Histórico (consultado diretamente no Doce LLM Gateway, sem persistência local)
  showHistory = false;
  loadingHistoryList = false;
  loadingHistoryDetail = false;
  historyError = '';
  historySearch = '';
  historyPage = 1;
  historyTotalPages = 1;
  historyTotal = 0;
  historySectorName = '';
  historySessions: GatewayHistorySessionSummary[] = [];
  selectedHistorySession: GatewayHistorySessionSummary | null = null;
  selectedHistoryMessages: ChatMessage[] = [];

  get messages(): ChatMessage[] {
    return this.aiService.activeMessages;
  }

  get userInput(): string {
    return this.aiService.activeUserInput;
  }
  set userInput(val: string) {
    this.aiService.activeUserInput = val;
  }

  get loading(): boolean {
    return this.aiService.activeLoading;
  }
  set loading(val: boolean) {
    this.aiService.activeLoading = val;
  }

  quickActions = [
    'Verifique o estado geral da máquina e saúde dos discos.',
    'Execute uma limpeza de arquivos temporários e esvazie o cache DNS.',
    'Verifique se há arquivos corrompidos no sistema operacional (SFC).',
    'O spooler de impressão está travado, pode reiniciar e corrigir?'
  ];

  constructor(
    private aiService: AiService,
    private toast: ToastService,
    private dialog: MatDialog,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.carregarConfig();
    this.verificarAdmin();
    this.verificarControleGui();
  }

  ngAfterViewInit(): void {
    this.scrollToBottom();
  }

  scrollToBottom(): void {
    setTimeout(() => {
      const el = this.messagesContainer?.nativeElement;
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
    }, 0);
  }

  novaConversa(): void {
    if (this.loading) return;
    this.aiService.resetConversation();
    this.showHistory = false;
    this.cdr.detectChanges();
    this.scrollToBottom();
  }

  abrirHistorico(): void {
    this.showHistory = true;
    this.selectedHistorySession = null;
    this.selectedHistoryMessages = [];
    this.historyPage = 1;
    this.carregarHistorico(1);
  }

  fecharHistorico(): void {
    this.showHistory = false;
    this.selectedHistorySession = null;
    this.selectedHistoryMessages = [];
    this.historyError = '';
  }

  carregarHistorico(page: number = 1): void {
    this.loadingHistoryList = true;
    this.historyError = '';
    this.historyPage = page;
    this.cdr.detectChanges();

    this.aiService.getHistory({
      page,
      limit: 20,
      onlyApp: true,
      search: this.historySearch
    })
      .pipe(finalize(() => { this.loadingHistoryList = false; this.cdr.detectChanges(); }))
      .subscribe({
        next: (res) => {
          const payload = res.data;
          this.historySessions = Array.isArray(payload?.data) ? payload.data : [];
          this.historySectorName = payload?.sectorName || '';
          this.historyTotal = payload?.pagination?.total ?? this.historySessions.length;
          this.historyTotalPages = payload?.pagination?.totalPages ?? 1;
          this.cdr.detectChanges();
        },
        error: (err) => {
          this.historyError = err.error?.error?.message || err.message || 'Falha ao consultar histórico no Gateway de IA.';
          this.historySessions = [];
          this.cdr.detectChanges();
        }
      });
  }

  abrirConversaHistorico(session: GatewayHistorySessionSummary): void {
    this.selectedHistorySession = session;
    this.selectedHistoryMessages = [];
    this.loadingHistoryDetail = true;
    this.historyError = '';
    this.cdr.detectChanges();

    this.aiService.getHistorySession(session.sessionId)
      .pipe(finalize(() => { this.loadingHistoryDetail = false; this.cdr.detectChanges(); }))
      .subscribe({
        next: (res) => {
          const rawMsgs = Array.isArray(res.data?.messages) ? res.data.messages : [];
          this.selectedHistoryMessages = rawMsgs
            .filter(m => m && typeof m.content === 'string' && m.content.trim().length > 0)
            .map(m => ({
              role: (m.role === 'model' ? 'assistant' : m.role) as ChatMessage['role'],
              content: m.content,
              timestamp: m.timestamp
            }));
          this.cdr.detectChanges();
        },
        error: (err) => {
          this.historyError = err.error?.error?.message || err.message || 'Falha ao carregar mensagens da conversa.';
          this.cdr.detectChanges();
        }
      });
  }

  voltarParaListaHistorico(): void {
    this.selectedHistorySession = null;
    this.selectedHistoryMessages = [];
    this.historyError = '';
    this.cdr.detectChanges();
  }

  puxarParaChat(): void {
    if (this.loading || this.selectedHistoryMessages.length === 0) return;
    this.aiService.setConversationMessages(this.selectedHistoryMessages);
    this.fecharHistorico();
    this.toast.success('Conversa carregada no chat', 'Você pode continuar a partir do contexto anterior.');
    this.cdr.detectChanges();
    this.scrollToBottom();
  }

  verificarAdmin(): void {
    this.aiService.getAdminStatus().subscribe({
      next: (res) => {
        this.adminElevated = Boolean(res.data?.elevated);
        this.cdr.detectChanges();
      }
    });
  }

  alternarAdmin(): void {
    if (this.loadingAdmin) return;
    this.loadingAdmin = true;
    this.cdr.detectChanges();

    this.aiService.toggleAdmin()
      .pipe(finalize(() => { this.loadingAdmin = false; this.cdr.detectChanges(); }))
      .subscribe({
        next: (res) => {
          this.adminElevated = Boolean(res.data?.elevated);
          this.messages.push({
            role: 'assistant',
            content: this.adminElevated
              ? '🛡️ **Privilégios de Administrador ativados com sucesso!** (`admin_elevated: true`)\n\nO sistema e as ferramentas de reparo do MCP agora operam com controle administrativo confirmado.'
              : 'ℹ️ **Privilégios de Administrador desativados.** (`admin_elevated: false`)\n\nO sistema agora está no modo de usuário padrão.'
          });
          this.cdr.detectChanges();
        }
      });
  }

  confirmarPrivilegiosAdmin(): void {
    this.alternarAdmin();
  }

  verificarControleGui(): void {
    this.aiService.getInputControlStatus().subscribe({
      next: (res) => {
        this.inputControlEnabled = Boolean(res.data?.enabled);
        this.cdr.detectChanges();
      }
    });
  }

  alternarControleGui(): void {
    if (this.loadingInputControl) return;

    if (!this.inputControlEnabled) {
      const ref = this.dialog.open(ConfirmDialogComponent, {
        width: '480px',
        disableClose: true,
        data: {
          title: 'Ativar Controle Total (Mouse & Teclado)',
          message: 'Ao ativar este modo, o Agente de IA poderá mover o mouse, clicar e digitar diretamente na interface do Windows.\n\nAções consideradas perigosas ainda exigirão sua confirmação em uma janela de alerta. Deseja ativar o controle de Mouse/Teclado?',
          type: 'warning',
          confirmText: 'Aceitar e Ativar (ON)',
          cancelText: 'Cancelar'
        }
      });

      ref.afterClosed().subscribe((accepted) => {
        if (!accepted) return;
        this.aplicarControleGui(true);
      });
      return;
    }

    this.aplicarControleGui(false);
  }

  private aplicarControleGui(enabled: boolean): void {
    this.loadingInputControl = true;
    this.cdr.detectChanges();

    this.aiService.setInputControl(enabled)
      .pipe(finalize(() => { this.loadingInputControl = false; this.cdr.detectChanges(); }))
      .subscribe({
        next: (res) => {
          this.inputControlEnabled = Boolean(res.data?.enabled);
          this.toast.info(
            this.inputControlEnabled ? 'Mouse/Teclado: ON' : 'Mouse/Teclado: OFF',
            this.inputControlEnabled
              ? 'Controle gráfico total ativado.'
              : 'Modo somente comandos restaurado.'
          );
          this.messages.push({
            role: 'assistant',
            content: this.inputControlEnabled
              ? '🖱️ **Controle de Mouse e Teclado ATIVADO (`ON`).**\n\nAgora posso interagir diretamente com janelas, cliques e digitação no Windows (ações de risco continuarão pedindo sua confirmação).'
              : '⌨️ **Controle de Mouse e Teclado DESATIVADO (`OFF`).**\n\nO agente voltou a operar **somente por comandos**.'
          });
          this.cdr.detectChanges();
          this.scrollToBottom();
        }
      });
  }

  pararExecucao(): void {
    if (!this.loading) return;
    this.aiService.abortActiveChat().subscribe({
      next: () => {
        this.loading = false;
        this.toast.warning('Execução interrompida', 'A solicitação atual da IA foi cancelada.');
        this.cdr.detectChanges();
      }
    });
  }

  carregarConfig(): void {
    this.aiService.getConfig().subscribe({
      next: (res) => {
        this.config = res.data;
        if (!this.config.apiKey) {
          this.showSettings = true;
        }
        this.cdr.detectChanges();
      }
    });
  }

  salvarConfig(): void {
    this.loadingConfig = true;
    this.cdr.detectChanges();
    this.aiService.saveConfig(this.config)
      .pipe(finalize(() => { this.loadingConfig = false; this.cdr.detectChanges(); }))
      .subscribe({
        next: (res) => {
          this.config = res.data;
          this.showSettings = false;
          this.toast.success('Configuração salva', 'Parâmetros do Gateway atualizados.');
          this.cdr.detectChanges();
        }
      });
  }

  enviarMensagem(texto?: string): void {
    const prompt = (texto || this.userInput).trim();
    if (!prompt || this.loading) return;

    this.messages.push({ role: 'user', content: prompt });
    this.userInput = '';
    this.loading = true;
    this.cdr.detectChanges();
    this.scrollToBottom();

    this.aiService.sendMessage(this.messages)
      .pipe(finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
        this.scrollToBottom();
      }))
      .subscribe({
        next: (res) => {
          this.tratarRespostaChat(res.data);
        },
        error: (err) => {
          const errMsg = err.error?.error?.message || err.message || 'Falha ao processar solicitação com o Gateway de IA.';
          this.messages.push({
            role: 'assistant',
            content: `⚠️ **Erro na Execução da IA:** ${errMsg}\n\nVerifique se o Doce LLM Gateway está em execução e se o seu Bearer Token está configurado no ícone de engrenagem acima.`
          });
          this.cdr.detectChanges();
          this.scrollToBottom();
        }
      });
  }

  private tratarRespostaChat(data: ChatResponse): void {
    if (data?.pendingApproval) {
      const p = data.pendingApproval;
      const ref = this.dialog.open(ConfirmDialogComponent, {
        width: '520px',
        disableClose: true,
        data: {
          title: 'Confirmação de Ação de Risco (Mouse / Teclado)',
          message: `O Agente solicitou uma ação gráfica que requer sua autorização:\n\n• Ação: ${p.targetDescription}\n• Janela: ${p.targetWindow}\n• Motivo do alerta: ${p.riskReason}\n\nDeseja aceitar e executar esta ação?`,
          type: 'warning',
          confirmText: 'Aceitar e Executar',
          cancelText: 'Recusar'
        }
      });

      ref.afterClosed().subscribe((approved) => {
        this.loading = true;
        this.cdr.detectChanges();

        this.aiService.resolveGuiApproval(p.approvalId, Boolean(approved))
          .pipe(finalize(() => {
            this.loading = false;
            this.cdr.detectChanges();
            this.scrollToBottom();
          }))
          .subscribe({
            next: (res) => {
              this.tratarRespostaChat(res.data);
            },
            error: (err) => {
              const errMsg = err.error?.error?.message || err.message || 'Falha ao processar decisão de aprovação.';
              this.messages.push({
                role: 'assistant',
                content: `⚠️ **Erro na Execução da IA:** ${errMsg}`
              });
              this.cdr.detectChanges();
              this.scrollToBottom();
            }
          });
      });
      return;
    }

    if (data?.reply) {
      this.messages.push({ role: 'assistant', content: data.reply });
      this.cdr.detectChanges();
      this.scrollToBottom();
    }
  }

  formatContent(content: string): string {
    const escaped = String(content || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    const codeBlocks: string[] = [];
    const withBlocks = escaped.replace(/```[\w-]*\n?([\s\S]*?)```/g, (_, code) => {
      const idx = codeBlocks.length;
      codeBlocks.push(`<pre class="md-code-block"><code>${code.trim()}</code></pre>`);
      return `__CODE_BLOCK_${idx}__`;
    });

    const formatted = withBlocks
      .replace(/^### (.+)$/gm, '<h4 class="md-h4">$1</h4>')
      .replace(/^## (.+)$/gm, '<h3 class="md-h3">$1</h3>')
      .replace(/^- (.+)$/gm, '<li class="md-li">$1</li>')
      .replace(/(<li class="md-li">.*<\/li>\n?)+/g, (m) => `<ul class="md-ul">${m.replace(/\n/g, '')}</ul>`)
      .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>')
      .replace(/\n/g, '<br>');

    return formatted.replace(/__CODE_BLOCK_(\d+)__/g, (_, idx) => codeBlocks[Number(idx)] || '');
  }
}

