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
  StartupProgram,
  BackupEstimate,
  WingetPackage,
  SystemInventory,
  InstalledSoftwareItem,
  RevoScanMode,
  RevoScanResult,
  RevoCleanupResult,
  ProvisioningProfilesConfig,
  ProvisioningDepartment,
  ProvisioningRunResult
} from '../../core/services/system-features.service';
import { JobPollingService, JobLogEntry } from '../../core/services/job-polling.service';
import { TabPreloaderService } from '../../core/services/tab-preloader.service';
import { ConfirmDialogComponent } from '../../shared/components/confirm-dialog/confirm-dialog.component';
import { ToastService } from '../../shared/services/toast.service';

type InventoryTab = 'inventory' | 'provisioning' | 'winget' | 'startup' | 'backup' | 'krypto';

@Component({
  selector: 'app-inventory-softwares',
  standalone: true,
  imports: [CommonModule, FormsModule, MatIconModule, MatProgressSpinnerModule, MatProgressBarModule, MatDialogModule],
  templateUrl: './inventory-softwares.component.html',
  styleUrls: ['./inventory-softwares.component.css']
})
export class InventorySoftwaresComponent implements OnInit {
  activeTab: InventoryTab = 'inventory';

  // Inventário & Softwares
  inventoryData: SystemInventory | null = null;
  installedSoftware: InstalledSoftwareItem[] = [];
  softwareFilter = '';
  softwareSourceFilter: 'all' | 'win32' | 'msi' | 'uwp' = 'all';
  showSystemComponents = true;
  selectedSoftwareKeys = new Set<string>();
  uninstallingSoftware = false;

  // Assistente Revo Uninstaller (5 Fases)
  revoWizardOpen = false;
  revoStage: 'config' | 'scanning' | 'review' | 'cleaning' | 'done' = 'config';
  revoForcedMode = false;
  revoTarget: InstalledSoftwareItem | null = null;
  revoForcedName = '';
  revoForcedLocation = '';
  revoScanMode: RevoScanMode = 'moderate';
  revoCreateRestorePoint = true;
  revoBackupRegistry = true;
  revoUseRecycleBin = true;
  revoSkipBuiltin = false;
  revoProgress = 0;
  revoProgressMsg = '';
  revoLogs: JobLogEntry[] = [];
  revoError = '';
  revoScanResult: RevoScanResult | null = null;
  revoCleanupResult: RevoCleanupResult | null = null;

  // Winget
  wingetPackages: WingetPackage[] = [];
  wingetRawOutput = '';
  wingetActionMsg = '';
  wingetProgress = 0;
  wingetProgressMsg = '';
  wingetProgressEta = '';

  // Boot
  startupList: StartupProgram[] = [];

  // Backup (.tar)
  backupData: BackupEstimate | null = null;
  backupDestination = 'D:\\Backup_DC_TI';
  backupSelectedFolders: Record<string, boolean> = {
    desktop: true,
    documents: true,
    downloads: true,
    pictures: false,
    favorites: true,
    outlook: false
  };
  backupRunResult: any = null;
  backupProgress = 0;
  backupProgressMsg = '';
  backupProgressEta = '';

  // Krypto
  installingKrypto = false;
  kryptoMessage = '';
  kryptoError = '';
  readonly kryptoExePath = '\\\\192.168.13.10\\12-INFORMATICA\\01 - Programas\\T.I\\ATS-Sistemas\\instalador_completo\\Instalador_ATS_Completo.exe';

  // Implantação / Provisionamento de Perfis
  provConfig: ProvisioningProfilesConfig | null = null;
  provNetwork: { ok: boolean; share: string; error?: string } | null = null;
  provPadraoSelected: Record<string, boolean> = {};
  provDeptSelected = 'nenhum';
  provDeptItemsSelected: Record<string, boolean> = {};
  loadingProvProfiles = false;
  runningProvisioning = false;
  provProgress = 0;
  provProgressMsg = '';
  provLogs: JobLogEntry[] = [];
  provResult: ProvisioningRunResult | null = null;
  provError = '';

