import { Component, OnInit, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { finalize } from 'rxjs/operators';
import {
  BrowserDownloadsService,
  BrowserDownloadsInspectResult,
  BrowserDownloadsExecutionResult,
  BrowserDriveInfo
} from './browser-downloads.service';
import { ConfirmDialogComponent } from '../../shared/components/confirm-dialog/confirm-dialog.component';
import { ToastService } from '../../shared/services/toast.service';

@Component({
  selector: 'app-browser-downloads',
  standalone: true,
  imports: [CommonModule, FormsModule, MatIconModule, MatProgressSpinnerModule, MatDialogModule],
  templateUrl: './browser-downloads.component.html',
  styleUrls: ['./browser-downloads.component.css']
})
export class BrowserDownloadsComponent implements OnInit {
  state: BrowserDownloadsInspectResult | null = null;
  executionResult: BrowserDownloadsExecutionResult | null = null;

  // Formulário
  targetPath = '';
  createDirectory = true;
  applyChromiumPolicies = true;
  updateFirefox = true;
  closeBrowsers = true;

  // Estados HTTP (Skill: Gerenciamento de Estado de Botões HTTP Angular)
  loadingInspect = false;
  loadingBrowse = false;
  loadingApply = false;
  loadingRestore = false;

  constructor(
    private browserDownloadsService: BrowserDownloadsService,
    private dialog: MatDialog,
    private toast: ToastService,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.carregarDiagnostico();
  }

  get isBusy(): boolean {
    return this.loadingApply || this.loadingRestore || this.loadingBrowse;
  }

  get selectedDrive(): BrowserDriveInfo | null {
    if (!this.state?.drives?.length) return null;
    const match = this.targetPath.trim().match(/^([A-Za-z]:)/);
    if (!match) return null;
    const letter = match[1].toUpperCase();
    return this.state.drives.find((d) => d.letter.toUpperCase() === letter) || null;
  }

  get secondaryDrives(): BrowserDriveInfo[] {
    return (this.state?.drives || []).filter((d) => !d.isSystem);
  }

  get appliedCount(): number {
    if (!this.executionResult?.appliedPolicies) return 0;
    return this.executionResult.appliedPolicies.filter((p) => p.applied || p.removed).length;
  }

  carregarDiagnostico(): void {
    this.loadingInspect = true;
    this.browserDownloadsService
      .inspect()
      .pipe(
        finalize(() => {
          this.loadingInspect = false;
          this.cdr.detectChanges();
        })
      )
      .subscribe({
        next: (res) => {
          this.state = res.data;
          if (!this.targetPath) {
            const secondary = (res.data.drives || []).find((d) => !d.isSystem);
            if (secondary) {
              this.targetPath = `${secondary.letter}\\Armazenamento\\Downloads`;
            } else {
              this.targetPath = res.data.targetPath || 'D:\\Armazenamento\\Downloads';
            }
          }
        },
        error: (err) => {
          const msg = err?.error?.error?.message || 'Falha ao inspecionar configurações de downloads dos navegadores.';
          this.toast.error(msg);
        }
      });
  }

  selecionarDriveRapido(drive: BrowserDriveInfo): void {
    this.targetPath = `${drive.letter}\\Armazenamento\\Downloads`;
  }

  procurarPasta(): void {
    this.loadingBrowse = true;
    this.browserDownloadsService
      .browseFolder(this.targetPath)
      .pipe(
        finalize(() => {
          this.loadingBrowse = false;
          this.cdr.detectChanges();
        })
      )
      .subscribe({
        next: (res) => {
          if (!res.data.cancelled && res.data.path) {
            this.targetPath = res.data.path;
          }
        },
        error: (err) => {
          const msg = err?.error?.error?.message || 'Não foi possível abrir o seletor de pastas.';
          this.toast.error(msg);
        }
      });
  }

  aplicarRedirecionamento(): void {
    const cleanTarget = this.targetPath.trim();
    if (!cleanTarget) {
      this.toast.warning('Informe o diretório de destino antes de aplicar.');
      return;
    }

    const running = this.state?.runningBrowsers || [];
    if (running.length > 0) {
      const names = running.map((r) => r.processName).join(', ');
      const dialogRef = this.dialog.open(ConfirmDialogComponent, {
        width: '480px',
        disableClose: true,
        data: {
          title: 'Fechar Navegadores Abertos?',
          subtitle: 'Aplicação do redirecionamento de downloads',
          message: `Os seguintes navegadores estão abertos: <strong>${names}</strong>.<br><br>Se permanecerem abertos, eles podem sobrescrever as configurações e manter os downloads em <code>C:</code>. Deseja <strong>confirmar o fechamento</strong> ou <strong>ignorar</strong> e mantê-los abertos?`,
          confirmText: 'Confirmar (Fechar Navegadores)',
          cancelText: 'Ignorar (Manter Abertos)',
          type: 'warning'
        }
      });

      dialogRef.afterClosed().subscribe((closeConfirmed: boolean) => {
        this.closeBrowsers = Boolean(closeConfirmed);
        this.executarApply(cleanTarget);
      });
      return;
    }

    this.executarApply(cleanTarget);
  }

  private executarApply(cleanTarget: string): void {
    this.loadingApply = true;
    this.executionResult = null;

    this.browserDownloadsService
      .apply({
        targetPath: cleanTarget,
        createDirectory: this.createDirectory,
        applyChromiumPolicies: this.applyChromiumPolicies,
        updateFirefox: this.updateFirefox,
        closeBrowsers: this.closeBrowsers
      })
      .pipe(
        finalize(() => {
          this.loadingApply = false;
          this.cdr.detectChanges();
        })
      )
      .subscribe({
        next: (res) => {
          this.executionResult = res.data;
          if (res.data.success) {
            this.toast.success(`Downloads redirecionados para ${res.data.targetPath}`);
          } else {
            this.toast.warning('Operação finalizada com alertas. Verifique o resumo abaixo.');
          }
          this.carregarDiagnostico();
        },
        error: (err) => {
          const msg = err?.error?.error?.message || 'Erro ao aplicar redirecionamento de downloads.';
          this.toast.error(msg);
        }
      });
  }

  restaurarPadrao(): void {
    const dialogRef = this.dialog.open(ConfirmDialogComponent, {
      width: '480px',
      disableClose: true,
      data: {
        title: 'Restaurar Padrão de Downloads',
        subtitle: 'Reverter políticas e perfis para %USERPROFILE%\\Downloads',
        message:
          'Esta ação removerá a chave <strong>DownloadDirectory</strong> do Registro (Chrome, Edge, Brave e Opera), limpará as diretivas do <code>user.js</code> do Mozilla Firefox e restaurará a pasta <strong>Downloads</strong> do Windows para <code>%USERPROFILE%\\Downloads</code>.<br><br>Deseja continuar?',
        confirmText: 'Sim, Restaurar Padrão',
        cancelText: 'Cancelar',
        type: 'warning',
        isDestructive: true
      }
    });

    dialogRef.afterClosed().subscribe((confirmed: boolean) => {
      if (!confirmed) return;

      this.loadingRestore = true;
      this.executionResult = null;

      this.browserDownloadsService
        .restore(this.closeBrowsers)
        .pipe(
          finalize(() => {
            this.loadingRestore = false;
            this.cdr.detectChanges();
          })
        )
        .subscribe({
          next: (res) => {
            this.executionResult = res.data;
            if (res.data.success) {
              this.toast.success('Configurações de downloads restauradas para o padrão do Windows.');
            } else {
              this.toast.warning('Restauração concluída com alertas.');
            }
            this.carregarDiagnostico();
          },
          error: (err) => {
            const msg = err?.error?.error?.message || 'Erro ao restaurar configurações padrão de downloads.';
            this.toast.error(msg);
          }
        });
    });
  }
}
