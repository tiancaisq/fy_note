import type { Bookmark, BookmarkCategory, Folder, Note, NoteFormat } from '../types';

export interface WorkspaceResponseData {
  folders: Folder[];
  frequentFolderIds: string[];
  notes: Note[];
  tags: string[];
  bookmarkCategories: BookmarkCategory[];
  bookmarks: Bookmark[];
  settings: Record<string, string>;
  serverTime: number;
}

export interface ServerSearchResponseData {
  notes: Array<{
    note: Note;
    matchedContentSnippet?: string;
  }>;
  bookmarks: Bookmark[];
}

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  role: 'admin' | 'user';
  createdAt: string;
}

export interface AuthStatusData {
  initialized: boolean;
  envAdminConfigured: boolean;
  authenticated: boolean;
  user: AuthUser | null;
}

export interface AuthSessionData {
  user: AuthUser;
  token: string;
  expiresAtMs: number;
}

export interface ApiResponse<T = any> {
  code: number;
  success: boolean;
  message?: string;
  data?: T;
  serverTime?: number;
}

const API_BASE = ((import.meta as any).env?.VITE_API_BASE_URL || '/api').replace(/\/+$/, '');

// Session token held strictly in JS memory (never persisted in localStorage / sessionStorage)
let inMemorySessionToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setSessionToken(token: string | null): void {
  inMemorySessionToken = token && token.trim() ? token.trim() : null;
}

export function getAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'XMLHttpRequest',
  };
  if (inMemorySessionToken) {
    headers['Authorization'] = `Bearer ${inMemorySessionToken}`;
  }
  return headers;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

async function requestJson<T>(
  endpoint: string,
  options: RequestInit = {},
  skipUnauthorizedHook = false
): Promise<ApiResponse<T>> {
  const url = `${API_BASE}${endpoint.startsWith('/') ? endpoint : '/' + endpoint}`;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...getAuthHeaders(),
    ...((options.headers as Record<string, string>) || {}),
  };
  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const resp = await fetch(url, {
    ...options,
    headers,
    credentials: 'include',
    cache: 'no-store',
  });

  const text = await resp.text();
  let json: ApiResponse<T>;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`服务端返回了无效的响应 (${resp.status})`);
  }

  if (resp.status === 401 && !skipUnauthorizedHook) {
    setSessionToken(null);
    unauthorizedHandler?.();
  }

  if (!resp.ok || !json.success) {
    throw new Error(json.message || `服务端请求失败 (${resp.status})`);
  }
  return json;
}

// ==========================================
// Authentication (Server-Side Sessions)
// ==========================================
export async function apiGetAuthStatus(): Promise<AuthStatusData> {
  const res = await requestJson<AuthStatusData>('/auth/status', { method: 'GET' }, true);
  if (!res.data) {
    throw new Error('获取登录状态失败');
  }
  return res.data;
}

export async function apiSetupAdmin(payload: {
  username: string;
  password: string;
  displayName?: string;
}): Promise<AuthSessionData> {
  const res = await requestJson<AuthSessionData>(
    '/auth/setup',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    true
  );
  if (!res.data) throw new Error('初始化管理员失败');
  setSessionToken(res.data.token);
  return res.data;
}

export async function apiLogin(payload: {
  username: string;
  password: string;
}): Promise<AuthSessionData> {
  const res = await requestJson<AuthSessionData>(
    '/auth/login',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    true
  );
  if (!res.data) throw new Error('登录失败');
  setSessionToken(res.data.token);
  return res.data;
}

export async function apiRegister(payload: {
  username: string;
  password: string;
  displayName?: string;
}): Promise<AuthSessionData> {
  const res = await requestJson<AuthSessionData>(
    '/auth/register',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    true
  );
  if (!res.data) throw new Error('注册失败');
  setSessionToken(res.data.token);
  return res.data;
}

export async function apiLogout(): Promise<void> {
  try {
    await requestJson('/auth/logout', { method: 'POST' }, true);
  } finally {
    setSessionToken(null);
  }
}