  // Loadings
  loadingInventory = false;
  loadingSoftware = false;
  loadingWinget = false;
  upgradingWingetId: string | null = null;
  loadingStartup = false;
  loadingBackup = false;
  loadingBackupRun = false;

  constructor(
    private featuresService: SystemFeaturesService,
    private jobPolling: JobPollingService,
    public preloader: TabPreloaderService,
    private toast: ToastService,
    private dialog: MatDialog,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.preloader.stateChanged$.subscribe(() => {
      this.hydrateOrLoadTab(this.activeTab);
      this.cdr.detectChanges();
    });
    this.hydrateOrLoadTab('inventory');
  }

  isSubTabLoading(tab: InventoryTab): boolean {
    if (tab === 'krypto' || tab === 'provisioning') return false;
    return this.preloader.isLoading(`tk:${tab}`);
  }

  getSubTabProgress(tab: InventoryTab): number {
    return this.preloader.getProgress(`tk:${tab}`);
  }

  setTab(tab: InventoryTab): void {
    if (tab !== this.activeTab && this.isSubTabLoading(tab)) return;
    this.activeTab = tab;
    this.hydrateOrLoadTab(tab);
    this.cdr.detectChanges();
  }

  private hydrateOrLoadTab(tab: InventoryTab): void {
    if (tab === 'inventory' && !this.inventoryData) {
      const c = this.preloader.getCachedData<{ first: SystemInventory; second: InstalledSoftwareItem[] }>('tk:inventory');
      if (c) {
        this.inventoryData = c.first;
        this.installedSoftware = c.second || [];
      } else if (!this.isSubTabLoading('inventory')) {
        this.carregarInventario();
        this.carregarSoftwaresInstalados();
      }
    }
    if (tab === 'provisioning' && !this.provConfig) {
      this.carregarPerfisProvisionamento();
    }
    if (tab === 'winget' && this.wingetPackages.length === 0 && !this.wingetRawOutput) {
      const c = this.preloader.getCachedData<{ packages: WingetPackage[]; output: string }>('tk:winget');
      if (c) {
        this.wingetPackages = c.packages || [];
        this.wingetRawOutput = c.output || '';
      } else if (!this.isSubTabLoading('winget')) {
        this.carregarWinget();
      }
    }
    if (tab === 'startup' && this.startupList.length === 0) {
      const c = this.preloader.getCachedData<StartupProgram[]>('tk:startup');
      if (c) this.startupList = c;
      else if (!this.isSubTabLoading('startup')) this.carregarStartup();
    }
    if (tab === 'backup' && !this.backupData) {
      const c = this.preloader.getCachedData<BackupEstimate>('tk:backup');
      if (c) this.backupData = c;
      else if (!this.isSubTabLoading('backup')) this.carregarBackup();
    }
  }

  // --- INVENTÁRIO & SOFTWARES ---
  carregarInventario(): void {
    this.loadingInventory = true;
    this.cdr.detectChanges();
    this.featuresService.getFullInventory()
      .pipe(finalize(() => { this.loadingInventory = false; this.cdr.detectChanges(); }))
      .subscribe({
        next: (res) => { this.inventoryData = res.data; this.cdr.detectChanges(); }
      });
  }

  carregarSoftwaresInstalados(): void {
    this.loadingSoftware = true;
    this.selectedSoftwareKeys.clear();
    this.cdr.detectChanges();
    this.featuresService.listInstalledSoftware()
      .pipe(finalize(() => { this.loadingSoftware = false; this.cdr.detectChanges(); }))
      .subscribe({
        next: (res) => { this.installedSoftware = res.data || []; this.cdr.detectChanges(); }
      });
  }

  softwareKey(app: InstalledSoftwareItem): string {
    return app.reg_key_path || `${app.name}::${app.version}`;
  }

  isSoftwareSelected(app: InstalledSoftwareItem): boolean {
    return this.selectedSoftwareKeys.has(this.softwareKey(app));
  }

