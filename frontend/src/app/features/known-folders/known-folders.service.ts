import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

export type KnownFolderKey = 'downloads' | 'desktop' | 'documents' | 'pictures';

export interface KnownFolderInfo {
  key: KnownFolderKey;
  label: string;
  default_dir_name: string;
  guid: string;
  current_path: string;
  default_path: string;
  registry_raw: string | null;
  source_api: string;
  drive_letter: string;
  exists: boolean;
  is_default: boolean;
  recommended: boolean;
  default_selected: boolean;
  warning_badge: string | null;
  size_bytes: number;
  size_mb: number;
  size_gb: number;
  size_formatted: string;
  file_count: number;
  dir_count: number;
  has_pst_files: boolean;
  pst_files: string[];
  onedrive_synced: boolean;
  onedrive_reason: string | null;
}

export interface LocalDriveInfo {
  letter: string;
  root: string;
  label: string;
  file_system: string;
  drive_type: string;
  total_bytes: number;
  free_bytes: number;
  used_bytes: number;
  total_gb: number;
  free_gb: number;
  used_gb: number;
  free_formatted: string;
  total_formatted: string;
  used_percent: number;
  is_system_drive: boolean;
  hosts_known_folders: boolean;
}

export interface OneDriveStatusInfo {
  installed: boolean;
  process_running: boolean;
  user_folders: string[];
  any_folder_synced: boolean;
  synced_folders: Array<{
    key: KnownFolderKey;
    label: string;
    path: string;
    reason: string | null;
  }>;
}

export interface KnownFoldersInspectState {
  username: string;
  user_domain: string;
  user_profile: string;
  system_drive: string;
  primary_source_drive: LocalDriveInfo | null;
  onedrive: OneDriveStatusInfo;
  folders: KnownFolderInfo[];
  drives: LocalDriveInfo[];
  secondary_drives: LocalDriveInfo[];
  any_non_default: boolean;
  busy: boolean;
  inspected_at_local: string;
}

export interface MigrationMappingItem {
  key: KnownFolderKey;
  label: string;
  default_dir_name: string;
  guid: string;
  source_path: string;
  target_path: string;
  size_bytes: number;
  size_formatted: string;
  file_count: number;
  already_at_target: boolean;
  nested_conflict: boolean;
  onedrive_synced: boolean;
}

export interface MigrationValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  has_onedrive_blocker: boolean;
  onedrive_blockers: Array<{
    key: KnownFolderKey;
    label: string;
    path: string;
    reason: string;
  }>;
  write_permission: {
    writable: boolean;
    checked_dir: string | null;
    error: string | null;
  };
  has_enough_space: boolean;
  target_drive: LocalDriveInfo | null;
  destination_base: string;
  create_subfolders: boolean;
  total_selected_bytes: number;
  total_selected_formatted: string;
  total_files: number;
  mappings: MigrationMappingItem[];
  checked_at_local: string;
}

export interface MigrationRequestPayload {
  folders: KnownFolderKey[];
  destination_base: string;
  create_subfolders: boolean;
  restart_explorer: boolean;
  acknowledge_onedrive?: boolean;
  close_browsers?: boolean;
}

export interface RestoreRequestPayload {
  folders: KnownFolderKey[];
  restart_explorer: boolean;
  acknowledge_onedrive?: boolean;
  close_browsers?: boolean;
}

export interface FolderOperationResultItem {
  key: KnownFolderKey;
  label: string;
  guid: string;
  source_path: string;
  target_path: string;
  verified_path?: string;
  hresult_hex?: string;
  registry_confirmed?: boolean;
  robocopy_exit_code?: number;
  status: 'success' | 'completed_with_warnings' | 'skipped' | 'error';
  message: string;
  locked_files: string[];
  pointer_updated: boolean;
}

export interface MigrationExecutionReport {
  ok: boolean;
  is_restore: boolean;
  succeeded_count: number;
  failed_count: number;
  total_moved_bytes: number;
  total_moved_formatted: string;
  total_moved_files: number;
  locked_files: string[];
  explorer_restarted: boolean;
  duration_seconds: number;
  executed_at_local: string;
  results: FolderOperationResultItem[];
}

@Injectable({
  providedIn: 'root'
})
export class KnownFoldersService {
  private readonly apiBase = '/api/known-folders';

  constructor(private http: HttpClient) {}

  inspect(): Observable<{ ok: boolean; data: KnownFoldersInspectState }> {
    return this.http.get<{ ok: boolean; data: KnownFoldersInspectState }>(`${this.apiBase}/inspect`);
  }

  validate(payload: MigrationRequestPayload): Observable<{ ok: boolean; data: MigrationValidationResult }> {
    return this.http.post<{ ok: boolean; data: MigrationValidationResult }>(`${this.apiBase}/validate`, payload);
  }

  browseFolder(initialPath = ''): Observable<{ ok: boolean; data: { cancelled: boolean; path: string | null } }> {
    return this.http.post<{ ok: boolean; data: { cancelled: boolean; path: string | null } }>(`${this.apiBase}/browse`, {
      initial_path: initialPath
    });
  }

  startMigrationAsync(payload: MigrationRequestPayload): Observable<{ ok: boolean; data: { job_id: string } }> {
    return this.http.post<{ ok: boolean; data: { job_id: string } }>(`${this.apiBase}/migrate-async`, payload);
  }

  startRestoreAsync(payload: RestoreRequestPayload): Observable<{ ok: boolean; data: { job_id: string } }> {
    return this.http.post<{ ok: boolean; data: { job_id: string } }>(`${this.apiBase}/restore-async`, payload);
  }

  openInExplorer(folderPath: string): Observable<{ ok: boolean; data: { opened: string } }> {
    return this.http.post<{ ok: boolean; data: { opened: string } }>('/api/service-order/open-file', {
      path: folderPath
    });
  }
}
