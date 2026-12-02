import { ActivatedRouteSnapshot, DetachedRouteHandle, RouteReuseStrategy } from '@angular/router';

/**
 * Estratégia global de reuso de rotas para manter todas as abas vivas em memória
 * ao trocar de tela, preservando execuções em andamento, polling de jobs,
 * barras de progresso, logs e estado da interface.
 */
export class AppRouteReuseStrategy implements RouteReuseStrategy {
  private readonly storedHandles = new Map<string, DetachedRouteHandle>();

  private getRouteKey(route: ActivatedRouteSnapshot): string | null {
    const path = route.routeConfig?.path;
    if (!path || path === '**') {
      return null;
    }
    const fullPath = route.pathFromRoot
      .map((segment) => segment.routeConfig?.path ?? '')
      .filter(Boolean)
      .join('/');
    return fullPath || path;
  }

  shouldDetach(route: ActivatedRouteSnapshot): boolean {
    const hasComponent = Boolean(route.routeConfig?.component || route.routeConfig?.loadComponent);
    return hasComponent && this.getRouteKey(route) !== null;
  }

  store(route: ActivatedRouteSnapshot, handle: DetachedRouteHandle | null): void {
    const key = this.getRouteKey(route);
    if (!key) return;

    if (handle) {
      this.storedHandles.set(key, handle);
    } else {
      this.storedHandles.delete(key);
    }
  }

  shouldAttach(route: ActivatedRouteSnapshot): boolean {
    const key = this.getRouteKey(route);
    return Boolean(key && this.storedHandles.has(key));
  }

  retrieve(route: ActivatedRouteSnapshot): DetachedRouteHandle | null {
    const key = this.getRouteKey(route);
    if (!key) return null;
    const handle = this.storedHandles.get(key) ?? null;
    const compRef = (handle as { componentRef?: { changeDetectorRef?: { markForCheck?: () => void; detectChanges?: () => void } } } | null)?.componentRef;
    if (compRef?.changeDetectorRef) {
      compRef.changeDetectorRef.markForCheck?.();
      queueMicrotask(() => {
        try {
          compRef.changeDetectorRef?.detectChanges?.();
        } catch {}
      });
    }
    return handle;
  }

  shouldReuseRoute(future: ActivatedRouteSnapshot, curr: ActivatedRouteSnapshot): boolean {
    return future.routeConfig === curr.routeConfig;
  }
}