  toggleSoftwareSelection(app: InstalledSoftwareItem): void {
    const key = this.softwareKey(app);
    if (this.selectedSoftwareKeys.has(key)) this.selectedSoftwareKeys.delete(key);
    else this.selectedSoftwareKeys.add(key);
    this.cdr.detectChanges();
  }

  get allFilteredSelected(): boolean {
    const list = this.filteredSoftware.filter(s => Boolean(s.uninstall_string));
    return list.length > 0 && list.every(s => this.selectedSoftwareKeys.has(this.softwareKey(s)));
  }

  toggleSelectAllFiltered(): void {
    const list = this.filteredSoftware.filter(s => Boolean(s.uninstall_string));
    if (this.allFilteredSelected) {
      list.forEach(s => this.selectedSoftwareKeys.delete(this.softwareKey(s)));
    } else {
      list.forEach(s => this.selectedSoftwareKeys.add(this.softwareKey(s)));
    }
    this.cdr.detectChanges();
  }

  get selectedSoftwareItems(): InstalledSoftwareItem[] {
    return this.installedSoftware.filter(s => this.selectedSoftwareKeys.has(this.softwareKey(s)));
  }

  get softwareCounts(): { all: number; win32: number; msi: number; uwp: number; system: number } {
    let win32 = 0;
    let msi = 0;
    let uwp = 0;
    let system = 0;
    for (const s of this.installedSoftware) {
      if (s.is_system_component) system++;
      const src = s.source || 'win32';
      if (src === 'msi') msi++;
      else if (src === 'uwp') uwp++;
      else win32++;
    }
    return { all: this.installedSoftware.length, win32, msi, uwp, system };
  }

  get filteredSoftware(): InstalledSoftwareItem[] {
    const q = this.softwareFilter.trim().toLowerCase();
    return this.installedSoftware.filter(s => {
      if (!this.showSystemComponents && s.is_system_component) {
        return false;
      }
      if (this.softwareSourceFilter !== 'all' && (s.source || 'win32') !== this.softwareSourceFilter) {
        return false;
      }
      if (!q) return true;
      return (
        (s.name || '').toLowerCase().includes(q) ||
        (s.publisher || '').toLowerCase().includes(q) ||
        (s.install_location || '').toLowerCase().includes(q)
      );
    });
  }

  abrirAssistenteRevo(app: InstalledSoftwareItem): void {
    this.revoWizardOpen = true;
    this.revoForcedMode = false;
    this.revoTarget = app;
    this.revoStage = 'config';
    this.revoScanMode = 'moderate';
    this.revoSkipBuiltin = !app.uninstall_string;
    this.revoProgress = 0;
    this.revoProgressMsg = '';
    this.revoLogs = [];
    this.revoError = '';
    this.revoScanResult = null;
    this.revoCleanupResult = null;
    this.cdr.detectChanges();
  }

  abrirDesinstalacaoForcada(): void {
    this.revoWizardOpen = true;
    this.revoForcedMode = true;
    this.revoTarget = null;
    this.revoForcedName = '';
    this.revoForcedLocation = '';
    this.revoStage = 'config';
    this.revoScanMode = 'advanced';
    this.revoSkipBuiltin = true;
    this.revoProgress = 0;
    this.revoProgressMsg = '';
    this.revoLogs = [];
    this.revoError = '';
    this.revoScanResult = null;
    this.revoCleanupResult = null;
    this.cdr.detectChanges();
  }

  fecharAssistenteRevo(): void {
    if (this.revoStage === 'scanning' || this.revoStage === 'cleaning') return;
    this.revoWizardOpen = false;
    this.cdr.detectChanges();
  }

