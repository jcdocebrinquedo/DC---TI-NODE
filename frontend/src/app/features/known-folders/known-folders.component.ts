import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { Subscription } from 'rxjs';
import { finalize } from 'rxjs/operators';
import {
  KnownFoldersService,
  KnownFoldersInspectState,
  KnownFolderInfo,
  KnownFolderKey,
  LocalDriveInfo,
  MigrationValidationResult,
  MigrationExecutionReport
} from './known-folders.service';
import { JobPollingService, JobLogEntry } from '../../core/services/job-polling.service';
import { ConfirmDialogComponent } from '../../shared/components/confirm-dialog/confirm-dialog.component';
import { ToastService } from '../../shared/services/toast.service';

export interface PreviewRow {
  key: KnownFolderKey;
  label: string;
  guid: string;
  sourcePath: string;
  targetPath: string;
  sizeBytes: number;
  sizeFormatted: string;
  fileCount: number;
  alreadyAtTarget: boolean;
  nestedConflict: boolean;
  onedriveSynced: boolean;
}

@Component({
  selector: 'app-known-folders',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    MatIconModule,
    MatProgressSpinnerModule,
    MatProgressBarModule,
    MatDialogModule
  ],
  templateUrl: './known-folders.component.html',
  styleUrls: ['./known-folders.component.css']
})
export class KnownFoldersComponent implements OnInit, OnDestroy {
  state: KnownFoldersInspectState | null = null;
  validationResult: MigrationValidationResult | null = null;
  executionReport: MigrationExecutionReport | null = null;

  // Etapa 1: Selecao de pastas (Downloads e Desktop marcados por padrao)
  selectedMap: Record<KnownFolderKey, boolean> = {
    downloads: true,
    desktop: true,
    documents: false,
    pictures: false
  };

  // Etapa 2: Destino
  selectedDriveLetter = '';
  destinationBase = '';
  createSubfolders = true;
  restartExplorer = true;
  destinationTouched = false;

  // Estados de loading individuais (Skill: Gerenciamento de Estado de Botoes HTTP)
  loadingInspect = false;
  loadingBrowse = false;
  loadingValidate = false;
  loadingMigrate = false;
  loadingRestoreKey: KnownFolderKey | 'all' | null = null;
  loadingOpenPath: string | null = null;

  // Etapa 3: Progresso e Log em tempo real
  activeJobTitle = '';
  jobProgress = 0;
  jobMessage = '';
  jobEta = '';
  jobCurrentFolder = '';
  jobCurrentFile = '';
  jobSpeedText = '';
  jobTransferredText = '';
  jobLogs: JobLogEntry[] = [];
  jobError = '';

  private pollSub: Subscription | null = null;

  constructor(
    private knownFoldersService: KnownFoldersService,
    private jobPolling: JobPollingService,
    private dialog: MatDialog,
    private toast: ToastService,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.carregarEstado(true);
  }

  ngOnDestroy(): void {
    this.pollSub?.unsubscribe();
  }

  get isBusy(): boolean {
    return this.loadingMigrate || this.loadingRestoreKey !== null;
  }

  get folders(): KnownFolderInfo[] {
    return this.state?.folders || [];
  }

  get secondaryDrives(): LocalDriveInfo[] {
    return this.state?.secondary_drives || [];
  }

  get selectedFolders(): KnownFolderInfo[] {
    return this.folders.filter(f => this.selectedMap[f.key]);
  }

  get selectedKeys(): KnownFolderKey[] {
    return this.selectedFolders.map(f => f.key);
  }

  get selectedTotalBytes(): number {
    return this.selectedFolders.reduce((sum, f) => sum + (f.size_bytes || 0), 0);
  }

  get selectedTotalFiles(): number {
    return this.selectedFolders.reduce((sum, f) => sum + (f.file_count || 0), 0);
  }

  get selectedTotalFormatted(): string {
    return this.formatBytes(this.selectedTotalBytes);
  }

  get selectedOneDriveFolders(): KnownFolderInfo[] {
    return this.selectedFolders.filter(f => f.onedrive_synced);
  }

  get selectedWarningFolders(): KnownFolderInfo[] {
    return this.selectedFolders.filter(f => !!f.warning_badge);
  }

  get nonDefaultFolders(): KnownFolderInfo[] {
    return this.folders.filter(f => !f.is_default);
  }

