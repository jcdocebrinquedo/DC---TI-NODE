import { Component, OnInit, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { finalize } from 'rxjs/operators';
import {
  SystemFeaturesService,
  NetworkDiagnostics,
  CrashReport,
  StressTestResult,
  PrinterItem,
  RemoteAccessIds
} from '../../core/services/system-features.service';
import { TabPreloaderService } from '../../core/services/tab-preloader.service';
import { BackgroundTasksService } from '../../core/services/background-tasks.service';
import { ConfirmDialogComponent } from '../../shared/components/confirm-dialog/confirm-dialog.component';
import { BrowserDownloadsComponent } from '../browser-downloads/browser-downloads.component';

type ToolkitTab = 'network' | 'printers' | 'crashes' | 'stress' | 'downloads' | 'runbooks';

@Component({
  selector: 'app-toolkit',
  standalone: true,
  imports: [CommonModule, FormsModule, MatIconModule, MatProgressSpinnerModule, MatProgressBarModule, MatDialogModule, BrowserDownloadsComponent],
  templateUrl: './toolkit.component.html',
  styleUrls: ['./toolkit.component.css']
})
export class ToolkitComponent implements OnInit {
  activeTab: ToolkitTab = 'network';

  // Dados
  networkData: NetworkDiagnostics | null = null;
  networkError: string | null = null;
  crashData: CrashReport | null = null;
  stressResult: StressTestResult | null = null;

  // Impressoras
  printers: PrinterItem[] = [];
  remoteIds: RemoteAccessIds | null = null;

  // Runbooks guiados
  runbooks = [
    {
      title: 'Setup de Máquina Nova / Entrega ao Usuário',
      steps: [
        { label: 'Definir Hostname padrão corporativo', done: false },
        { label: 'Atualizar softwares essenciais via Winget', done: false },
        { label: 'Configurar impressoras de rede e página de teste', done: false },
        { label: 'Validar antivírus (Defender) e Firewall ativos', done: false }
      ]
    },
    {
      title: 'Diagnóstico de Lentidão Crônica',
      steps: [
        { label: 'Auditar saúde SMART do SSD/HDD e espaço livre', done: false },
        { label: 'Executar Limpeza Avançada (Temp, Navegadores, Teams)', done: false },
        { label: 'Desabilitar programas desnecessários no Boot', done: false },
        { label: 'Executar SFC / DISM e verificar temperaturas no Stress Test', done: false }
      ]
    }
  ];

  // Loadings
  loadingNetwork = false;
  loadingDhcp = false;
  loadingStaticIp = false;
  loadingCrashes = false;
  loadingStress = false;
  loadingPrinters = false;

  stressProgress = 0;
  private stressTimer: any = null;

  constructor(
    private featuresService: SystemFeaturesService,
    public preloader: TabPreloaderService,
    private tasks: BackgroundTasksService,
    private dialog: MatDialog,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.preloader.stateChanged$.subscribe(() => {
      if (this.activeTab === 'network' && !this.networkData) {
        const st = this.preloader.getState('tk:network');
        if (st.status === 'ready' && st.data) {
          this.networkData = st.data;
          this.networkError = null;
        } else if (st.status === 'error' && !this.loadingNetwork && !this.networkError) {
          this.carregarNetwork();
        }
      }
      this.cdr.detectChanges();
    });
    this.hydrateOrLoadTab('network');
  }

  isSubTabLoading(tab: ToolkitTab): boolean {
    if (tab === 'stress' || tab === 'downloads') return false;
    return this.preloader.isLoading(`tk:${tab}`);
  }

  getSubTabProgress(tab: ToolkitTab): number {
    return this.preloader.getProgress(`tk:${tab}`);
  }

  setTab(tab: ToolkitTab): void {
    if (tab !== this.activeTab && this.isSubTabLoading(tab)) return;
    this.activeTab = tab;
    this.hydrateOrLoadTab(tab);
    this.cdr.detectChanges();
  }

  private hydrateOrLoadTab(tab: ToolkitTab): void {
    if (tab === 'network' && !this.networkData) {
      const st = this.preloader.getState('tk:network');
      if (st.status === 'ready' && st.data) {
        this.networkData = st.data;
        this.networkError = null;
      } else if (st.status !== 'loading') {
        this.carregarNetwork();
      }
    }
    if (tab === 'printers' && this.printers.length === 0) {
      const c = this.preloader.getCachedData<PrinterItem[]>('tk:printers');
      if (c) this.printers = c; else this.carregarImpressoras();
    }
    if (tab === 'crashes' && !this.crashData) {
      const c = this.preloader.getCachedData<CrashReport>('tk:crashes');
      if (c) this.crashData = c; else this.carregarCrashes();
    }
    if (tab === 'runbooks' && !this.remoteIds) {
      const c = this.preloader.getCachedData<RemoteAccessIds>('tk:runbooks');
      if (c) this.remoteIds = c; else this.carregarRemoteIds();
    }
  }

  // --- NETWORK ---
  carregarNetwork(): void {
    this.loadingNetwork = true;
    this.networkError = null;
    this.cdr.detectChanges();
    this.featuresService.getNetworkDoctor()
      .pipe(finalize(() => { this.loadingNetwork = false; this.cdr.detectChanges(); }))
      .subscribe({
        next: (res) => {
          this.networkData = res.data;
          this.preloader.setReadyData('tk:network', res.data);
          this.cdr.detectChanges();
        },
        error: (err) => {
          this.networkError = err?.error?.error?.message || err?.message || 'Não foi possível executar os testes de rede.';
          this.cdr.detectChanges();
        }
      });
  }

  renovarDhcp(): void {
    this.loadingDhcp = true;
    this.cdr.detectChanges();
    this.featuresService.renewDhcp()
      .pipe(finalize(() => { this.loadingDhcp = false; this.cdr.detectChanges(); }))
      .subscribe({
        next: (res) => {
          this.dialog.open(ConfirmDialogComponent, {
            width: '420px',
            disableClose: true,
            data: { title: 'DHCP Renovado', message: res.data.message, type: 'success', hideCancel: true }
          });
          this.carregarNetwork();
        }
      });
  }

  fixarIpEstatico(): void {
    this.loadingStaticIp = true;
    this.cdr.detectChanges();
    this.featuresService.setStaticIp()
      .pipe(finalize(() => { this.loadingStaticIp = false; this.cdr.detectChanges(); }))
      .subscribe({
        next: (res) => {
          const d = res.data;
          this.dialog.open(ConfirmDialogComponent, {
            width: '460px',
            disableClose: true,
            data: {
              title: 'IP Estático Aplicado',
              message: `Configuração de rede fixada na interface <strong>${d.interface_alias}</strong>:<br><br>• <strong>IP:</strong> ${d.ip_address}<br>• <strong>Máscara:</strong> ${d.subnet_mask} (/${d.prefix_length})<br>• <strong>Gateway:</strong> ${d.gateway}<br>• <strong>DNS Primário:</strong> ${d.dns_servers?.[0] || '192.168.13.1'}<br>• <strong>DNS Secundário:</strong> ${d.dns_servers?.[1] || '8.8.8.8'}`,
              type: 'success',
              hideCancel: true
            }
          });
          this.carregarNetwork();
        },
        error: (err) => {
          this.dialog.open(ConfirmDialogComponent, {
            width: '440px',
            disableClose: true,
            data: {
              title: 'Erro ao Fixar IP Estático',
              message: err?.error?.error?.message || 'Não foi possível fixar o IP estático (requer privilégios de Administrador).',
              type: 'danger',
              hideCancel: true
            }
          });
        }
      });
  }

  // --- IMPRESSORAS ---
  carregarImpressoras(): void {
    this.loadingPrinters = true;
    this.cdr.detectChanges();
    this.featuresService.listPrinters()
      .pipe(finalize(() => { this.loadingPrinters = false; this.cdr.detectChanges(); }))
      .subscribe({
        next: (res) => { this.printers = res.data || []; this.cdr.detectChanges(); }
      });
  }

  limparFilaImpressora(p: PrinterItem): void {
    this.featuresService.clearPrinterQueue(p.name).subscribe({
      next: () => this.carregarImpressoras()
    });
  }

  definirImpressoraPadrao(p: PrinterItem): void {
    this.featuresService.setDefaultPrinter(p.name).subscribe({
      next: () => this.carregarImpressoras()
    });
  }

  imprimirPaginaTeste(p: PrinterItem): void {
    this.featuresService.printTestPage(p.name).subscribe({
      next: () => {
        this.dialog.open(ConfirmDialogComponent, {
          width: '380px',
          disableClose: true,
          data: { title: 'Página de Teste', message: `Página de teste enviada para <strong>${p.name}</strong>.`, type: 'success', hideCancel: true }
        });
      }
    });
  }

  // --- BSOD ---
  carregarCrashes(): void {
    this.loadingCrashes = true;
    this.cdr.detectChanges();
    this.featuresService.getCrashReports()
      .pipe(finalize(() => { this.loadingCrashes = false; this.cdr.detectChanges(); }))
      .subscribe({
        next: (res) => { this.crashData = res.data; this.cdr.detectChanges(); }
      });
  }

  // --- STRESS TEST ---
  executarStressTest(): void {
    this.loadingStress = true;
    this.stressResult = null;
    this.stressProgress = 0;
    this.tasks.startTask('toolkit:stress', 'toolkit', 'Stress Test de CPU', 0);
    if (this.stressTimer) clearInterval(this.stressTimer);
    this.stressTimer = setInterval(() => {
      if (this.stressProgress < 95) {
        this.stressProgress = Math.min(95, this.stressProgress + 5);
        this.tasks.updateTask('toolkit:stress', this.stressProgress);
        this.cdr.detectChanges();
      }
    }, 500);
    this.cdr.detectChanges();
    this.featuresService.runStressTest(10)
      .pipe(finalize(() => {
        if (this.stressTimer) { clearInterval(this.stressTimer); this.stressTimer = null; }
        this.stressProgress = 100;
        this.loadingStress = false;
        this.tasks.endTask('toolkit:stress');
        this.cdr.detectChanges();
      }))
      .subscribe({
        next: (res) => { this.stressResult = res.data; this.cdr.detectChanges(); }
      });
  }

  pararStressTest(): void {
    this.featuresService.stopStressTest().subscribe({
      next: () => {
        if (this.stressTimer) { clearInterval(this.stressTimer); this.stressTimer = null; }
        this.loadingStress = false;
        this.tasks.endTask('toolkit:stress');
        this.cdr.detectChanges();
      }
    });
  }

  // --- RUNBOOKS & ATALHOS ---
  carregarRemoteIds(): void {
    this.featuresService.getRemoteIds().subscribe({
      next: (res) => { this.remoteIds = res.data; this.cdr.detectChanges(); }
    });
  }

  abrirFerramentaNativa(tool: string): void {
    this.featuresService.openNativeTool(tool).subscribe();
  }

  marcarPassoRunbook(step: { label: string; done: boolean }): void {
    step.done = !step.done;
    if (step.done) {
      this.featuresService.logSessionAction(`Checklist executado: ${step.label}`).subscribe();
    }
    this.cdr.detectChanges();
  }
}