  iniciarPipelineRevo(): void {
    const targetName = this.revoForcedMode ? this.revoForcedName.trim() : (this.revoTarget?.name || '');
    if (!targetName) {
      this.toast.warning('Nome obrigatório', 'Informe o nome exato do programa para varredura.');
      return;
    }

    this.revoStage = 'scanning';
    this.revoProgress = 4;
    this.revoProgressMsg = 'Iniciando pipeline de desinstalação (Fases 1–4)...';
    this.revoLogs = [];
    this.revoError = '';
    this.revoScanResult = null;
    this.revoCleanupResult = null;
    this.cdr.detectChanges();

    const payload = this.revoForcedMode
      ? {
          name: targetName,
          install_location: this.revoForcedLocation.trim(),
          scan_mode: this.revoScanMode,
          create_restore_point: this.revoCreateRestorePoint,
          skip_builtin: true
        }
      : {
          name: this.revoTarget!.name,
          publisher: this.revoTarget!.publisher,
          install_location: this.revoTarget!.install_location,
          reg_key_path: this.revoTarget!.reg_key_path,
          uninstall_string: this.revoTarget!.uninstall_string,
          quiet_uninstall: this.revoTarget!.quiet_uninstall,
          source: this.revoTarget!.source,
          package_full_name: this.revoTarget!.package_full_name,
          shared_location_apps: this.revoTarget!.shared_location_apps,
          scan_mode: this.revoScanMode,
          create_restore_point: this.revoCreateRestorePoint,
          skip_builtin: this.revoSkipBuiltin
        };

    this.featuresService.startRevoUninstall(payload).subscribe({
      next: (startRes) => {
        this.jobPolling.pollJob<RevoScanResult>(startRes.data.job_id, 700, 'inventory').subscribe({
          next: (job) => {
            this.revoProgress = job.progress;
            this.revoProgressMsg = job.message;
            this.revoLogs = job.logs || [];
            if (job.status === 'completed' && job.result) {
              this.revoScanResult = job.result;
              if (this.revoScanMode === 'builtin' || job.result.total_found === 0) {
                this.revoStage = 'done';
                this.carregarSoftwaresInstalados();
              } else {
                this.revoStage = 'review';
              }
            } else if (job.status === 'failed') {
              this.revoError = job.error || 'Falha ao executar desinstalação.';
              this.revoStage = 'config';
            }
            this.cdr.detectChanges();
          },
          error: (err) => {
            this.revoError = err.error?.error?.message || 'Erro ao acompanhar job de desinstalação.';
            this.revoStage = 'config';
            this.cdr.detectChanges();
          }
        });
      },
      error: (err) => {
        this.revoError = err.error?.error?.message || 'Falha ao iniciar desinstalação.';
        this.revoStage = 'config';
        this.cdr.detectChanges();
      }
    });
  }

  get totalSelectedLeftovers(): number {
    if (!this.revoScanResult) return 0;
    const reg = this.revoScanResult.registry_items.filter(i => i.selected).length;
    const files = this.revoScanResult.file_items.filter(i => i.selected).length;
    const lnk = this.revoScanResult.shortcut_items.filter(i => i.selected).length;
    return reg + files + lnk;
  }

  toggleAllLeftovers(selected: boolean): void {
    if (!this.revoScanResult) return;
    this.revoScanResult.registry_items.forEach(i => (i.selected = selected));
    this.revoScanResult.file_items.forEach(i => (i.selected = selected));
    this.revoScanResult.shortcut_items.forEach(i => (i.selected = selected));
    this.cdr.detectChanges();
  }

  executarLimpezaFase5(): void {
    if (!this.revoScanResult) return;
    this.revoStage = 'cleaning';
    this.revoProgress = 10;
    this.revoProgressMsg = 'Fase 5/5: Criando backup (.reg) e removendo rastros selecionados...';
    this.cdr.detectChanges();

    this.featuresService.executeRevoCleanup({
      name: this.revoScanResult.name,
      registry_items: this.revoScanResult.registry_items,
      file_items: this.revoScanResult.file_items,
      shortcut_items: this.revoScanResult.shortcut_items,
      backup_registry: this.revoBackupRegistry,
      use_recycle_bin: this.revoUseRecycleBin
    }).subscribe({
      next: (startRes) => {
        this.jobPolling.pollJob<RevoCleanupResult>(startRes.data.job_id, 600, 'inventory').subscribe({
          next: (job) => {
            this.revoProgress = job.progress;
            this.revoProgressMsg = job.message;
            if (job.logs && job.logs.length > 0) {
              this.revoLogs = [...this.revoLogs, ...job.logs.filter(l => !this.revoLogs.some(x => x.text === l.text && x.time === l.time))];
            }
            if (job.status === 'completed' && job.result) {
              this.revoCleanupResult = job.result;
              this.revoStage = 'done';
              this.toast.success('Desinstalação concluída', job.result.message);
              this.carregarSoftwaresInstalados();
            } else if (job.status === 'failed') {
              this.revoError = job.error || 'Falha na remoção de rastros.';
              this.revoStage = 'review';
            }
            this.cdr.detectChanges();
          },
          error: (err) => {
            this.revoError = err.error?.error?.message || 'Erro ao limpar rastros.';
            this.revoStage = 'review';
            this.cdr.detectChanges();
          }
        });
      },
      error: (err) => {
        this.revoError = err.error?.error?.message || 'Falha ao iniciar limpeza de rastros.';
        this.revoStage = 'review';
        this.cdr.detectChanges();
      }
    });
  }

