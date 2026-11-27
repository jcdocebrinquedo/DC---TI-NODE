import { Component, OnInit, OnDestroy, AfterViewInit, ChangeDetectorRef, ViewChild, ElementRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';
import { Subscription } from 'rxjs';
import { TerminalService, TerminalShell, TerminalTab } from './terminal.service';
import { ToastService } from '../../shared/services/toast.service';

@Component({
  selector: 'app-terminal',
  standalone: true,
  imports: [CommonModule, FormsModule, MatIconModule],
  templateUrl: './terminal.component.html',
  styleUrls: ['./terminal.component.css']
})
export class TerminalComponent implements OnInit, AfterViewInit, OnDestroy {
  @ViewChild('outputViewport') outputViewport?: ElementRef<HTMLDivElement>;
  @ViewChild('cmdInput') cmdInput?: ElementRef<HTMLInputElement>;

  commandInput = '';
  quickCommands = [
    'ipconfig /all',
    'ipconfig /flushdns',
    'ping 8.8.8.8 -n 4',
    'whoami /priv',
    'systeminfo',
    'tasklist',
    'netstat -ano',
    'sfc /scannow',
    'DISM /Online /Cleanup-Image /CheckHealth',
    'gpupdate /force /wait:0'
  ];
  private sub?: Subscription;
  private querySub?: Subscription;

  constructor(
    public terminalService: TerminalService,
    private route: ActivatedRoute,
    private toast: ToastService,
    private cdr: ChangeDetectorRef
  ) {}

  get tabs(): TerminalTab[] {
    return this.terminalService.tabs;
  }

  get activeTab(): TerminalTab | null {
    return this.terminalService.getActiveTab();
  }

  ngOnInit(): void {
    this.sub = this.terminalService.updated$.subscribe(() => {
      this.cdr.detectChanges();
      this.scrollToBottom();
    });

    this.querySub = this.route.queryParams.subscribe((params) => {
      const requestedShell = params['shell'];
      if (requestedShell === 'cmd' || requestedShell === 'powershell') {
        const existing = this.tabs.find(t => t.shell === requestedShell && !t.closed);
        if (existing) {
          this.terminalService.activeTabId = existing.sessionId;
          this.cdr.detectChanges();
          this.scrollToBottom();
        } else {
          this.novaAba(requestedShell);
        }
      } else if (this.tabs.length === 0) {
        this.novaAba('powershell');
      }
    });
  }

  ngAfterViewInit(): void {
    this.scrollToBottom();
    this.focusInput();
  }

  ngOnDestroy(): void {
    this.sub?.unsubscribe();
    this.querySub?.unsubscribe();
  }

  novaAba(shell: TerminalShell): void {
    this.terminalService.openTab(shell);
    setTimeout(() => this.focusInput(), 80);
  }

  selecionarAba(sessionId: string): void {
    this.terminalService.activeTabId = sessionId;
    this.cdr.detectChanges();
    this.scrollToBottom();
    this.focusInput();
  }

  fecharAba(event: Event, sessionId: string): void {
    event.stopPropagation();
    this.terminalService.closeTab(sessionId);
    this.cdr.detectChanges();
  }

  executarComando(): void {
    const tab = this.activeTab;
    if (!tab || tab.closed) return;

    const cmd = this.commandInput;
    if (!cmd.trim()) return;
    this.commandInput = '';
    this.terminalService.sendInput(tab, cmd);
    this.scrollToBottom();
    this.focusInput();
  }

  onKeyDown(event: KeyboardEvent): void {
    const tab = this.activeTab;
    if (!tab) return;

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (tab.commandHistory.length === 0) return;
      const nextIdx = Math.min(tab.historyIndex + 1, tab.commandHistory.length - 1);
      tab.historyIndex = nextIdx;
      this.commandInput = tab.commandHistory[nextIdx] || '';
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (tab.historyIndex <= 0) {
        tab.historyIndex = -1;
        this.commandInput = '';
      } else {
        tab.historyIndex -= 1;
        this.commandInput = tab.commandHistory[tab.historyIndex] || '';
      }
    } else if (event.ctrlKey && event.key.toLowerCase() === 'l') {
      event.preventDefault();
      this.limparTela();
    }
  }

  limparTela(): void {
    const tab = this.activeTab;
    if (!tab) return;
    this.terminalService.clearTab(tab);
    this.focusInput();
  }

  executarAtalho(cmd: string): void {
    const tab = this.activeTab;
    if (!tab || tab.closed) return;
    this.terminalService.sendInput(tab, cmd);
    this.scrollToBottom();
    this.focusInput();
  }

  copiarSaida(): void {
    const tab = this.activeTab;
    if (!tab || !navigator.clipboard) return;
    const text = tab.lines.map(l => l.text).join('');
    navigator.clipboard.writeText(text).then(() => {
      this.toast.success('Saída copiada', `${tab.title} copiado para a área de transferência.`);
    });
  }

  focusInput(): void {
    setTimeout(() => {
      this.cmdInput?.nativeElement?.focus();
    }, 0);
  }

  scrollToBottom(): void {
    requestAnimationFrame(() => {
      const el = this.outputViewport?.nativeElement;
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
    });
  }
}
