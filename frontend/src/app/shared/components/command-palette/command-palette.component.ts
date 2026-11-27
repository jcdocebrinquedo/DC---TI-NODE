import { Component, EventEmitter, HostListener, Input, Output, ViewChild, ElementRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';
import { ToastService } from '../../services/toast.service';
import { AiService } from '../../../features/ai-assistant/ai.service';

export interface PaletteCommand {
  id: string;
  label: string;
  category: string;
  icon: string;
  keywords: string;
  action: () => void;
}

@Component({
  selector: 'app-command-palette',
  standalone: true,
  imports: [CommonModule, FormsModule, MatIconModule],
  template: `
    <div class="palette-backdrop" *ngIf="open" (click)="close()">
      <div class="palette-shell" (click)="$event.stopPropagation()" role="dialog" aria-modal="true" aria-label="Paleta de Comandos">
        <div class="palette-search-row">
          <mat-icon class="palette-search-icon">search</mat-icon>
          <input #searchInput type="text" [(ngModel)]="query" (ngModelChange)="onQueryChange()"
            (keydown)="onKeyDown($event)"
            placeholder="Digite para navegar, abrir terminal, alternar tema..."
            class="palette-input" autocomplete="off" />
          <kbd class="palette-kbd">ESC</kbd>
        </div>

        <div class="palette-list" *ngIf="filtered.length > 0">
          <button type="button" *ngFor="let item of filtered; let i = index"
            class="palette-item" [class.selected]="i === selectedIndex"
            (mouseenter)="selectedIndex = i" (click)="execute(item)">
            <mat-icon class="palette-item-icon">{{ item.icon }}</mat-icon>
            <div class="palette-item-text">
              <span class="palette-item-label">{{ item.label }}</span>
              <span class="palette-item-cat">{{ item.category }}</span>
            </div>
            <mat-icon class="palette-enter-icon" *ngIf="i === selectedIndex">keyboard_return</mat-icon>
          </button>
        </div>

        <div class="palette-empty" *ngIf="filtered.length === 0">
          <mat-icon>search_off</mat-icon>
          <span>Nenhum comando encontrado para "{{ query }}".</span>
        </div>
      </div>
    </div>
  `,
  styles: [`
    .palette-backdrop {
      position: fixed;
      inset: 0;
      z-index: 2200;
      background: rgba(9, 13, 22, 0.56);
      backdrop-filter: blur(4px);
      display: flex;
      align-items: flex-start;
      justify-content: center;
      padding: 10vh 16px 24px;
    }
    .palette-shell {
      width: 100%;
      max-width: 560px;
      background: var(--color-surface);
      border: 1px solid var(--color-border);
      border-radius: 14px;
      box-shadow: var(--shadow-modal);
      overflow: hidden;
      animation: paletteIn 0.16s cubic-bezier(0.16, 1, 0.3, 1);
    }
    @keyframes paletteIn {
      from { opacity: 0; transform: translateY(-8px) scale(0.98); }
      to { opacity: 1; transform: translateY(0) scale(1); }
    }
    .palette-search-row {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 12px 16px;
      border-bottom: 1px solid var(--color-border);
    }
    .palette-search-icon {
      color: var(--color-text-muted);
      font-size: 20px;
      width: 20px;
      height: 20px;
    }
    .palette-input {
      flex: 1;
      border: none !important;
      outline: none !important;
      background: transparent !important;
      color: var(--color-text-main);
      font-size: 14px;
      font-weight: 500;
    }
    .palette-kbd {
      font-size: 10.5px;
      font-weight: 700;
      padding: 3px 7px;
      border-radius: 5px;
      background: var(--color-surface-subtle);
      color: var(--color-text-muted);
      border: 1px solid var(--color-border);
    }
    .palette-list {
      max-height: 360px;
      overflow-y: auto;
      padding: 8px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .palette-item {
      width: 100%;
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 10px 12px;
      border: none;
      border-radius: 8px;
      background: transparent;
      color: var(--color-text-main);
      text-align: left;
      cursor: pointer;
      transition: background 0.12s ease;
    }
    .palette-item.selected {
      background: var(--color-primary-soft);
      color: var(--color-primary);
    }
    .palette-item-icon {
      font-size: 18px;
      width: 18px;
      height: 18px;
      color: var(--color-text-muted);
    }
    .palette-item.selected .palette-item-icon {
      color: var(--color-primary);
    }
    .palette-item-text {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .palette-item-label {
      font-size: 13.5px;
      font-weight: 600;
    }
    .palette-item-cat {
      font-size: 11px;
      color: var(--color-text-muted);
    }
    .palette-enter-icon {
      font-size: 16px;
      width: 16px;
      height: 16px;
    }
    .palette-empty {
      padding: 32px 16px;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
      color: var(--color-text-muted);
      font-size: 13px;
    }
  `]
})
export class CommandPaletteComponent {
  @ViewChild('searchInput') searchInput?: ElementRef<HTMLInputElement>;
  @Input() open = false;
  @Output() openChange = new EventEmitter<boolean>();

  query = '';
  selectedIndex = 0;

  private readonly commands: PaletteCommand[] = [
    { id: 'nav-dashboard', label: 'Ir para Visão Geral & Score', category: 'Navegação', icon: 'speed', keywords: 'dashboard visao geral score', action: () => this.router.navigate(['/dashboard']) },
    { id: 'nav-ai', label: 'Ir para Suporte IA (MCP)', category: 'Navegação', icon: 'smart_toy', keywords: 'ia assistente mcp chat', action: () => this.router.navigate(['/ai-assistant']) },
    { id: 'nav-terminal-ps', label: 'Abrir PowerShell Integrado (Admin)', category: 'Terminal', icon: 'code', keywords: 'powershell terminal admin console', action: () => this.router.navigate(['/terminal'], { queryParams: { shell: 'powershell' } }) },
    { id: 'nav-terminal-cmd', label: 'Abrir CMD Integrado (Admin)', category: 'Terminal', icon: 'terminal', keywords: 'cmd prompt terminal admin console', action: () => this.router.navigate(['/terminal'], { queryParams: { shell: 'cmd' } }) },
    { id: 'nav-storage', label: 'Ir para Discos & NVMe (SMART)', category: 'Diagnóstico', icon: 'storage', keywords: 'disco ssd nvme smart', action: () => this.router.navigate(['/storage']) },
    { id: 'nav-cleanup', label: 'Ir para Limpeza Expressa', category: 'Manutenção', icon: 'cleaning_services', keywords: 'limpeza temp cache dns', action: () => this.router.navigate(['/cleanup']) },
    { id: 'nav-repair', label: 'Ir para Reparo do Sistema (SFC/DISM)', category: 'Manutenção', icon: 'handyman', keywords: 'reparo sfc dism spooler update', action: () => this.router.navigate(['/repair']) },
    { id: 'nav-inventory', label: 'Ir para Inventário & Softwares (Winget/Boot/Backup/Krypto)', category: 'Diagnóstico', icon: 'inventory_2', keywords: 'inventario software winget boot backup krypto', action: () => this.router.navigate(['/inventory']) },
    { id: 'nav-toolkit', label: 'Ir para Otimização & Toolkit', category: 'Diagnóstico', icon: 'build', keywords: 'toolkit rede impressora bsod stress', action: () => this.router.navigate(['/toolkit']) },
    { id: 'nav-hostname', label: 'Ir para Hostname & DNS', category: 'Gestão', icon: 'badge', keywords: 'hostname nome computador dns', action: () => this.router.navigate(['/hostname']) },
    { id: 'nav-users', label: 'Ir para Usuários Locais', category: 'Gestão', icon: 'manage_accounts', keywords: 'usuarios contas admin', action: () => this.router.navigate(['/users']) },
    { id: 'nav-known-folders', label: 'Ir para Migração de Pastas de Usuário (Known Folders)', category: 'Gestão', icon: 'drive_file_move', keywords: 'migracao pastas known folders downloads desktop documentos imagens onedrive disco', action: () => this.router.navigate(['/known-folders']) },
    { id: 'nav-os', label: 'Ir para Ordem de Serviço (PDF)', category: 'Documentação', icon: 'description', keywords: 'ordem servico os pdf relatorio', action: () => this.router.navigate(['/service-order']) },
    { id: 'act-new-chat', label: 'Iniciar Nova Conversa com IA', category: 'Ação Rápida', icon: 'add_comment', keywords: 'nova conversa limpar chat ia', action: () => { this.aiService.resetConversation(); this.router.navigate(['/ai-assistant']); this.toast.info('Nova conversa iniciada'); } }
  ];

  filtered: PaletteCommand[] = [...this.commands];

  constructor(
    private router: Router,
    private toast: ToastService,
    private aiService: AiService
  ) {}

  @HostListener('window:keydown', ['$event'])
  handleGlobalKey(event: KeyboardEvent): void {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (this.open) {
        this.close();
      } else {
        this.openPalette();
      }
    }
  }

  openPalette(): void {
    this.open = true;
    this.openChange.emit(true);
    this.query = '';
    this.filtered = [...this.commands];
    this.selectedIndex = 0;
    setTimeout(() => this.searchInput?.nativeElement?.focus(), 0);
  }

  close(): void {
    this.open = false;
    this.openChange.emit(false);
  }

  onQueryChange(): void {
    const q = this.query.trim().toLowerCase();
    if (!q) {
      this.filtered = [...this.commands];
    } else {
      this.filtered = this.commands.filter(c =>
        c.label.toLowerCase().includes(q) ||
        c.category.toLowerCase().includes(q) ||
        c.keywords.toLowerCase().includes(q)
      );
    }
    this.selectedIndex = 0;
  }

  onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.close();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (this.filtered.length > 0) {
        this.selectedIndex = (this.selectedIndex + 1) % this.filtered.length;
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (this.filtered.length > 0) {
        this.selectedIndex = (this.selectedIndex - 1 + this.filtered.length) % this.filtered.length;
      }
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const item = this.filtered[this.selectedIndex];
      if (item) this.execute(item);
    }
  }

  execute(item: PaletteCommand): void {
    this.close();
    item.action();
  }
}