  desinstalarSoftware(app: InstalledSoftwareItem, deep: boolean): void {
    const modo = deep ? 'Profunda (Estilo Revo Uninstaller)' : 'Normal';
    const detalhes = deep
      ? 'O desinstalador padrão será executado e, em seguida, todas as pastas residuais, chaves de Registro e atalhos desse software serão removidos.'
      : 'Será executado apenas o desinstalador padrão do programa.';

    const ref = this.dialog.open(ConfirmDialogComponent, {
      width: '450px',
      disableClose: true,
      data: {
        title: `Desinstalação ${modo}`,
        message: `Deseja desinstalar <strong>${app.name}</strong>?<br><br>${detalhes}`,
        confirmText: deep ? 'Desinstalar Profundamente' : 'Desinstalar Normal',
        type: 'warning'
      }
    });

    ref.afterClosed().subscribe(confirmed => {
      if (!confirmed) return;
      this.uninstallingSoftware = true;
      this.cdr.detectChanges();
      this.featuresService.uninstallSoftware(app, deep)
        .pipe(finalize(() => { this.uninstallingSoftware = false; this.cdr.detectChanges(); }))
        .subscribe({
          next: (res) => {
            this.dialog.open(ConfirmDialogComponent, {
              width: '450px',
              disableClose: true,
              data: {
                title: 'Desinstalação Concluída',
                message: res.data?.message || `<strong>${app.name}</strong> desinstalado.`,
                type: 'success',
                hideCancel: true
              }
            });
            this.carregarSoftwaresInstalados();
          },
          error: (err) => {
            this.dialog.open(ConfirmDialogComponent, {
              width: '420px',
              disableClose: true,
              data: {
                title: 'Erro na Desinstalação',
                message: err.error?.error?.message || 'Não foi possível concluir a desinstalação.',
                type: 'danger',
                hideCancel: true
              }
            });
          }
        });
    });
  }

  desinstalarSelecionados(deep: boolean): void {
    const items = this.selectedSoftwareItems;
    if (items.length === 0) return;

    const modo = deep ? 'Profunda (Estilo Revo)' : 'Normal';
    const ref = this.dialog.open(ConfirmDialogComponent, {
      width: '460px',
      disableClose: true,
      data: {
        title: `Desinstalação em Lote (${modo})`,
        message: `Deseja desinstalar os <strong>${items.length}</strong> software(s) selecionado(s) no modo <strong>${modo}</strong>?`,
        confirmText: `Desinstalar (${items.length})`,
        type: 'warning'
      }
    });

    ref.afterClosed().subscribe(confirmed => {
      if (!confirmed) return;
      this.uninstallingSoftware = true;
      this.cdr.detectChanges();
      this.featuresService.uninstallMultipleSoftware(items, deep)
        .pipe(finalize(() => { this.uninstallingSoftware = false; this.cdr.detectChanges(); }))
        .subscribe({
          next: (res) => {
            const d = res.data;
            this.dialog.open(ConfirmDialogComponent, {
              width: '450px',
              disableClose: true,
              data: {
                title: 'Desinstalação em Lote Finalizada',
                message: `Concluídos: <strong>${d.succeeded}/${d.total}</strong> (Falhas: ${d.failed}).`,
                type: d.failed === 0 ? 'success' : 'warning',
                hideCancel: true
              }
            });
            this.carregarSoftwaresInstalados();
          },
          error: (err) => {
            this.dialog.open(ConfirmDialogComponent, {
              width: '420px',
              disableClose: true,
              data: {
                title: 'Erro na Desinstalação em Lote',
                message: err.error?.error?.message || 'Falha ao processar a desinstalação em lote.',
                type: 'danger',
                hideCancel: true
              }
            });
          }
        });
    });
  }

