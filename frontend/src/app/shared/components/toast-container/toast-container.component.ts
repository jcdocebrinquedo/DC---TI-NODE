import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatIconModule } from '@angular/material/icon';
import { Subscription } from 'rxjs';
import { ToastService, ToastItem } from '../../services/toast.service';

@Component({
  selector: 'app-toast-container',
  standalone: true,
  imports: [CommonModule, MatIconModule],
  template: `
    <div class="toast-stack" *ngIf="toasts.length > 0">
      <div *ngFor="let t of toasts" class="toast-card" [ngClass]="'toast-' + t.type">
        <mat-icon class="toast-icon">{{ getIcon(t.type) }}</mat-icon>
        <div class="toast-content">
          <div class="toast-title">{{ t.title }}</div>
          <div class="toast-msg" *ngIf="t.message">{{ t.message }}</div>
        </div>
        <button type="button" class="toast-close" (click)="dismiss(t.id)" aria-label="Fechar notificação">
          <mat-icon>close</mat-icon>
        </button>
      </div>
    </div>
  `,
  styles: [`
    .toast-stack {
      position: fixed;
      bottom: 20px;
      right: 20px;
      z-index: 2000;
      display: flex;
      flex-direction: column;
      gap: 10px;
      max-width: 360px;
      width: calc(100vw - 32px);
      pointer-events: none;
    }
    .toast-card {
      pointer-events: auto;
      display: flex;
      align-items: flex-start;
      gap: 10px;
      padding: 12px 14px;
      border-radius: 12px;
      background: var(--color-surface);
      color: var(--color-text-main);
      border: 1px solid var(--color-border);
      box-shadow: 0 12px 28px rgba(15, 23, 42, 0.16);
      backdrop-filter: blur(10px);
      animation: toastIn 0.2s cubic-bezier(0.16, 1, 0.3, 1);
    }
    @keyframes toastIn {
      from { opacity: 0; transform: translateY(10px) scale(0.97); }
      to { opacity: 1; transform: translateY(0) scale(1); }
    }
    .toast-icon {
      font-size: 18px;
      width: 18px;
      height: 18px;
      margin-top: 1px;
      flex-shrink: 0;
    }
    .toast-success .toast-icon { color: #10b981; }
    .toast-info .toast-icon { color: #3b82f6; }
    .toast-warning .toast-icon { color: #f59e0b; }
    .toast-error .toast-icon { color: #ef4444; }
    .toast-content {
      flex: 1;
      min-width: 0;
    }
    .toast-title {
      font-size: 13px;
      font-weight: 700;
      line-height: 1.3;
    }
    .toast-msg {
      font-size: 12px;
      color: var(--color-text-muted);
      margin-top: 2px;
      line-height: 1.35;
    }
    .toast-close {
      background: transparent;
      border: none;
      color: var(--color-text-muted);
      cursor: pointer;
      padding: 2px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border-radius: 6px;
    }
    .toast-close:hover {
      background: var(--color-surface-subtle);
      color: var(--color-text-main);
    }
    .toast-close mat-icon {
      font-size: 15px;
      width: 15px;
      height: 15px;
    }
  `]
})
export class ToastContainerComponent implements OnInit, OnDestroy {
  private sub?: Subscription;

  constructor(private toastService: ToastService, private cdr: ChangeDetectorRef) {}

  get toasts(): ToastItem[] {
    return this.toastService.toasts;
  }

  ngOnInit(): void {
    this.sub = this.toastService.changed$.subscribe(() => this.cdr.detectChanges());
  }

  ngOnDestroy(): void {
    this.sub?.unsubscribe();
  }

  dismiss(id: number): void {
    this.toastService.dismiss(id);
  }

  getIcon(type: ToastItem['type']): string {
    switch (type) {
      case 'success': return 'check_circle';
      case 'warning': return 'warning_amber';
      case 'error': return 'error_outline';
      default: return 'info';
    }
  }
}
