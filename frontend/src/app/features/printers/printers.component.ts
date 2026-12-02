import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { finalize } from 'rxjs/operators';
import { PrinterItem } from '../../core/services/system-features.service';
import {
  PrintersService,
  PrinterDriversCatalog,
  PrinterDriverItem,
  Hl1202AutoShareState,
  RegisteredSharedPrinter
} from './printers.service';
import { ConfirmDialogComponent } from '../../shared/components/confirm-dialog/confirm-dialog.component';
import { ToastService } from '../../shared/services/toast.service';

type PrintersTab = 'drivers' | 'connect';

interface PrinterModelGroup {
  model: string;
  modelCode: string;
  subtitle: string;
  drivers: PrinterDriverItem[];
}

@Component({
  selector: 'app-printers',
  standalone: true,
  imports: [CommonModule, FormsModule, MatIconModule, MatProgressSpinnerModule, MatDialogModule],
  templateUrl: './printers.component.html',
  styleUrls: ['./printers.component.css']
})
export class PrintersComponent implements OnInit, OnDestroy {
  activeTab: PrintersTab = 'drivers';

  catalog: PrinterDriversCatalog | null = null;
  printers: PrinterItem[] = [];
  sharedPrinters: RegisteredSharedPrinter[] = [];
  hl1202ShareState: Hl1202AutoShareState | null = null;
  hl1202UserReady = false;

  // Cadastro de impressora compartilhada por IP
  newSharedName = '';
  newSharedIp = '';

  // Edição inline de impressora compartilhada cadastrada
  editingSharedId: string | null = null;
  editSharedName = '';
  editSharedIp = '';
  editSharedShareName = '';
  loadingEditShared = false;

  loadingCatalog = false;
  loadingPrinters = false;
  loadingSharedList = false;
  loadingRegisterShared = false;
  loadingConnectKey: string | null = null;
  loadingDriverId: string | null = null;
  loadingOpenFolder = false;
  loadingShareHl1202 = false;
  loadingQueueAction: string | null = null;

  private hlShareTimer: any = null;

  constructor(
    private printersService: PrintersService,
    private dialog: MatDialog,
    private toast: ToastService,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.carregarCatalogo();
    this.carregarImpressoras();
    this.carregarImpressorasCompartilhadas();
    this.verificarStatusHl1202();
  }

  setTab(tab: PrintersTab): void {
    this.activeTab = tab;
    this.cdr.detectChanges();
  }

  ngOnDestroy(): void {
    if (this.hlShareTimer) {
      clearInterval(this.hlShareTimer);
      this.hlShareTimer = null;
    }
  }

  get modelGroups(): PrinterModelGroup[] {
    if (!this.catalog?.drivers?.length) return [];
    const map = new Map<string, PrinterModelGroup>();
    for (const d of this.catalog.drivers) {
      if (!map.has(d.modelCode)) {
        map.set(d.modelCode, {
          model: d.model,
          modelCode: d.modelCode,
          subtitle:
            d.modelCode === '2540dw'
              ? 'Multifuncional Laser Monocromática (USB / Rede / Wi-Fi)'
              : 'Impressora Laser Monocromática Compacta (USB)',
          drivers: []
        });
      }
      map.get(d.modelCode)!.drivers.push(d);
    }
    return Array.from(map.values());
  }

  carregarCatalogo(): void {
    this.loadingCatalog = true;
    this.printersService
      .getDriversCatalog()
      .pipe(
        finalize(() => {
          this.loadingCatalog = false;
          this.cdr.detectChanges();
        })
      )
      .subscribe({
        next: (res) => {
          this.catalog = res.data;
        },
        error: () => {
          this.toast.error('Falha ao carregar catálogo de drivers.');
        }
      });
  }

  carregarImpressoras(): void {
    this.loadingPrinters = true;
    this.printersService
      .listPrinters()
      .pipe(
        finalize(() => {
          this.loadingPrinters = false;
          this.cdr.detectChanges();
        })
      )
      .subscribe({
        next: (res) => {
          this.printers = res.data || [];
        },
        error: () => {
          this.toast.error('Falha ao listar impressoras instaladas.');
        }
      });
  }

  executarDriver(driver: PrinterDriverItem): void {
    this.loadingDriverId = driver.id;
    this.printersService
      .installDriver(driver.id)
      .pipe(
        finalize(() => {
          this.loadingDriverId = null;
          this.cdr.detectChanges();
        })
      )
      .subscribe({
        next: (res) => {
          if (res.data.userSetup?.ok) {
            this.hl1202UserReady = true;
          }
          if (res.data.autoShareWatching) {
            this.toast.success(
              `Usuário 'impressora' (Admin) configurado! Instalador HL-1202 iniciado — compartilhamento automático na rede aguardando conclusão.`
            );
            this.iniciarPollingHl1202();
          } else {
            this.toast.success(
              `${driver.model} (${driver.windowsLabel}): ${res.data.message || 'Instalador iniciado!'}`
            );
          }
        },
        error: (err) => {
          const msg = err?.error?.error?.message || `Falha ao abrir o driver ${driver.fileName}.`;
          this.toast.error(msg);
        }
      });
  }

