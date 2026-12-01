import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { Observable, interval, startWith, switchMap, map, takeWhile, tap, finalize } from 'rxjs';
import { BackgroundTasksService } from './background-tasks.service';

export interface JobLogEntry {
  time: string;
  level: 'info' | 'success' | 'warning' | 'error';
  text: string;
}

export interface JobStatus<T = any> {
  id: string;
  title: string;
  status: 'running' | 'completed' | 'failed';
  progress: number;
  message: string;
  eta_text?: string;
  current_file?: string;
  current_folder?: string;
  speed_text?: string;
  transferred_text?: string;
  logs?: JobLogEntry[];
  result: T | null;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}

@Injectable({
  providedIn: 'root'
})
export class JobPollingService {
  constructor(
    private http: HttpClient,
    private router: Router,
    private tasks: BackgroundTasksService
  ) {}

  pollJob<T = any>(jobId: string, intervalMs: number = 800, tabKey?: string): Observable<JobStatus<T>> {
    const resolvedTab = tabKey || this.router.url.split('?')[0].replace(/^\/+/, '') || 'dashboard';
    const taskId = `job:${jobId}`;
    this.tasks.startTask(taskId, resolvedTab, 'Executando operação...', 0);

    return interval(intervalMs).pipe(
      startWith(0),
      switchMap(() => this.http.get<{ ok: boolean; data: JobStatus<T> }>(`/api/jobs/${encodeURIComponent(jobId)}`)),
      map(res => res.data),
      tap(job => {
        if (job.status === 'running') {
          this.tasks.updateTask(taskId, typeof job.progress === 'number' ? job.progress : null, job.title || undefined);
        } else {
          this.tasks.endTask(taskId);
        }
      }),
      takeWhile(job => job.status === 'running', true),
      finalize(() => this.tasks.endTask(taskId))
    );
  }
}