  get normalizedDestinationBase(): string {
    let p = (this.destinationBase || '').trim().replace(/\//g, '\\').replace(/\\{2,}/g, '\\');
    if (/^[A-Za-z]:$/.test(p)) {
      return `${p.toUpperCase()}\\`;
    }
    if (/^[A-Za-z]:\\/.test(p)) {
      p = p[0].toUpperCase() + p.slice(1);
      if (p.length > 3) {
        p = p.replace(/\\+$/, '');
      }
    }
    return p;
  }

  get destinationDriveLetter(): string {
    const match = /^([A-Za-z]:)/.exec(this.normalizedDestinationBase);
    return match ? match[1].toUpperCase() : '';
  }

  get activeTargetDrive(): LocalDriveInfo | null {
    const letter = this.destinationDriveLetter || this.selectedDriveLetter;
    if (!letter || !this.state) return null;
    return this.state.drives.find(d => d.letter === letter) || null;
  }

  get isPureDriveRoot(): boolean {
    return /^[A-Za-z]:\\$/.test(this.normalizedDestinationBase);
  }

  get realtimeValidationErrors(): string[] {
    const errs: string[] = [];

    if (this.selectedFolders.length === 0) {
      errs.push('Selecione pelo menos uma pasta de origem na Etapa 1.');
    }

    const dest = this.normalizedDestinationBase;
    if (!dest) {
      errs.push('Informe ou navegue até o Diretório Base de Destino.');
    } else {
      if (dest.length > 200) {
        errs.push('O caminho de destino excede o limite de 200 caracteres.');
      }
      if (!/^[A-Za-z]:\\/.test(dest)) {
        errs.push('Informe um caminho absoluto válido do Windows (ex.: D:\\Armazenamento).');
      } else {
        const afterDrive = dest.slice(3);
        if (/[<>"|?*]/.test(afterDrive) || afterDrive.includes(':')) {
          errs.push('O caminho contém caracteres inválidos (< > " | ? * :).');
        }
        const segs = afterDrive.split('\\').filter(Boolean);
        if (segs.some(s => s === '.' || s === '..' || /[. ]$/.test(s))) {
          errs.push('O caminho contém segmentos inválidos ("..", "." ou terminado em ponto/espaço).');
        }
      }

      if (!this.createSubfolders && this.isPureDriveRoot) {
        errs.push(`Bloqueado: não é permitido usar a raiz pura da unidade (${dest}) com a criação automática de subpastas desmarcada.`);
      }

      if (!this.createSubfolders && this.selectedFolders.length > 1) {
        errs.push('Bloqueado: ao migrar mais de uma pasta, mantenha "Criar subpastas automaticamente" ativado para não misturar os arquivos.');
      }

      const drive = this.activeTargetDrive;
      if (this.state && /^[A-Za-z]:\\/.test(dest) && !drive) {
        errs.push(`Unidade de destino (${this.destinationDriveLetter}) não localizada entre os discos locais disponíveis.`);
      }

      if (drive && this.selectedFolders.length > 0) {
        const required = this.previewRows
          .filter(r => !r.alreadyAtTarget)
          .reduce((acc, r) => acc + r.sizeBytes, 0);
        if (drive.free_bytes < required) {
          const faltam = this.formatBytes(required - drive.free_bytes);
          errs.push(`Espaço livre insuficiente em ${drive.letter} (${drive.free_formatted} livres para ${this.formatBytes(required)} necessários — faltam ${faltam}).`);
        }
      }
    }

    for (const row of this.previewRows) {
      if (row.nestedConflict) {
        errs.push(`Conflito em "${row.label}": destino e origem não podem estar aninhados entre si.`);
      }
    }

    if (this.selectedFolders.length > 0 && this.previewRows.length > 0 && this.previewRows.every(r => r.alreadyAtTarget)) {
      errs.push('Todas as pastas marcadas já estão hospedadas exatamente no destino configurado.');
    }

    return errs;
  }

  get previewRows(): PreviewRow[] {
    const base = this.normalizedDestinationBase;
    return this.selectedFolders.map(folder => {
      let target = '';
      if (base && /^[A-Za-z]:\\/.test(base)) {
        target = this.createSubfolders
          ? this.joinWinPath(base, folder.default_dir_name)
          : base;
      }

      const srcNorm = folder.current_path.toLowerCase().replace(/\\+$/, '');
      const tgtNorm = target.toLowerCase().replace(/\\+$/, '');
      const alreadyAtTarget = Boolean(tgtNorm && srcNorm === tgtNorm);
      const nestedConflict = Boolean(
        tgtNorm && srcNorm && (tgtNorm.startsWith(`${srcNorm}\\`) || srcNorm.startsWith(`${tgtNorm}\\`))
      );

      return {
        key: folder.key,
        label: folder.label,
        guid: folder.guid,
        sourcePath: folder.current_path,
        targetPath: target,
        sizeBytes: folder.size_bytes,
        sizeFormatted: folder.size_formatted,
        fileCount: folder.file_count,
        alreadyAtTarget,
        nestedConflict,
        onedriveSynced: folder.onedrive_synced
      };
    });
  }

  get canExecuteMigration(): boolean {
    return !this.isBusy && !this.loadingInspect && this.realtimeValidationErrors.length === 0;
  }

  carregarEstado(autoPickDrive = false): void {
    if (this.loadingInspect) return;
    this.loadingInspect = true;
    this.validationResult = null;
    this.cdr.detectChanges();

    this.knownFoldersService.inspect()
      .pipe(finalize(() => {
        this.loadingInspect = false;
        this.cdr.detectChanges();
      }))
      .subscribe({
        next: (res) => {
          this.state = res.data;
          if (autoPickDrive && !this.destinationBase) {
            this.autoSelectBestSecondaryDrive();
          } else if (this.selectedDriveLetter) {
            const drive = this.secondaryDrives.find(d => d.letter === this.selectedDriveLetter);
            if (!drive || this.isDriveInsufficient(drive)) {
              this.autoSelectBestSecondaryDrive();
            }
          }
          this.cdr.detectChanges();
        },
        error: (err) => {
          const msg = err?.error?.error?.message || err?.message || 'Não foi possível inspecionar as pastas do usuário.';
          this.toast.error('Falha na Inspeção', msg);
        }
      });
  }

  private autoSelectBestSecondaryDrive(): void {
    const eligible = this.secondaryDrives.find(d => !this.isDriveInsufficient(d));
    if (eligible) {
      this.selecionarDiscoDestino(eligible, false);
    } else if (this.secondaryDrives.length > 0) {
      this.selectedDriveLetter = '';
    }
  }

  isDriveInsufficient(drive: LocalDriveInfo): boolean {
    if (!drive) return true;
    return drive.free_bytes < this.selectedTotalBytes;
  }

  getDriveMissingSpace(drive: LocalDriveInfo): string {
    const diff = Math.max(0, this.selectedTotalBytes - drive.free_bytes);
    return this.formatBytes(diff);
  }

  selecionarDiscoDestino(drive: LocalDriveInfo, showToast = true): void {
    if (this.isBusy) return;
    if (this.isDriveInsufficient(drive)) {
      if (showToast) {
        this.toast.warning(
          'Espaço Insuficiente',
          `A unidade ${drive.letter} possui ${drive.free_formatted} livres, abaixo dos ${this.selectedTotalFormatted} selecionados.`
        );
      }
      return;
    }

    this.selectedDriveLetter = drive.letter;
    this.validationResult = null;

    // Preserva subcaminho se usuario ja digitou um subdiretorio, apenas trocando a letra da unidade
    const current = this.normalizedDestinationBase;
    if (current && /^[A-Za-z]:\\.+/.test(current)) {
      this.destinationBase = `${drive.letter}${current.slice(2)}`;
    } else {
      const userSafe = (this.state?.username || 'Usuario').trim();
      this.destinationBase = `${drive.letter}\\Usuarios\\${userSafe}`;
    }
    this.cdr.detectChanges();
  }

  aplicarSugestaoCaminho(preset: 'armazenamento' | 'usuarios'): void {
    if (this.isBusy) return;
    const letter = this.selectedDriveLetter || this.secondaryDrives[0]?.letter || 'D:';
    const userSafe = (this.state?.username || 'Usuario').trim();
    this.destinationBase = preset === 'armazenamento'
      ? `${letter}\\Armazenamento`
      : `${letter}\\Usuarios\\${userSafe}`;
    this.destinationTouched = true;
    this.validationResult = null;
    this.cdr.detectChanges();
  }

  onDestinationInputChange(): void {
    this.destinationTouched = true;
    this.validationResult = null;
    const typedLetter = this.destinationDriveLetter;
    if (typedLetter && this.secondaryDrives.some(d => d.letter === typedLetter)) {
      this.selectedDriveLetter = typedLetter;
    }
    this.cdr.detectChanges();
  }

  onCreateSubfoldersChange(): void {
    this.validationResult = null;
    this.cdr.detectChanges();
  }

  onRestartExplorerChange(): void {
    this.cdr.detectChanges();
  }

  onSelectionChanged(): void {
    this.validationResult = null;
    // Se o disco selecionado ficou sem espaco apos marcar mais pastas, desmarca selecao do disco bloqueado
    if (this.selectedDriveLetter) {
      const drv = this.secondaryDrives.find(d => d.letter === this.selectedDriveLetter);
      if (drv && this.isDriveInsufficient(drv)) {
        this.toast.warning(
          'Espaço Livre Insuficiente',
          `O disco ${drv.letter} não possui espaço suficiente para o total marcado (${this.selectedTotalFormatted}).`
        );
      }
    }
    this.cdr.detectChanges();
  }

  procurarDiretorio(): void {
    if (this.loadingBrowse || this.isBusy) return;
    this.loadingBrowse = true;
    this.cdr.detectChanges();

    const initial = this.normalizedDestinationBase || (this.selectedDriveLetter ? `${this.selectedDriveLetter}\\` : '');
    this.knownFoldersService.browseFolder(initial)
      .pipe(finalize(() => {
        this.loadingBrowse = false;
        this.cdr.detectChanges();
      }))
      .subscribe({
        next: (res) => {
          if (!res.data?.cancelled && res.data?.path) {
            this.destinationBase = res.data.path;
            this.destinationTouched = true;
            this.validationResult = null;
            const letter = this.destinationDriveLetter;
            if (letter && this.secondaryDrives.some(d => d.letter === letter)) {
              this.selectedDriveLetter = letter;
            }
          }
          this.cdr.detectChanges();
        },
        error: (err) => {
          this.toast.error('Erro ao Abrir Seletor', err?.error?.error?.message || err?.message || 'Falha ao abrir seletor de pastas.');
        }
      });
  }

  executarValidacaoSeguranca(): void {
    if (this.loadingValidate || this.isBusy) return;
    this.destinationTouched = true;

    if (this.realtimeValidationErrors.length > 0) {
      this.toast.warning('Validação Pré-Execução', this.realtimeValidationErrors[0]);
      return;
    }

    this.loadingValidate = true;
    this.cdr.detectChanges();

    this.knownFoldersService.validate({
      folders: this.selectedKeys,
      destination_base: this.normalizedDestinationBase,
      create_subfolders: this.createSubfolders,
      restart_explorer: this.restartExplorer
    })
      .pipe(finalize(() => {
        this.loadingValidate = false;
        this.cdr.detectChanges();
      }))
      .subscribe({
        next: (res) => {
          this.validationResult = res.data;
          if (res.data.valid) {
            this.toast.success('Verificações Aprovadas', 'Permissões de escrita, espaço em disco e OneDrive validados com sucesso.');
          } else {
            this.toast.warning('Atenção nas Verificações', res.data.errors[0] || 'Existem pendências antes de migrar.');
          }
          this.cdr.detectChanges();
        },
        error: (err) => {
          this.toast.error('Erro na Validação', err?.error?.error?.message || err?.message || 'Falha ao validar segurança.');
        }
      });
  }

  confirmarEIniciarMigracao(): void {
    if (this.isBusy || this.loadingValidate) return;
    this.destinationTouched = true;

    if (this.realtimeValidationErrors.length > 0) {
      this.dialog.open(ConfirmDialogComponent, {
        width: '460px',
        disableClose: true,
        data: {
          title: 'Pré-requisitos Pendentes',
          subtitle: 'Verificação de Segurança',
          message: this.realtimeValidationErrors.map(e => `• ${this.escapeHtml(e)}`).join('<br>'),
          type: 'warning',
          hideCancel: true,
          confirmText: 'Entendi'
        }
      });
      return;
    }

    // Executa validacao no servidor antes de abrir o modal de confirmacao (inclui permissao de escrita + OneDrive)
    this.loadingValidate = true;
    this.cdr.detectChanges();

    this.knownFoldersService.validate({
      folders: this.selectedKeys,
      destination_base: this.normalizedDestinationBase,
      create_subfolders: this.createSubfolders,
      restart_explorer: this.restartExplorer
    })
      .pipe(finalize(() => {
        this.loadingValidate = false;
        this.cdr.detectChanges();
      }))
      .subscribe({
        next: (res) => {
          const check = res.data;
          this.validationResult = check;
          this.cdr.detectChanges();

          // Se houver erros bloqueantes alem do OneDrive (ex: permissao de escrita / espaco / raiz)
          const nonOneDriveErrors = check.errors.filter(e => !/OneDrive/i.test(e));
          if (nonOneDriveErrors.length > 0) {
            this.dialog.open(ConfirmDialogComponent, {
              width: '480px',
              disableClose: true,
              data: {
                title: 'Migração Bloqueada por Segurança',
                subtitle: 'Safety Checks do Sistema Operacional',
                message: nonOneDriveErrors.map(e => `• ${this.escapeHtml(e)}`).join('<br>'),
                type: 'danger',
                hideCancel: true,
                confirmText: 'Corrigir'
              }
            });
            return;
          }

          // Se houver alerta de OneDrive ativo nas pastas marcadas
          if (check.has_onedrive_blocker) {
            const listaOd = check.onedrive_blockers
              .map(b => `• <strong>${this.escapeHtml(b.label)}</strong> (${this.escapeHtml(b.path)})`)
              .join('<br>');

            const odDialog = this.dialog.open(ConfirmDialogComponent, {
              width: '520px',
              disableClose: true,
              data: {
                title: 'Sincronização OneDrive Detectada',
                subtitle: 'Atenção Crítica — Evite perda ou duplicação na nuvem',
                message:
                  `As pastas abaixo estão vinculadas ao <strong>Microsoft OneDrive</strong>:<br><br>${listaOd}<br><br>` +
                  `<strong>Recomendação obrigatória:</strong> Abra o OneDrive &gt; Configurações &gt; Sincronização e backup &gt; Gerenciar backup e <strong>desative/pause</strong> o backup dessas pastas antes de migrar.<br><br>` +
                  `Deseja continuar somente se você já pausou/desvinculou o backup manualmente?`,
                type: 'warning',
                confirmText: 'Já Pausei/Desvinculei — Prosseguir',
                cancelText: 'Cancelar e Pausar OneDrive'
              }
            });

            odDialog.afterClosed().subscribe(confirmedOd => {
              if (confirmedOd) {
                this.abrirConfirmacaoFinalMigracao(true);
              }
            });
            return;
          }

          this.abrirConfirmacaoFinalMigracao(false);
        },
        error: (err) => {
          this.toast.error('Falha na Validação', err?.error?.error?.message || err?.message || 'Não foi possível validar o destino.');
        }
      });
  }

  private abrirConfirmacaoFinalMigracao(ackOneDrive: boolean): void {
    const linhasPreview = this.previewRows
      .filter(r => !r.alreadyAtTarget)
      .map(r => `• <strong>${this.escapeHtml(r.label)}</strong> (${this.escapeHtml(r.sizeFormatted)})<br><span style="font-size:12px;color:#475569;">${this.escapeHtml(r.sourcePath)} ➔ ${this.escapeHtml(r.targetPath)}</span>`)
      .join('<br><br>');

    const outlookNotice = this.selectedMap.documents
      ? '<br><br><strong style="color:#b45309;">Aviso Outlook:</strong> A pasta Documentos está incluída. Certifique-se de que o Microsoft Outlook esteja fechado e verifique os caminhos de arquivos .PST após concluir.'
      : '';

    const browsersNotice = this.selectedMap.downloads
      ? '<br><br><strong style="color:#1d4ed8;">Aviso Navegadores:</strong> A pasta Downloads está incluída. Navegadores abertos (Chrome, Edge, Brave, Opera, Vivaldi e Firefox) serão fechados automaticamente para redirecionar o diretório de downloads.'
      : '';

    const explorerNotice = this.restartExplorer
      ? '<br><br><span style="font-size:12.5px;color:#475569;">O processo <code>explorer.exe</code> será reiniciado suavemente ao final para aplicar os ponteiros imediatamente.</span>'
      : '';

    const ref = this.dialog.open(ConfirmDialogComponent, {
      width: '540px',
      disableClose: true,
      data: {
        title: 'Confirmar Migração de Known Folders',
        subtitle: 'Robocopy Seguro + SHSetKnownFolderPath (Win32)',
        message: `As seguintes pastas do perfil <strong>${this.escapeHtml(this.state?.username || '')}</strong> serão migradas oficialmente:<br><br>${linhasPreview}${outlookNotice}${browsersNotice}${explorerNotice}`,
        type: 'confirm',
        confirmText: 'Iniciar Migração Agora',
        cancelText: 'Cancelar'
      }
    });

    ref.afterClosed().subscribe(confirmed => {
      if (!confirmed) return;

      if (this.selectedMap.downloads) {
        const browserRef = this.dialog.open(ConfirmDialogComponent, {
          width: '480px',
          disableClose: true,
          data: {
            title: 'Fechar Navegadores Abertos?',
            subtitle: 'Redirecionamento de Downloads dos Navegadores',
            message:
              'Para que <strong>Chrome, Edge, Brave, Opera, Vivaldi e Firefox</strong> passem a salvar os downloads na nova pasta imediatamente sem sobrescrever as configurações, é recomendado fechá-los agora.<br><br>Deseja <strong>confirmar o fechamento</strong> ou <strong>ignorar</strong> e mantê-los abertos?',
            type: 'warning',
            confirmText: 'Confirmar (Fechar Navegadores)',
            cancelText: 'Ignorar (Manter Abertos)'
          }
        });

        browserRef.afterClosed().subscribe(closeBrowsers => {
          this.dispararMigracao(ackOneDrive, Boolean(closeBrowsers));
        });
      } else {
        this.dispararMigracao(ackOneDrive, false);
      }
    });
  }

  private dispararMigracao(ackOneDrive: boolean, closeBrowsers = false): void {
    this.resetarProgresso('Migração de Pastas de Usuário (Known Folders)');
    this.loadingMigrate = true;
    this.cdr.detectChanges();

    this.knownFoldersService.startMigrationAsync({
      folders: this.selectedKeys,
      destination_base: this.normalizedDestinationBase,
      create_subfolders: this.createSubfolders,
      restart_explorer: this.restartExplorer,
      acknowledge_onedrive: ackOneDrive,
      close_browsers: closeBrowsers
    }).subscribe({
      next: (res) => {
        this.acompanharJob(res.data.job_id, () => {
          this.loadingMigrate = false;
        });
      },
      error: (err) => {
        this.loadingMigrate = false;
        const msg = err?.error?.error?.message || err?.message || 'Não foi possível iniciar a migração.';
        this.jobError = msg;
        this.toast.error('Erro ao Iniciar Migração', msg);
        this.cdr.detectChanges();
      }
    });
  }

  restaurarPastaPadrao(folder: KnownFolderInfo): void {
    if (this.isBusy || folder.is_default) return;
    this.confirmarRestauracao([folder], folder.key);
  }

  restaurarTodasPadrao(): void {
    if (this.isBusy || this.nonDefaultFolders.length === 0) return;
    this.confirmarRestauracao(this.nonDefaultFolders, 'all');
  }

  private confirmarRestauracao(targets: KnownFolderInfo[], loadingKey: KnownFolderKey | 'all'): void {
    const lista = targets
      .map(f => `• <strong>${this.escapeHtml(f.label)}</strong> (${this.escapeHtml(f.size_formatted)})<br><span style="font-size:12px;color:#475569;">${this.escapeHtml(f.current_path)} ➔ ${this.escapeHtml(f.default_path)}</span>`)
      .join('<br><br>');

    const hasOneDrive = targets.some(f => f.onedrive_synced);
    const odWarn = hasOneDrive
      ? '<br><br><strong style="color:#b45309;">Atenção OneDrive:</strong> Há pasta(s) vinculada(s) ao OneDrive. Certifique-se de ter pausado/desvinculado o backup no OneDrive antes de restaurar.'
      : '';

    const ref = this.dialog.open(ConfirmDialogComponent, {
      width: '520px',
      disableClose: true,
      data: {
        title: 'Restaurar Localização Padrão (%USERPROFILE%)',
        subtitle: 'Reversão oficial via Robocopy + SHSetKnownFolderPath',
        message: `As pastas abaixo retornarão ao perfil padrão do Windows:<br><br>${lista}${odWarn}`,
        type: 'warning',
        confirmText: 'Restaurar Padrão',
        cancelText: 'Cancelar'
      }
    });

    ref.afterClosed().subscribe(confirmed => {
      if (!confirmed) return;

      this.resetarProgresso('Restauração Padrão de Pastas (%USERPROFILE%)');
      this.loadingRestoreKey = loadingKey;
      this.cdr.detectChanges();

      this.knownFoldersService.startRestoreAsync({
        folders: targets.map(t => t.key),
        restart_explorer: this.restartExplorer,
        acknowledge_onedrive: hasOneDrive
      }).subscribe({
        next: (res) => {
          this.acompanharJob(res.data.job_id, () => {
            this.loadingRestoreKey = null;
          });
        },
        error: (err) => {
          this.loadingRestoreKey = null;
          const msg = err?.error?.error?.message || err?.message || 'Erro ao iniciar restauração.';
          this.jobError = msg;
          this.toast.error('Erro na Restauração', msg);
          this.cdr.detectChanges();
        }
      });
    });
  }

  private resetarProgresso(title: string): void {
    this.pollSub?.unsubscribe();
    this.activeJobTitle = title;
    this.executionReport = null;
    this.jobProgress = 1;
    this.jobMessage = 'Iniciando operação segura...';
    this.jobEta = 'Calculando tempo...';
    this.jobCurrentFolder = '';
    this.jobCurrentFile = '';
    this.jobSpeedText = '';
    this.jobTransferredText = '';
    this.jobLogs = [];
    this.jobError = '';
  }

  private acompanharJob(jobId: string, onDone: () => void): void {
    this.pollSub?.unsubscribe();
    this.pollSub = this.jobPolling.pollJob<MigrationExecutionReport>(jobId, 450)
      .pipe(finalize(() => {
        onDone();
        this.cdr.detectChanges();
      }))
      .subscribe({
        next: (job) => {
          this.jobProgress = job.progress;
          this.jobMessage = job.message;
          this.jobEta = job.eta_text || '';
          this.jobCurrentFolder = job.current_folder || '';
          this.jobCurrentFile = job.current_file || '';
          this.jobSpeedText = job.speed_text || '';
          this.jobTransferredText = job.transferred_text || '';
          if (Array.isArray(job.logs)) {
            this.jobLogs = job.logs;
          }

          if (job.status === 'completed') {
            this.executionReport = job.result;
            this.destinationTouched = false;
            this.validationResult = null;
            // Desmarca as pastas concluídas para evitar falso alerta de "Já no Destino" após concluir
            if (Array.isArray(job.result?.results)) {
              for (const item of job.result.results) {
                if (item?.key && item.key in this.selectedMap) {
                  this.selectedMap[item.key] = false;
                }
              }
            }
            this.toast.success(
              job.result?.is_restore ? 'Restauração Concluída' : 'Migração Concluída',
              job.message
            );
            this.carregarEstado(false);
          } else if (job.status === 'failed') {
            this.jobError = job.error || job.message || 'Falha na execução da tarefa.';
            this.toast.error('Falha na Operação', this.jobError);
            this.carregarEstado(false);
          }
          this.cdr.detectChanges();
        },
        error: (err) => {
          this.jobError = err?.error?.error?.message || err?.message || 'Erro ao monitorar progresso da tarefa.';
          this.toast.error('Erro no Monitoramento', this.jobError);
          this.cdr.detectChanges();
        }
      });
  }

  abrirPastaExplorer(folderPath: string): void {
    if (!folderPath || this.loadingOpenPath) return;
    this.loadingOpenPath = folderPath;
    this.cdr.detectChanges();

    this.knownFoldersService.openInExplorer(folderPath)
      .pipe(finalize(() => {
        this.loadingOpenPath = null;
        this.cdr.detectChanges();
      }))
      .subscribe({
        next: () => {
          this.toast.info('Explorador de Arquivos', `Pasta aberta: ${folderPath}`);
        },
        error: (err) => {
          this.toast.error('Não foi possível abrir', err?.error?.error?.message || 'Diretório não localizado no disco.');
        }
      });
  }

  getFolderIcon(key: KnownFolderKey): string {
    switch (key) {
      case 'downloads': return 'download';
      case 'desktop': return 'desktop_windows';
      case 'documents': return 'description';
      case 'pictures': return 'photo_library';
      default: return 'folder';
    }
  }

  private joinWinPath(base: string, child: string): string {
    const cleanBase = base.replace(/\\+$/, '');
    const cleanChild = child.replace(/^\\+/, '');
    return `${cleanBase}\\${cleanChild}`;
  }

  private formatBytes(bytes: number): string {
    const n = Number(bytes) || 0;
    if (n <= 0) return '0 B';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  private escapeHtml(str: string): string {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}