  // --- IMPLANTAÇÃO / PROVISIONAMENTO ---
  carregarPerfisProvisionamento(): void {
    this.loadingProvProfiles = true;
    this.provError = '';
    this.cdr.detectChanges();
    this.featuresService.getProvisioningProfiles()
      .pipe(finalize(() => { this.loadingProvProfiles = false; this.cdr.detectChanges(); }))
      .subscribe({
        next: (res) => {
          this.provConfig = res.data.profiles;
          this.provNetwork = res.data.network;
          for (const it of this.provConfig.padrao.itens) {
            if (this.provPadraoSelected[it.id] === undefined) {
              this.provPadraoSelected[it.id] = it.selecionado !== false;
            }
          }
          for (const dep of this.provConfig.departamentos) {
            for (const it of dep.itens) {
              if (this.provDeptItemsSelected[it.id] === undefined) {
                this.provDeptItemsSelected[it.id] = it.selecionado !== false;
              }
            }
          }
          this.cdr.detectChanges();
        },
        error: (err) => {
          this.provError = err.error?.error?.message || 'Não foi possível carregar perfis.json.';
          this.cdr.detectChanges();
        }
      });
  }

  selecionarDepartamento(deptId: string): void {
    this.provDeptSelected = deptId;
    this.cdr.detectChanges();
  }

  atualizarSelecaoProv(): void {
    this.cdr.detectChanges();
  }

  get selectedDepartmentConfig(): ProvisioningDepartment | null {
    if (!this.provConfig || this.provDeptSelected === 'nenhum') return null;
    return this.provConfig.departamentos.find(d => d.id === this.provDeptSelected) || null;
  }

  get totalProvisioningSelected(): number {
    if (!this.provConfig) return 0;
    let count = this.provConfig.padrao.itens.filter(i => this.provPadraoSelected[i.id]).length;
    const dep = this.selectedDepartmentConfig;
    if (dep) {
      count += dep.itens.filter(i => this.provDeptItemsSelected[i.id]).length;
    }
    return count;
  }

  iniciarProvisionamento(): void {
    if (!this.provConfig || this.runningProvisioning) return;
    const padrao_ids = this.provConfig.padrao.itens
      .filter(i => this.provPadraoSelected[i.id])
      .map(i => i.id);
    const dep = this.selectedDepartmentConfig;
    const departamento_ids = dep
      ? dep.itens.filter(i => this.provDeptItemsSelected[i.id]).map(i => i.id)
      : [];

    if (padrao_ids.length + departamento_ids.length === 0) {
      this.toast.warning('Seleção vazia', 'Selecione ao menos um software para iniciar a implantação.');
      return;
    }

    this.runningProvisioning = true;
    this.provProgress = 2;
    this.provProgressMsg = 'Iniciando implantação de softwares...';
    this.provLogs = [];
    this.provResult = null;
    this.provError = '';
    this.cdr.detectChanges();

    this.featuresService.startProvisioning({
      padrao_ids,
      departamento: this.provDeptSelected,
      departamento_ids
    }).subscribe({
      next: (startRes) => {
        this.jobPolling.pollJob<ProvisioningRunResult>(startRes.data.job_id, 900, 'inventory')
          .pipe(finalize(() => { this.runningProvisioning = false; this.cdr.detectChanges(); }))
          .subscribe({
            next: (job) => {
              this.provProgress = job.progress;
              this.provProgressMsg = job.message;
              this.provLogs = job.logs || [];
              if (job.status === 'completed' && job.result) {
                this.provResult = job.result;
                this.toast.success('Implantação concluída', job.result.message);
                this.carregarSoftwaresInstalados();
              } else if (job.status === 'failed') {
                this.provError = job.error || 'Falha durante o provisionamento.';
              }
              this.cdr.detectChanges();
            },
            error: (err) => {
              this.provError = err.error?.error?.message || 'Erro ao acompanhar implantação.';
              this.cdr.detectChanges();
            }
          });
      },
      error: (err) => {
        this.runningProvisioning = false;
        this.provError = err.error?.error?.message || 'Falha ao iniciar implantação.';
        this.cdr.detectChanges();
      }
    });
  }

