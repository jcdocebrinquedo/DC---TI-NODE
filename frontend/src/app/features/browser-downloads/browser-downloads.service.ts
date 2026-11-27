import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

export interface BrowserPolicyStatus {
  browser: string;
  key: string;
  regPath: string;
  configured?: boolean;
  downloadDirectory?: string | null;
  applied?: boolean;
  removed?: boolean;
  hadKey?: boolean;
  error?: string | null;
}

export interface FirefoxProfileInfo {
  name: string;
  path: string;
  userJsPath: string;
  hasUserJs: boolean;
  folderList: number | null;
  downloadDir: string | null;
}

export interface RunningBrowserProcess {
  processName: string;
  count: number;
}

export interface BrowserDriveInfo {
  letter: string;
  root: string;
  label: string;
  driveType: string;
  totalBytes: number;
  freeBytes: number;
  freeFormatted: string;
  totalFormatted: string;
  freePercent: number;
  isSystem: boolean;
}

export interface BrowserDownloadsInspectResult {
  success: boolean;
  action: string;
  isAdmin: boolean;
  targetPath: string;
  knownFolder: {
    raw: string;
    expanded: string;
  };
  appliedPolicies: BrowserPolicyStatus[];
  firefox: {
    profilesRoot: string;
    exists: boolean;
    profiles: FirefoxProfileInfo[];
  };
  firefoxProfiles: number;
  runningBrowsers: RunningBrowserProcess[];
  drives: BrowserDriveInfo[];
  inspectedAtLocal: string;
}

export interface BrowserDownloadsApplyPayload {
  targetPath: string;
  createDirectory: boolean;
  applyChromiumPolicies: boolean;
  updateFirefox: boolean;
  closeBrowsers: boolean;
}

export interface BrowserDownloadsExecutionResult {
  success: boolean;
  action: 'Apply' | 'Restore';
  targetPath: string;
  knownFolder: {
    updated: boolean;
    path: string;
    expandedPath: string | null;
    error: string | null;
  };
  appliedPolicies: BrowserPolicyStatus[];
  firefoxProfiles: number;
  firefoxDetails: {
    profilesFound: number;
    updatedCount: number;
    profiles: Array<{ name: string; userJsPath: string; status: string }>;
    errors: string[];
  };
  closedProcesses: RunningBrowserProcess[];
  errors: string[];
  executedAtLocal: string;
}

@Injectable({
  providedIn: 'root'
})
export class BrowserDownloadsService {
  private readonly apiBase = '/api/browser-downloads';

  constructor(private http: HttpClient) {}

  inspect(): Observable<{ ok: boolean; data: BrowserDownloadsInspectResult }> {
    return this.http.get<{ ok: boolean; data: BrowserDownloadsInspectResult }>(`${this.apiBase}/inspect`);
  }

  browseFolder(initialPath = ''): Observable<{ ok: boolean; data: { cancelled: boolean; path: string | null } }> {
    return this.http.post<{ ok: boolean; data: { cancelled: boolean; path: string | null } }>(`${this.apiBase}/browse`, {
      initialPath
    });
  }

  apply(payload: BrowserDownloadsApplyPayload): Observable<{ ok: boolean; data: BrowserDownloadsExecutionResult }> {
    return this.http.post<{ ok: boolean; data: BrowserDownloadsExecutionResult }>(`${this.apiBase}/apply`, payload);
  }

  restore(closeBrowsers: boolean): Observable<{ ok: boolean; data: BrowserDownloadsExecutionResult }> {
    return this.http.post<{ ok: boolean; data: BrowserDownloadsExecutionResult }>(`${this.apiBase}/restore`, {
      closeBrowsers
    });
  }
}
