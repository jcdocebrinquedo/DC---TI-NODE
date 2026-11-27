import { Component, OnInit, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { finalize } from 'rxjs';
import { DashboardService, FullDiagnosticReport, HelpDeskAgentStatus, SmartRecommendation } from './dashboard.service';
import { TabPreloaderService } from '../../core/services/tab-preloader.service';
import { ToastService } from '../../shared/services/toast.service';
import { ConfirmDialogComponent } from '../../shared/components/confirm-dialog/confirm-dialog.component';

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [CommonModule, MatIconModule, MatProgressSpinnerModule, MatProgressBarModule, MatDialogModule],
  templateUrl: './dashboard.component.html',
  styleUrls: ['./dashboard.component.css']
})
export class DashboardComponent implements OnInit {
  report: FullDiagnosticReport | null = null;
  loading = false;
  clearingLog = false;
  helpDeskAgentStatus: HelpDeskAgentStatus | null = null;
  checkingHelpDeskAgent = false;
  installingHelpDeskAgent = false;

  constructor(
    private dashboardService: DashboardService,
    private preloader: TabPreloaderService,
    private toast: ToastService,
    private dialog: MatDialog,
    private cdr: ChangeDetectorRef
  ) {}

  get hasClearableRecommendations(): boolean {
    return Boolean(this.report?.recommendations?.some(rec => !!rec.clearable_log));
  }

  ngOnInit(): void {
    this.verificarHelpDeskAgent(false);
    const cached = this.preloader.getCachedData<FullDiagnosticReport>('dashboard');
    if (cached) {
      this.report = cached;
      this.cdr.detectChanges();
    } else {
      this.carregarDiagnostico();
    }
  }

  verificarHelpDeskAgent(showToast = false): void {
    if (this.checkingHelpDeskAgent) return;

    this.checkingHelpDeskAgent = true;
    this.cdr.detectChanges();

    this.dashboardService.getHelpDeskAgentStatus()
      .pipe(finalize(() => {
        this.checkingHelpDeskAgent = false;
        this.cdr.detectChanges();
      }))
      .subscribe({
        next: (res) => {
          this.helpDeskAgentStatus = res.data;
          if (showToast) {
            if (res.data.is_active) {
              this.toast.success('HelpDesk ativo', 'O serviço HelpDesk.Agent.exe está ativo neste computador.');
            } else {
              this.toast.warning('HelpDesk inativo', 'O serviço HelpDesk.Agent.exe não foi detectado em execução.');
            }
          }
          this.cdr.detectChanges();
        },
        error: (err) => {
          console.error('Falha ao verificar HelpDesk.Agent.exe:', err);
          if (showToast) {
            this.toast.error('Erro na verificação', 'Não foi possível verificar o status do HelpDesk.Agent.exe.');
          }
          this.cdr.detectChanges();
        }
      });
  }

  instalarHelpDesk(): void {
    if (this.installingHelpDeskAgent) return;

    this.installingHelpDeskAgent = true;
    this.cdr.detectChanges();

    this.dashboardService.installHelpDeskAgent()
      .pipe(finalize(() => {
        this.installingHelpDeskAgent = false;
        this.cdr.detectChanges();
      }))
      .subscribe({
        next: () => {
          this.toast.success(
            'Instalador iniciado',
            'O HelpDesk.Installer.exe foi aberto a partir da rede. Conclua a instalação e clique em Verificar novamente.'
          );
          this.cdr.detectChanges();
        },
        error: (err) => {
          const msg = err?.error?.error || err?.message || 'Não foi possível abrir o HelpDesk.Installer.exe na rede.';
          this.dialog.open(ConfirmDialogComponent, {
            width: '440px',
            disableClose: true,
            data: {
              title: 'Erro ao Abrir Instalador do Help Desk',
              message: msg,
              type: 'danger',
              hideCancel: true,
              confirmText: 'Entendi'
            }
          });
          this.cdr.detectChanges();
        }
      });
  }

  carregarDiagnostico(): void {
    this.verificarHelpDeskAgent(false);
    this.loading = true;
    this.cdr.detectChanges();
    this.dashboardService.getFullDiagnostic()
      .pipe(finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      }))
      .subscribe({
        next: (res) => {
          this.report = res.data;
          this.preloader.setReadyData('dashboard', res.data);
          this.toast.success('Auditoria atualizada', `Score atual: ${res.data.machine_score}/100`);
          this.cdr.detectChanges();
        },
        error: (err) => {
          console.error('Falha ao coletar diagnóstico:', err);
          this.toast.error('Falha na auditoria', 'Não foi possível coletar os dados do sistema.');
          this.cdr.detectChanges();
        }
      });
  }

  limparRegistro(rec: SmartRecommendation): void {
    if (!rec.clearable_log || this.clearingLog || this.loading) return;

    const dialogRef = this.dialog.open(ConfirmDialogComponent, {
      width: '440px',
      disableClose: true,
      data: {
        title: 'Limpar Registro de Eventos',
        subtitle: rec.component,
        message: `Deseja limpar o registro de eventos do Windows (<strong>${rec.clearable_log}</strong>) neste computador?<br><br>Isso apagará o histórico de eventos anteriores para recomeçar a verificação de saúde do zero.`,
        confirmText: 'Limpar Registro',
        cancelText: 'Cancelar',
        type: 'warning'
      }
    });

    dialogRef.afterClosed().subscribe((confirmed) => {
      if (!confirmed || !rec.clearable_log) return;

      this.clearingLog = true;
      this.cdr.detectChanges();

      this.dashboardService.clearEventLog(rec.clearable_log)
        .pipe(finalize(() => {
          this.clearingLog = false;
          this.cdr.detectChanges();
        }))
        .subscribe({
          next: (res) => {
            this.report = res.data.report;
            this.preloader.setReadyData('dashboard', res.data.report);
            this.toast.success(
              'Registro limpo',
              `Histórico (${res.data.cleared_channel}) limpo. Novo score: ${res.data.report.machine_score}/100`
            );
            this.cdr.detectChanges();
          },
          error: (err) => {
            const msg = err?.error?.error || err?.message || 'Não foi possível limpar o registro de eventos do computador.';
            this.dialog.open(ConfirmDialogComponent, {
              width: '420px',
              disableClose: true,
              data: {
                title: 'Erro ao Limpar Registro',
                message: msg,
                type: 'danger',
                hideCancel: true,
                confirmText: 'Entendi'
              }
            });
            this.cdr.detectChanges();
          }
        });
    });
  }

  getScoreColor(score: number): string {
    if (score >= 90) return '#10b981';
    if (score >= 75) return '#3b82f6';
    if (score >= 50) return '#f59e0b';
    return '#ef4444';
  }

  getScoreDashOffset(score: number): number {
    const circumference = 2 * Math.PI * 42; // r = 42
    const clamped = Math.max(0, Math.min(100, Number(score) || 0));
    return circumference - (clamped / 100) * circumference;
  }
}

