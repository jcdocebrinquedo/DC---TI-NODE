import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';

export type ToastType = 'success' | 'info' | 'warning' | 'error';

export interface ToastItem {
  id: number;
  title: string;
  message?: string;
  type: ToastType;
  durationMs: number;
}

@Injectable({
  providedIn: 'root'
})
export class ToastService {
  private counter = 0;
  toasts: ToastItem[] = [];
  readonly changed$ = new Subject<void>();

  show(title: string, message = '', type: ToastType = 'info', durationMs = 3500): void {
    const id = ++this.counter;
    this.toasts.push({ id, title, message, type, durationMs });
    if (this.toasts.length > 4) {
      this.toasts.shift();
    }
    this.changed$.next();

    if (durationMs > 0) {
      setTimeout(() => this.dismiss(id), durationMs);
    }
  }

  success(title: string, message = ''): void {
    this.show(title, message, 'success', 3200);
  }

  info(title: string, message = ''): void {
    this.show(title, message, 'info', 3200);
  }

  warning(title: string, message = ''): void {
    this.show(title, message, 'warning', 4000);
  }

  error(title: string, message = ''): void {
    this.show(title, message, 'error', 4800);
  }

  dismiss(id: number): void {
    const idx = this.toasts.findIndex(t => t.id === id);
    if (idx !== -1) {
      this.toasts.splice(idx, 1);
      this.changed$.next();
    }
  }
}