  abrirPastaDrivers(): void {
    this.loadingOpenFolder = true;
    this.printersService
      .openDriversFolder()
      .pipe(
        finalize(() => {
          this.loadingOpenFolder = false;
          this.cdr.detectChanges();
        })
      )
      .subscribe({
        next: () => {
          this.toast.success('Pasta de drivers aberta no Windows Explorer.');
        },
        error: (err) => {
          const msg = err?.error?.error?.message || 'Não foi possível abrir a pasta de drivers na rede.';
          this.toast.error(msg);
        }
      });
  }

  private verificarStatusHl1202(): void {
    this.printersService.getHl1202ShareStatus().subscribe({
      next: (res) => {
        this.hl1202ShareState = res.data;
        if (res.data.status === 'watching') {
          this.iniciarPollingHl1202();
        }
        this.cdr.detectChanges();
      }
    });
  }

  private iniciarPollingHl1202(): void {
    if (this.hlShareTimer) clearInterval(this.hlShareTimer);
    this.hl1202ShareState = {
      status: 'watching',
      message: 'Aguardando conclusão da instalação da HL-1202 para compartilhar automaticamente na rede...',
      sharedPrinters: [],
      error: null
    };

    this.hlShareTimer = setInterval(() => {
      this.printersService.getHl1202ShareStatus().subscribe({
        next: (res) => {
          this.hl1202ShareState = res.data;
          if (res.data.status !== 'watching') {
            clearInterval(this.hlShareTimer);
            this.hlShareTimer = null;
            if (res.data.status === 'shared') {
              this.toast.success(res.data.message);
              this.carregarImpressoras();
            }
          }
          this.cdr.detectChanges();
        }
      });
    }, 4000);
  }

  compartilharHl1202Agora(): void {
    this.loadingShareHl1202 = true;
    this.printersService
      .shareHl1202Now()
      .pipe(
        finalize(() => {
          this.loadingShareHl1202 = false;
          this.cdr.detectChanges();
        })
      )
      .subscribe({
        next: (res) => {
          if (res.data.ok && res.data.found) {
            const names = (res.data.shared || []).map((s) => s.shareName).join(', ');
            this.toast.success(`Impressora HL-1202 compartilhada na rede (${names}).`);
            this.carregarImpressoras();
          } else {
            this.toast.warning(res.data.error || 'Nenhuma impressora HL-1202 instalada foi encontrada.');
          }
        },
        error: (err) => {
          this.toast.error(err?.error?.error?.message || 'Erro ao compartilhar HL-1202.');
        }
      });
  }

  carregarImpressorasCompartilhadas(): void {
    this.loadingSharedList = true;
    this.printersService
      .listRegisteredSharedPrinters()
      .pipe(
        finalize(() => {
          this.loadingSharedList = false;
          this.cdr.detectChanges();
        })
      )
      .subscribe({
        next: (res) => {
          this.sharedPrinters = res.data || [];
        },
        error: () => {
          this.toast.error('Falha ao carregar impressoras compartilhadas cadastradas.');
        }
      });
  }

  cadastrarEConectar(): void {
    const ip = this.newSharedIp.trim();
    if (!ip) {
      this.toast.warning('Informe o endereço IP onde a impressora está compartilhada.');
      return;
    }

    this.loadingConnectKey = 'new';
    this.printersService
      .registerSharedPrinter({ name: this.newSharedName.trim(), ip })
      .subscribe({
        next: (regRes) => {
          this.carregarImpressorasCompartilhadas();
          this.conectarImpressoraPorIp(regRes.data.ip, regRes.data.id, true);
        },
        error: (err) => {
          this.loadingConnectKey = null;
          this.cdr.detectChanges();
          this.toast.error(err?.error?.error?.message || 'Erro ao cadastrar impressora.');
        }
      });
  }

  apenasCadastrar(): void {
    const ip = this.newSharedIp.trim();
    if (!ip) {
      this.toast.warning('Informe o endereço IP para cadastrar.');
      return;
    }

    this.loadingRegisterShared = true;
    this.printersService
      .registerSharedPrinter({ name: this.newSharedName.trim(), ip })
      .pipe(
        finalize(() => {
          this.loadingRegisterShared = false;
          this.cdr.detectChanges();
        })
      )
      .subscribe({
        next: (res) => {
          this.toast.success(`Impressora '${res.data.name}' (${res.data.ip}) cadastrada.`);
          this.newSharedName = '';
          this.newSharedIp = '';
          this.carregarImpressorasCompartilhadas();
        },
        error: (err) => {
          this.toast.error(err?.error?.error?.message || 'Erro ao cadastrar impressora.');
        }
      });
  }

  conectarImpressoraPorIp(ip: string, id = '', clearForm = false): void {
    this.loadingConnectKey = id || 'new';
    this.printersService
      .connectSharedPrinter({ ip, id })
      .pipe(
        finalize(() => {
          this.loadingConnectKey = null;
          this.cdr.detectChanges();
        })
      )
      .subscribe({
        next: (res) => {
          const installed = (res.data.installed || []).map((i) => i.shareName).join(', ');
          this.toast.success(`Impressora conectada e instalada de \\\\${res.data.ip}: ${installed}`);
          if (clearForm) {
            this.newSharedName = '';
            this.newSharedIp = '';
          }
          this.carregarImpressorasCompartilhadas();
          this.carregarImpressoras();
        },
        error: (err) => {
          const msg = err?.error?.error?.message || `Falha ao conectar em \\\\${ip}.`;
          this.toast.error(msg);
        }
      });
  }

