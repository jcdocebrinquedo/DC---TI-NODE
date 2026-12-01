import { HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { finalize } from 'rxjs';
import { BackgroundTasksService } from '../services/background-tasks.service';
import { TabPreloaderService } from '../services/tab-preloader.service';

interface RouteMapping {
  prefix: string;
  tabKey: string;
  label: string;
}

const URL_MAPPINGS: RouteMapping[] = [
  { prefix: '/api/known-folders', tabKey: 'known-folders', label: 'Migração de Pastas' },
  { prefix: '/api/repair', tabKey: 'repair', label: 'Reparo do Sistema' },
  { prefix: '/api/windows-update', tabKey: 'repair', label: 'Windows Update' },
  { prefix: '/api/cleanup', tabKey: 'cleanup', label: 'Limpeza Expressa' },
  { prefix: '/api/storage/analyze', tabKey: 'cleanup', label: 'Análise de Armazenamento' },
  { prefix: '/api/system/disks', tabKey: 'storage', label: 'Discos & NVMe' },
  { prefix: '/api/software', tabKey: 'inventory', label: 'Inventário & Softwares' },
  { prefix: '/api/provisioning', tabKey: 'inventory', label: 'Provisionamento de Softwares' },
  { prefix: '/api/system/inventory', tabKey: 'inventory', label: 'Inventário do Sistema' },
  { prefix: '/api/system/install-krypto', tabKey: 'inventory', label: 'Instalação Krypto' },
  { prefix: '/api/startup', tabKey: 'inventory', label: 'Programas de Boot' },
  { prefix: '/api/drivers', tabKey: 'inventory', label: 'Drivers do Sistema' },
  { prefix: '/api/security', tabKey: 'inventory', label: 'Auditoria de Segurança' },
  { prefix: '/api/helpdesk/backup', tabKey: 'inventory', label: 'Backup de Dados' },
  { prefix: '/api/helpdesk/stress-test', tabKey: 'toolkit', label: 'Stress Test' },
  { prefix: '/api/helpdesk/crashes', tabKey: 'toolkit', label: 'Análise de Falhas (BSOD)' },
  { prefix: '/api/helpdesk/remote-ids', tabKey: 'toolkit', label: 'Acesso Remoto' },
  { prefix: '/api/network', tabKey: 'toolkit', label: 'Diagnóstico de Rede' },
  { prefix: '/api/browser-downloads', tabKey: 'toolkit', label: 'Downloads de Navegadores' },
  { prefix: '/api/printers', tabKey: 'printers', label: 'Impressoras & Drivers' },
  { prefix: '/api/system/hostname', tabKey: 'hostname', label: 'Hostname & DNS' },
  { prefix: '/api/system/users', tabKey: 'users', label: 'Usuários Locais' },
  { prefix: '/api/diagnostic', tabKey: 'dashboard', label: 'Diagnóstico Geral' },
  { prefix: '/api/service-order', tabKey: 'service-order', label: 'Ordem de Serviço' },
  { prefix: '/api/ai', tabKey: 'ai-assistant', label: 'Suporte IA (MCP)' },
  { prefix: '/api/system/admin', tabKey: 'ai-assistant', label: 'Controle Administrativo' },
  { prefix: '/api/system/input-control', tabKey: 'ai-assistant', label: 'Controle de Entrada' }
];

const IGNORED_PREFIXES = [
  '/api/jobs/',
  '/api/terminal',
  '/api/printers/hl1202/status',
  '/api/service-order/session/add-action',
  '/api/system/admin-check',
  '/api/system/input-control-status'
];

let seq = 0;

function resolveTabFromRouter(routerUrl: string): string {
  const clean = routerUrl.split('?')[0].replace(/^\/+/, '');
  return clean || 'dashboard';
}

export const activeTasksInterceptor: HttpInterceptorFn = (req, next) => {
  const url = req.url;
  if (!url.startsWith('/api/') || IGNORED_PREFIXES.some((p) => url.startsWith(p))) {
    return next(req);
  }

  const tasks = inject(BackgroundTasksService);
  const preloader = inject(TabPreloaderService);
  const router = inject(Router);

  const mapping = URL_MAPPINGS.find((m) => url.startsWith(m.prefix));
  const tabKey = mapping?.tabKey ?? resolveTabFromRouter(router.url);
  const label = mapping?.label ?? 'Operação em andamento';

  const isMutation = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';

  // Evita duplicar barras durante o pré-carregamento inicial automático de GETs
  if (!isMutation && preloader.isLoading(tabKey)) {
    return next(req);
  }

  // Para GETs que não são de pré-carga inicial, só rastreia se estiver mapeado como ação relevante
  if (!isMutation && !mapping) {
    return next(req);
  }

  const taskId = `http:${++seq}:${url}`;
  tasks.startTask(taskId, tabKey, label, null);

  return next(req).pipe(
    finalize(() => {
      tasks.endTask(taskId);
    })
  );
};
