import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

export interface LocalUserInfo {
  username: string;
  full_name: string;
  comment: string;
  is_current_user: boolean;
}

export interface UserRenameResult {
  previous_name: string;
  new_name: string;
  full_name_updated: boolean;
  username_updated: boolean;
}

export interface LocalGroupInfo {
  name: string;
  description: string;
}

export interface CreateUserPayload {
  username: string;
  full_name?: string;
  password?: string;
  description?: string;
  is_admin?: boolean;
  password_never_expires?: boolean;
}

export interface CreateUserResult {
  ok: boolean;
  username: string;
  full_name: string;
  is_admin: boolean;
  groups: string[];
}

@Injectable({
  providedIn: 'root'
})
export class UsersService {
  private readonly apiUrl = '/api/system/users';

  constructor(private http: HttpClient) {}

  listUsers(): Observable<{ ok: boolean; data: LocalUserInfo[] }> {
    return this.http.get<{ ok: boolean; data: LocalUserInfo[] }>(this.apiUrl);
  }

  createUser(payload: CreateUserPayload): Observable<{ ok: boolean; data: CreateUserResult }> {
    return this.http.post<{ ok: boolean; data: CreateUserResult }>(`${this.apiUrl}/create`, payload);
  }

  updateUser(target_username: string, new_username?: string, new_full_name?: string): Observable<{ ok: boolean; data: UserRenameResult }> {
    return this.http.post<{ ok: boolean; data: UserRenameResult }>(`${this.apiUrl}/update`, {
      target_username,
      new_username,
      new_full_name
    });
  }

  listGroups(): Observable<{ ok: boolean; data: LocalGroupInfo[] }> {
    return this.http.get<{ ok: boolean; data: LocalGroupInfo[] }>(`${this.apiUrl}/groups`);
  }

  getUserGroups(username: string): Observable<{ ok: boolean; data: string[] }> {
    return this.http.get<{ ok: boolean; data: string[] }>(`${this.apiUrl}/${encodeURIComponent(username)}/groups`);
  }

  setUserGroups(username: string, groups: string[]): Observable<{ ok: boolean; data: { ok: boolean; added: string[]; removed: string[]; current_groups: string[] } }> {
    return this.http.post<{ ok: boolean; data: { ok: boolean; added: string[]; removed: string[]; current_groups: string[] } }>(
      `${this.apiUrl}/${encodeURIComponent(username)}/groups`,
      { groups }
    );
  }

  deleteUser(username: string): Observable<{ ok: boolean; data: { ok: boolean; removed_username: string } }> {
    return this.http.delete<{ ok: boolean; data: { ok: boolean; removed_username: string } }>(
      `${this.apiUrl}/${encodeURIComponent(username)}`
    );
  }
}