  iniciarEdicaoCompartilhada(item: RegisteredSharedPrinter): void {
    this.editingSharedId = item.id;
    this.editSharedName = item.name || '';
    this.editSharedIp = item.ip || '';
    this.editSharedShareName = item.lastShareName || '';
  }

  cancelarEdicaoCompartilhada(): void {
    this.editingSharedId = null;
    this.editSharedName = '';
    this.editSharedIp = '';
    this.editSharedShareName = '';
  }

  salvarEdicaoCompartilhada(item: RegisteredSharedPrinter): void {
    const ip = this.editSharedIp.trim();
    if (!ip) {
      this.toast.warning('Informe o endereço IP da impressora compartilhada.');
      return;
    }

    this.loadingEditShared = true;
    this.printersService
      .updateRegisteredSharedPrinter(item.id, {
        name: this.editSharedName.trim(),
        ip,
        lastShareName: this.editSharedShareName.trim() || null
      })
      .pipe(
        finalize(() => {
          this.loadingEditShared = false;
          this.cdr.detectChanges();
        })
      )
      .subscribe({
        next: (res) => {
          this.toast.success(`Impressora '${res.data.name}' atualizada.`);
          this.cancelarEdicaoCompartilhada();
          this.carregarImpressorasCompartilhadas();
        },
        error: (err) => {
          this.toast.error(err?.error?.error?.message || 'Erro ao atualizar impressora cadastrada.');
        }
      });
  }

  removerImpressoraCadastrada(item: RegisteredSharedPrinter): void {
    const dialogRef = this.dialog.open(ConfirmDialogComponent, {
      width: '440px',
      disableClose: true,
      data: {
        title: 'Remover Impressora Cadastrada',
        subtitle: `${item.name} (${item.ip})`,
        message: `Deseja remover <strong>${item.name}</strong> (<code>${item.ip}</code>) da lista de impressoras compartilhadas cadastradas?`,
        confirmText: 'Remover',
        cancelText: 'Cancelar',
        type: 'warning',
        isDestructive: true
      }
    });

    dialogRef.afterClosed().subscribe((ok: boolean) => {
      if (!ok) return;
      this.printersService.removeRegisteredSharedPrinter(item.id).subscribe({
        next: () => {
          this.toast.success('Impressora removida do cadastro.');
          this.carregarImpressorasCompartilhadas();
        },
        error: () => {
          this.toast.error('Erro ao remover impressora cadastrada.');
        }
      });
    });
  }

  limparFila(printer: PrinterItem): void {
    this.loadingQueueAction = `clear:${printer.name}`;
    this.printersService
      .clearQueue(printer.name)
      .pipe(
        finalize(() => {
          this.loadingQueueAction = null;
          this.cdr.detectChanges();
        })
      )
      .subscribe({
        next: (res) => {
          this.toast.success(`Fila limpa (${res.data.cleared_jobs} trabalho(s) removido(s)).`);
          this.carregarImpressoras();
        },
        error: () => {
          this.toast.error(`Erro ao limpar fila de '${printer.name}'.`);
        }
      });
  }

  definirPadrao(printer: PrinterItem): void {
    this.loadingQueueAction = `default:${printer.name}`;
    this.printersService
      .setDefault(printer.name)
      .pipe(
        finalize(() => {
          this.loadingQueueAction = null;
          this.cdr.detectChanges();
        })
      )
      .subscribe({
        next: () => {
          this.toast.success(`'${printer.name}' definida como impressora padrão.`);
          this.carregarImpressoras();
        },
        error: () => {
          this.toast.error(`Erro ao definir '${printer.name}' como padrão.`);
        }
      });
  }

  imprimirTeste(printer: PrinterItem): void {
    const dialogRef = this.dialog.open(ConfirmDialogComponent, {
      width: '440px',
      disableClose: true,
      data: {
        title: 'Imprimir Página de Teste',
        subtitle: printer.name,
        message: `Deseja enviar uma página de teste para a impressora <strong>${printer.name}</strong>?`,
        confirmText: 'Enviar Teste',
        cancelText: 'Cancelar',
        type: 'confirm'
      }
    });

    dialogRef.afterClosed().subscribe((ok: boolean) => {
      if (!ok) return;
      this.loadingQueueAction = `test:${printer.name}`;
      this.printersService
        .printTestPage(printer.name)
        .pipe(
          finalize(() => {
            this.loadingQueueAction = null;
            this.cdr.detectChanges();
          })
        )
        .subscribe({
          next: () => {
            this.toast.success(`Página de teste enviada para '${printer.name}'.`);
          },
          error: () => {
            this.toast.error(`Falha ao enviar página de teste para '${printer.name}'.`);
          }
        });
    });
  }
}