  // --- WINGET ---
  carregarWinget(): void {
    this.loadingWinget = true;
    this.wingetActionMsg = '';
    this.cdr.detectChanges();
    this.featuresService.getWingetUpdates()
      .pipe(finalize(() => { this.loadingWinget = false; this.cdr.detectChanges(); }))
      .subscribe({
        next: (res) => {
          this.wingetPackages = res.data.packages || [];
          this.wingetRawOutput = res.data.output || '';
          this.cdr.detectChanges();
        }
      });
  }

  atualizarPacoteWinget(packageId: string): void {
    this.upgradingWingetId = packageId;
    this.wingetActionMsg = '';
    this.wingetProgress = 5;
    this.wingetProgressMsg = packageId === '__ALL__'
      ? `Iniciando atualização de ${this.wingetPackages.length} pacote(s)...`
      : `Iniciando atualização de ${packageId}...`;
    this.cdr.detectChanges();

    const allIds = packageId === '__ALL__' ? this.wingetPackages.map(p => p.id) : [];
    this.featuresService.startWingetUpgradeAsync(packageId, allIds).subscribe({
      next: (startRes) => {
        this.jobPolling.pollJob(startRes.data.job_id)
          .pipe(finalize(() => { this.upgradingWingetId = null; this.cdr.detectChanges(); }))
          .subscribe({
            next: (job) => {
              this.wingetProgress = job.progress;
              this.wingetProgressMsg = job.message;
              this.wingetProgressEta = job.eta_text || '';
              if (job.status === 'completed') {
                this.wingetActionMsg = job.result?.output || job.message;
                this.carregarWinget();
              } else if (job.status === 'failed') {
                this.wingetActionMsg = `Erro na atualização: ${job.error}`;
              }
              this.cdr.detectChanges();
            },
            error: (err) => {
              this.wingetActionMsg = err.error?.error?.message || 'Falha ao acompanhar atualização Winget.';
              this.cdr.detectChanges();
            }
          });
      },
      error: (err) => {
        this.upgradingWingetId = null;
        this.wingetActionMsg = err.error?.error?.message || 'Falha ao iniciar atualização Winget.';
        this.cdr.detectChanges();
      }
    });
  }

  // --- BOOT ---
  carregarStartup(): void {
    this.loadingStartup = true;
    this.cdr.detectChanges();
    this.featuresService.getStartupPrograms()
      .pipe(finalize(() => { this.loadingStartup = false; this.cdr.detectChanges(); }))
      .subscribe({
        next: (res) => { this.startupList = res.data || []; this.cdr.detectChanges(); },
        error: () => { this.startupList = []; this.cdr.detectChanges(); }
      });
  }

  removerStartup(item: StartupProgram): void {
    const ref = this.dialog.open(ConfirmDialogComponent, {
      width: '420px',
      disableClose: true,
      data: {
        title: 'Desabilitar Inicialização',
        message: `Deseja remover/desabilitar <strong>${item.name}</strong> da inicialização automática do Windows?`,
        type: 'warning'
      }
    });
    ref.afterClosed().subscribe(confirmed => {
      if (!confirmed) return;
      this.featuresService.removeStartupProgram(item).subscribe({
        next: (res) => {
          this.dialog.open(ConfirmDialogComponent, {
            width: '400px',
            disableClose: true,
            data: { title: 'Boot Atualizado', message: res.data?.message || 'Item desabilitado com sucesso.', type: 'success', hideCancel: true }
          });
          this.carregarStartup();
        },
        error: (err) => {
          this.dialog.open(ConfirmDialogComponent, {
            width: '420px',
            disableClose: true,
            data: {
              title: 'Erro ao Desabilitar Item',
              message: err.error?.error?.message || 'Permissão negada ou item não encontrado (execute como Administrador).',
              type: 'danger',
              hideCancel: true
            }
          });
        }
      });
    });
  }

