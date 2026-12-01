import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { PrinterItem } from '../../core/services/system-features.service';

export interface PrinterDriverItem {
  id: string;
  model: string;
  modelCode: string;
  windowsVersion: 'w10' | 'w11';
  windowsLabel: string;
  fileName: string;
  sizeLabel: string;
  uncPath: string;
  recommended: boolean;
}

export interface PrinterDriversCatalog {
  sharePath: string;
  folderPath: string;
  buildNumber: number;
  isWindows11: boolean;
  detectedWindows: 'w10' | 'w11';
  detectedWindowsLabel: string;
  drivers: PrinterDriverItem[];
}

export interface LaunchDriverResponse {
  ok: boolean;
  target_path: string;
  message: string;
  driver: PrinterDriverItem;
  userSetup?: {
    ok: boolean;
    username: string;
    created: boolean;
    adminGroup: string;
  } | null;
  autoShareWatching?: boolean;
}

export interface Hl1202AutoShareState {
  status: 'idle' | 'watching' | 'shared' | 'timeout' | 'error';
  message: string;
  sharedPrinters: Array<{ name: string; shareName: string; driverName: string }>;
  error: string | null;
}

export interface RegisteredSharedPrinter {
  id: string;
  name: string;
  ip: string;
  lastShareName: string | null;
  lastConnectedAt: string | null;
  createdAt: string;
}

export interface ConnectSharedPrinterResponse {
  ok: boolean;
  ip: string;
  discovered: string[];
  installed: Array<{ shareName: string; uncPath: string; method: string }>;
  errors: string[];
}

@Injectable({
  providedIn: 'root'
})
export class PrintersService {
  private readonly apiBase = '/api/printers';

  constructor(private http: HttpClient) {}

  listPrinters(): Observable<{ ok: boolean; data: PrinterItem[] }> {
    return this.http.get<{ ok: boolean; data: PrinterItem[] }>(this.apiBase);
  }

  clearQueue(name: string): Observable<{ ok: boolean; data: { ok: boolean; printer: string; cleared_jobs: number } }> {
    return this.http.post<{ ok: boolean; data: { ok: boolean; printer: string; cleared_jobs: number } }>(
      `${this.apiBase}/clear-queue`,
      { name }
    );
  }

  setDefault(name: string): Observable<{ ok: boolean; data: { ok: boolean; printer: string } }> {
    return this.http.post<{ ok: boolean; data: { ok: boolean; printer: string } }>(`${this.apiBase}/set-default`, {
      name
    });
  }

  printTestPage(name: string): Observable<{ ok: boolean; data: { ok: boolean; printer: string } }> {
    return this.http.post<{ ok: boolean; data: { ok: boolean; printer: string } }>(`${this.apiBase}/test-page`, {
      name
    });
  }

  getDriversCatalog(): Observable<{ ok: boolean; data: PrinterDriversCatalog }> {
    return this.http.get<{ ok: boolean; data: PrinterDriversCatalog }>(`${this.apiBase}/drivers`);
  }

  installDriver(driverId: string): Observable<{ ok: boolean; data: LaunchDriverResponse }> {
    return this.http.post<{ ok: boolean; data: LaunchDriverResponse }>(`${this.apiBase}/drivers/install`, {
      driverId
    });
  }

  openDriversFolder(): Observable<{ ok: boolean; data: { ok: boolean; target_path: string; message: string } }> {
    return this.http.post<{ ok: boolean; data: { ok: boolean; target_path: string; message: string } }>(
      `${this.apiBase}/drivers/open-folder`,
      {}
    );
  }

  getHl1202ShareStatus(): Observable<{ ok: boolean; data: Hl1202AutoShareState }> {
    return this.http.get<{ ok: boolean; data: Hl1202AutoShareState }>(`${this.apiBase}/hl1202-share-status`);
  }

  shareHl1202Now(): Observable<{
    ok: boolean;
    data: { ok: boolean; found: boolean; shared?: Array<{ name: string; shareName: string }>; error?: string };
  }> {
    return this.http.post<{
      ok: boolean;
      data: { ok: boolean; found: boolean; shared?: Array<{ name: string; shareName: string }>; error?: string };
    }>(`${this.apiBase}/hl1202-share-now`, {});
  }

  listRegisteredSharedPrinters(): Observable<{ ok: boolean; data: RegisteredSharedPrinter[] }> {
    return this.http.get<{ ok: boolean; data: RegisteredSharedPrinter[] }>(`${this.apiBase}/shared`);
  }

  registerSharedPrinter(payload: { name: string; ip: string }): Observable<{ ok: boolean; data: RegisteredSharedPrinter }> {
    return this.http.post<{ ok: boolean; data: RegisteredSharedPrinter }>(`${this.apiBase}/shared`, payload);
  }

  updateRegisteredSharedPrinter(
    id: string,
    payload: { name: string; ip: string; lastShareName?: string | null }
  ): Observable<{ ok: boolean; data: RegisteredSharedPrinter }> {
    return this.http.put<{ ok: boolean; data: RegisteredSharedPrinter }>(
      `${this.apiBase}/shared/${encodeURIComponent(id)}`,
      payload
    );
  }

  removeRegisteredSharedPrinter(id: string): Observable<{ ok: boolean; data: { removed: boolean } }> {
    return this.http.delete<{ ok: boolean; data: { removed: boolean } }>(`${this.apiBase}/shared/${encodeURIComponent(id)}`);
  }

  connectSharedPrinter(payload: {
    ip: string;
    id?: string;
    shareName?: string;
  }): Observable<{ ok: boolean; data: ConnectSharedPrinterResponse }> {
    return this.http.post<{ ok: boolean; data: ConnectSharedPrinterResponse }>(`${this.apiBase}/shared/connect`, payload);
  }
}