// ==========================================
// Workspace & Health
// ==========================================
export async function apiGetWorkspace(): Promise<WorkspaceResponseData> {
  const res = await requestJson<WorkspaceResponseData>('/workspace', { method: 'GET' });
  if (!res.data) throw new Error('工作区数据为空');
  return res.data;
}

export async function apiPingHealth(): Promise<boolean> {
  try {
    await requestJson('/health', { method: 'GET' });
    return true;
  } catch {
    return false;
  }
}

// ==========================================
// Notes (Metadata & On-Demand Content)
// ==========================================
export async function apiGetNoteDetail(noteId: string): Promise<Note> {
  const res = await requestJson<{ note: Note }>(`/notes/${encodeURIComponent(noteId)}`, {
    method: 'GET',
  });
  if (!res.data?.note) throw new Error('笔记详情加载失败');
  return res.data.note;
}

export async function apiCreateNote(payload: {
  title: string;
  content: string;
  folderId: string;
  format: NoteFormat;
  tags?: string[];
  isStarred?: boolean;
  previewSvg?: string;
}): Promise<Note> {
  const res = await requestJson<{ note: Note }>('/notes', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (!res.data?.note) throw new Error('创建笔记失败');
  return res.data.note;
}

export async function apiUpdateNote(
  noteId: string,
  updates: Partial<{
    title: string;
    folderId: string;
    format: NoteFormat;
    isStarred: boolean;
    isDeleted: boolean;
    tags: string[];
    content: string;
    previewSvg: string;
  }>,
  options?: { keepalive?: boolean }
): Promise<Note> {
  const res = await requestJson<{ note: Note }>(`/notes/${encodeURIComponent(noteId)}`, {
    method: 'PUT',
    body: JSON.stringify(updates),
    keepalive: options?.keepalive,
  });
  if (!res.data?.note) throw new Error('更新笔记失败');
  return res.data.note;
}

export async function apiDuplicateNote(noteId: string): Promise<Note> {
  const res = await requestJson<{ note: Note }>(`/notes/${encodeURIComponent(noteId)}/duplicate`, {
    method: 'POST',
  });
  if (!res.data?.note) throw new Error('复制笔记失败');
  return res.data.note;
}

export async function apiDeleteNote(noteId: string, permanent = false): Promise<void> {
  const suffix = permanent ? '?permanent=1' : '';
  await requestJson(`/notes/${encodeURIComponent(noteId)}${suffix}`, {
    method: 'DELETE',
  });
}

export async function apiBatchNotes(payload: {
  operation: 'move' | 'star' | 'trash' | 'restore' | 'permanent_delete';
  noteIds: string[];
  folderId?: string;
  isStarred?: boolean;
}): Promise<{ affectedIds: string[]; updatedAt: string; updatedAtMs: number }> {
  const res = await requestJson<{ affectedIds: string[]; updatedAt: string; updatedAtMs: number }>(
    '/notes/batch',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
  return res.data || { affectedIds: payload.noteIds, updatedAt: '', updatedAtMs: Date.now() };
}

export async function apiEmptyTrash(): Promise<{ deletedCount: number; deletedIds: string[] }> {
  const res = await requestJson<{ deletedCount: number; deletedIds: string[] }>('/trash/empty', {
    method: 'POST',
  });
  return res.data || { deletedCount: 0, deletedIds: [] };
}

// ==========================================
// Server-Side Full-Text Search & Full Backup Export
// ==========================================
export async function apiSearchWorkspace(
  query: string,
  signal?: AbortSignal
): Promise<ServerSearchResponseData> {
  const res = await requestJson<ServerSearchResponseData>(
    `/search?q=${encodeURIComponent(query)}`,
    { method: 'GET', signal }
  );
  return res.data || { notes: [], bookmarks: [] };
}

export interface BackupImportResult {
  mode: 'merge' | 'replace';
  sourceVersion: string;
  foldersCount: number;
  notesCount: number;
  frequentFoldersCount: number;
  bookmarkCategoriesCount: number;
  bookmarksCount: number;
  skippedBookmarksCount: number;
}

export async function apiExportFullBackup(): Promise<any> {
  const res = await requestJson<any>('/export', { method: 'GET' });
  return res.data;
}

export async function apiImportFullBackup(
  backup: any,
  mode: 'merge' | 'replace' = 'merge'
): Promise<BackupImportResult> {
  const res = await requestJson<BackupImportResult>('/import', {
    method: 'POST',
    body: JSON.stringify({ backup, mode }),
  });
  if (!res.data) {
    throw new Error('服务端未返回导入结果');
  }
  return res.data;
}

// ==========================================
// Folders & Frequent Folders
// ==========================================
export async function apiSaveFolders(folders: Partial<Folder>[]): Promise<Folder[]> {
  const res = await requestJson<{ folders: Folder[] }>('/folders', {
    method: 'POST',
    body: JSON.stringify({ folders }),
  });
  return res.data?.folders || [];
}

export async function apiDeleteFolder(
  folderId: string
): Promise<{ deletedFolderIds: string[]; trashedNoteIds: string[] }> {
  const res = await requestJson<{ deletedFolderIds: string[]; trashedNoteIds: string[] }>(
    `/folders/${encodeURIComponent(folderId)}`,
    { method: 'DELETE' }
  );
  return res.data || { deletedFolderIds: [folderId], trashedNoteIds: [] };
}

export async function apiSaveFrequentFolders(frequentFolderIds: string[]): Promise<string[]> {
  const res = await requestJson<{ frequentFolderIds: string[] }>('/frequent-folders', {
    method: 'PUT',
    body: JSON.stringify({ frequentFolderIds }),
  });
  return res.data?.frequentFolderIds || frequentFolderIds;
}

// ==========================================
// Bookmarks & Bookmark Categories
// ==========================================
export async function apiSaveBookmarks(bookmarks: Partial<Bookmark>[]): Promise<Bookmark[]> {
  const res = await requestJson<{ bookmarks: Bookmark[] }>('/bookmarks', {
    method: 'POST',
    body: JSON.stringify({ bookmarks }),
  });
  return res.data?.bookmarks || [];
}

export async function apiDeleteBookmark(bookmarkId: string): Promise<void> {
  await requestJson(`/bookmarks/${encodeURIComponent(bookmarkId)}`, {
    method: 'DELETE',
  });
}

export async function apiBatchBookmarks(payload: {
  operation: 'move' | 'pin' | 'delete';
  bookmarkIds: string[];
  categoryId?: string;
  isPinned?: boolean;
}): Promise<string[]> {
  const res = await requestJson<{ affectedIds: string[] }>('/bookmarks/batch', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.data?.affectedIds || payload.bookmarkIds;
}

export async function apiReorderBookmarks(
  orders: Array<{ id: string; order: number; isPinned?: boolean }>
): Promise<void> {
  await requestJson('/bookmarks/reorder', {
    method: 'POST',
    body: JSON.stringify({ orders }),
  });
}

export async function apiSaveBookmarkCategories(
  categories: Partial<BookmarkCategory>[]
): Promise<BookmarkCategory[]> {
  const res = await requestJson<{ categories: BookmarkCategory[] }>('/bookmark-categories', {
    method: 'POST',
    body: JSON.stringify({ categories }),
  });
  return res.data?.categories || [];
}

export async function apiDeleteBookmarkCategory(
  categoryId: string
): Promise<{ deletedCategoryIds: string[]; fallbackCategoryId: string }> {
  const res = await requestJson<{ deletedCategoryIds: string[]; fallbackCategoryId: string }>(
    `/bookmark-categories/${encodeURIComponent(categoryId)}`,
    { method: 'DELETE' }
  );
  return res.data || { deletedCategoryIds: [categoryId], fallbackCategoryId: '' };
}

// ==========================================
// User Settings (Server-side Preferences)
// ==========================================
export async function apiSaveUserSetting(key: string, value: string): Promise<void> {
  await requestJson('/settings', {
    method: 'PUT',
    body: JSON.stringify({ key, value }),
  });
}