  // --- BACKUP (.TAR) ---
  carregarBackup(): void {
    this.loadingBackup = true;
    this.cdr.detectChanges();
    this.featuresService.getBackupEstimate()
      .pipe(finalize(() => { this.loadingBackup = false; this.cdr.detectChanges(); }))
      .subscribe({
        next: (res) => { this.backupData = res.data; this.cdr.detectChanges(); }
      });
  }

  executarBackupTar(): void {
    const selected = Object.entries(this.backupSelectedFolders)
      .filter(([, v]) => v)
      .map(([k]) => k);
    if (!this.backupDestination.trim() || selected.length === 0) return;

    this.loadingBackupRun = true;
    this.backupRunResult = null;
    this.backupProgress = 2;
    this.backupProgressMsg = 'Contando arquivos de origem para garantir backup completo...';
    this.cdr.detectChanges();

    this.featuresService.startBackupAsync(this.backupDestination.trim(), selected).subscribe({
      next: (startRes) => {
        this.jobPolling.pollJob(startRes.data.job_id)
          .pipe(finalize(() => { this.loadingBackupRun = false; this.cdr.detectChanges(); }))
          .subscribe({
            next: (job) => {
              this.backupProgress = job.progress;
              this.backupProgressMsg = job.message;
              this.backupProgressEta = job.eta_text || '';
              if (job.status === 'completed' && job.result) {
                this.backupRunResult = job.result;
              } else if (job.status === 'failed') {
                this.dialog.open(ConfirmDialogComponent, {
                  width: '420px',
                  disableClose: true,
                  data: {
                    title: 'Erro ao Gerar Backup (.tar)',
                    message: job.error || 'Falha ao compactar pastas em .tar.',
                    type: 'danger',
                    hideCancel: true
                  }
                });
              }
              this.cdr.detectChanges();
            },
            error: (err) => {
              this.dialog.open(ConfirmDialogComponent, {
                width: '420px',
                disableClose: true,
                data: {
                  title: 'Erro ao Gerar Backup (.tar)',
                  message: err.error?.error?.message || 'Falha ao acompanhar progresso do backup.',
                  type: 'danger',
                  hideCancel: true
                }
              });
            }
          });
      },
      error: (err) => {
        this.loadingBackupRun = false;
        this.dialog.open(ConfirmDialogComponent, {
          width: '420px',
          disableClose: true,
          data: {
            title: 'Erro ao Iniciar Backup',
            message: err.error?.error?.message || 'Não foi possível iniciar o job de backup.',
            type: 'danger',
            hideCancel: true
          }
        });
      }
    });
  }

  // --- KRYPTO (ATS SISTEMAS) ---
  instalarKrypto(): void {
    if (this.installingKrypto) return;
    this.installingKrypto = true;
    this.kryptoMessage = '';
    this.kryptoError = '';
    this.cdr.detectChanges();

    this.featuresService.installKrypto()
      .pipe(finalize(() => { this.installingKrypto = false; this.cdr.detectChanges(); }))
      .subscribe({
        next: (res) => {
          this.kryptoMessage = res.data?.message || 'Instalador do Krypto iniciado com sucesso.';
          this.toast.success('Krypto iniciado', 'O instalador foi aberto com credenciais temporárias.');
          this.cdr.detectChanges();
        },
        error: (err) => {
          this.kryptoError = err?.error?.error?.message || 'Não foi possível autenticar ou abrir o instalador do Krypto.';
          this.toast.error('Falha ao abrir Krypto', this.kryptoError);
          this.cdr.detectChanges();
        }
      });
  }
}
