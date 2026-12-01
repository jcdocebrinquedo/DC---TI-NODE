import { Injectable } from '@angular/core';
import { BehaviorSubject } from 'rxjs';

export interface ActiveTask {
  id: string;
  tabKey: string;
  label: string;
  progress: number | null; // null = indeterminado, 0..100 = determinado
  startedAt: number;
}

declare global {
  interface Window {
    __dcTiActiveTasks?: Array<{
      id: string;
      tabKey: string;
      label: string;
      progress: number | null;
    }>;
  }
}

@Injectable({
  providedIn: 'root'
})
export class BackgroundTasksService {
  private readonly tasks = new Map<string, ActiveTask>();
  readonly tasksChanged$ = new BehaviorSubject<number>(0);

  startTask(id: string, tabKey: string, label: string, progress: number | null = null): void {
    this.tasks.set(id, {
      id,
      tabKey,
      label,
      progress,
      startedAt: Date.now()
    });
    this.syncAndNotify();
  }

  updateTask(id: string, progress: number | null, label?: string): void {
    const existing = this.tasks.get(id);
    if (!existing) return;
    existing.progress = progress;
    if (label) {
      existing.label = label;
    }
    this.syncAndNotify();
  }

  endTask(id: string): void {
    if (this.tasks.delete(id)) {
      this.syncAndNotify();
    }
  }

  isTabRunning(tabKey: string): boolean {
    for (const task of this.tasks.values()) {
      if (task.tabKey === tabKey) {
        return true;
      }
    }
    return false;
  }

  getTabProgress(tabKey: string): number | null {
    let determinate: number | null = null;
    for (const task of this.tasks.values()) {
      if (task.tabKey === tabKey && task.progress !== null) {
        determinate = task.progress;
      }
    }
    return determinate;
  }

  getActiveTasks(): ActiveTask[] {
    return Array.from(this.tasks.values());
  }

  hasActiveTasks(): boolean {
    return this.tasks.size > 0;
  }

  private syncAndNotify(): void {
    if (typeof window !== 'undefined') {
      window.__dcTiActiveTasks = Array.from(this.tasks.values()).map((t) => ({
        id: t.id,
        tabKey: t.tabKey,
        label: t.label,
        progress: t.progress
      }));
    }
    this.tasksChanged$.next(this.tasksChanged$.value + 1);
  }
}
