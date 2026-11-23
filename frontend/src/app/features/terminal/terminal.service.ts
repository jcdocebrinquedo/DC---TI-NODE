import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, Subject } from 'rxjs';

export type TerminalShell = 'cmd' | 'powershell';

export interface TerminalTab {
  sessionId: string;
  title: string;
  shell: TerminalShell;
  cwd: string;
  elevated: boolean;
  closed: boolean;
  lines: Array<{ stream: 'stdout' | 'stderr' | 'system' | 'input'; text: string }>;
  commandHistory: string[];
  historyIndex: number;
  eventSource?: EventSource;
}

@Injectable({
  providedIn: 'root'
})
export class TerminalService {
  private readonly apiUrl = '/api/terminal';
  tabs: TerminalTab[] = [];
  activeTabId: string | null = null;
  readonly updated$ = new Subject<void>();

  private cmdCounter = 0;
  private psCounter = 0;

  constructor(private http: HttpClient) {}

  createSession(shell: TerminalShell, cwd?: string): Observable<{
    ok: boolean;
    data: { sessionId: string; shell: TerminalShell; cwd: string; elevated: boolean };
  }> {
    return this.http.post<{
      ok: boolean;
      data: { sessionId: string; shell: TerminalShell; cwd: string; elevated: boolean };
    }>(`${this.apiUrl}/sessions`, { shell, cwd });
  }

  openTab(shell: TerminalShell): void {
    this.createSession(shell).subscribe({
      next: (res) => {
        const info = res.data;
        const count = shell === 'cmd' ? ++this.cmdCounter : ++this.psCounter;
        const title = `${shell === 'cmd' ? 'CMD' : 'PowerShell'} #${count}`;

        const tab: TerminalTab = {
          sessionId: info.sessionId,
          title,
          shell: info.shell,
          cwd: info.cwd,
          elevated: info.elevated,
          closed: false,
          lines: [],
          commandHistory: [],
          historyIndex: -1
        };

        this.attachStream(tab);
        this.tabs.push(tab);
        this.activeTabId = tab.sessionId;
        this.updated$.next();
      }
    });
  }

  private attachStream(tab: TerminalTab): void {
    const es = new EventSource(`${this.apiUrl}/sessions/${encodeURIComponent(tab.sessionId)}/stream`);
    tab.eventSource = es;

    es.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data);
        if (parsed.type === 'output' && typeof parsed.data === 'string') {
          tab.lines.push({
            stream: parsed.stream || 'stdout',
            text: parsed.data
          });
          if (tab.lines.length > 1000) {
            tab.lines.splice(0, tab.lines.length - 1000);
          }
          this.updated$.next();
        } else if (parsed.type === 'exit') {
          tab.closed = true;
          if (parsed.data) {
            tab.lines.push({ stream: 'system', text: parsed.data });
          }
          es.close();
          this.updated$.next();
        }
      } catch {
        // Ignora chunk inválido
      }
    };

    es.onerror = () => {
      if (tab.closed) {
        es.close();
      }
    };
  }

  sendInput(tab: TerminalTab, command: string): void {
    const trimmed = command.trim();
    if (trimmed) {
      tab.commandHistory.unshift(trimmed);
      if (tab.commandHistory.length > 100) tab.commandHistory.pop();
    }
    tab.historyIndex = -1;

    this.http.post(`${this.apiUrl}/sessions/${encodeURIComponent(tab.sessionId)}/input`, {
      input: command
    }).subscribe();
  }

  clearTab(tab: TerminalTab): void {
    tab.lines = [];
    this.updated$.next();
  }

  closeTab(sessionId: string): void {
    const idx = this.tabs.findIndex(t => t.sessionId === sessionId);
    if (idx === -1) return;

    const [removed] = this.tabs.splice(idx, 1);
    removed.eventSource?.close();
    this.http.delete(`${this.apiUrl}/sessions/${encodeURIComponent(sessionId)}`).subscribe();

    if (this.activeTabId === sessionId) {
      this.activeTabId = this.tabs[idx]?.sessionId || this.tabs[idx - 1]?.sessionId || null;
    }
    this.updated$.next();
  }

  getActiveTab(): TerminalTab | null {
    if (!this.activeTabId) return null;
    return this.tabs.find(t => t.sessionId === this.activeTabId) || null;
  }
}
