import type { Bookmark, BookmarkCategory, Folder, Note, NoteFormat } from '../types';
import {
  isAuthenticatedSession,
  refreshLocalCacheSummary,
} from '../composables/useAuth';
import {
  type WorkspaceResponseData,
  type ServerSearchResponseData,
  apiGetWorkspace,
  apiGetNoteDetail,
  apiCreateNote,
  apiUpdateNote,
  apiDuplicateNote,
  apiDeleteNote,
  apiBatchNotes,
  apiEmptyTrash,
  apiSearchWorkspace,
  apiExportFullBackup,
  apiSaveFolders,
  apiDeleteFolder,
  apiSaveFrequentFolders,
  apiSaveBookmarks,
  apiDeleteBookmark,
  apiBatchBookmarks,
  apiReorderBookmarks,
  apiSaveBookmarkCategories,
  apiDeleteBookmarkCategory,
  apiSaveUserSetting,
} from './serverApi';
import {
  localGetWorkspace,
  localGetNoteDetail,
  localCreateNote,
  localUpdateNote,
  localDuplicateNote,
  localDeleteNote,
  localBatchNotes,
  localEmptyTrash,
  localSearchWorkspace,
  exportLocalCacheAsBackupPayload,
  localSaveFolders,
  localDeleteFolder,
  localSaveFrequentFolders,
  localSaveBookmarks,
  localDeleteBookmark,
  localBatchBookmarks,
  localReorderBookmarks,
  localSaveBookmarkCategories,
  localDeleteBookmarkCategory,
  localSaveUserSetting,
} from './localCacheStore';

/**
 * Dual-mode storage router:
 * - Authenticated user -> Server SQL database via authenticated /api/* endpoints
 * - Guest (unauthenticated) -> Browser localStorage cache (zero protected API calls)
 */

export async function storageGetWorkspace(): Promise<WorkspaceResponseData> {
  if (isAuthenticatedSession()) {
    return apiGetWorkspace();
  }
  const data = localGetWorkspace();
  refreshLocalCacheSummary();
  return data;
}

export async function storageGetNoteDetail(noteId: string): Promise<Note> {
  if (isAuthenticatedSession()) {
    return apiGetNoteDetail(noteId);
  }
  const found = localGetNoteDetail(noteId);
  if (!found) {
    throw new Error('本地缓存中未找到该笔记');
  }
  return found;
}

export async function storageCreateNote(payload: {
  title: string;
  content: string;
  folderId: string;
  format: NoteFormat;
  tags?: string[];
  isStarred?: boolean;
  previewSvg?: string;
}): Promise<Note> {
  if (isAuthenticatedSession()) {
    return apiCreateNote(payload);
  }
  const created = localCreateNote(payload);
  refreshLocalCacheSummary();
  return created;
}

export async function storageUpdateNote(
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
  if (isAuthenticatedSession()) {
    return apiUpdateNote(noteId, updates, options);
  }
  const updated = localUpdateNote(noteId, updates);
  refreshLocalCacheSummary();
  if (!updated) {
    throw new Error('本地缓存中未找到该笔记');
  }
  return updated;
}

export async function storageDuplicateNote(noteId: string): Promise<Note> {
  if (isAuthenticatedSession()) {
    return apiDuplicateNote(noteId);
  }
  const copy = localDuplicateNote(noteId);
  refreshLocalCacheSummary();
  if (!copy) {
    throw new Error('源笔记不存在');
  }
  return copy;
}

export async function storageDeleteNote(noteId: string, permanent = false): Promise<void> {
  if (isAuthenticatedSession()) {
    return apiDeleteNote(noteId, permanent);
  }
  localDeleteNote(noteId, permanent);
  refreshLocalCacheSummary();
}

export async function storageBatchNotes(payload: {
  operation: 'move' | 'star' | 'trash' | 'restore' | 'permanent_delete';
  noteIds: string[];
  folderId?: string;
  isStarred?: boolean;
}): Promise<{ affectedIds: string[]; updatedAt: string; updatedAtMs: number }> {
  if (isAuthenticatedSession()) {
    return apiBatchNotes(payload);
  }
  const res = localBatchNotes(payload);
  refreshLocalCacheSummary();
  return res;
}

export async function storageEmptyTrash(): Promise<{ deletedCount: number; deletedIds: string[] }> {
  if (isAuthenticatedSession()) {
    return apiEmptyTrash();
  }
  const res = localEmptyTrash();
  refreshLocalCacheSummary();
  return res;
}

export async function storageSearchWorkspace(
  query: string,
  signal?: AbortSignal
): Promise<ServerSearchResponseData> {
  if (isAuthenticatedSession()) {
    return apiSearchWorkspace(query, signal);
  }
  return localSearchWorkspace(query);
}

export async function storageExportFullBackup(): Promise<any> {
  if (isAuthenticatedSession()) {
    return apiExportFullBackup();
  }
  return exportLocalCacheAsBackupPayload();
}

export async function storageSaveFolders(folders: Partial<Folder>[]): Promise<Folder[]> {
  if (isAuthenticatedSession()) {
    return apiSaveFolders(folders);
  }
  const saved = localSaveFolders(folders);
  refreshLocalCacheSummary();
  return saved;
}

export async function storageDeleteFolder(
  folderId: string
): Promise<{ deletedFolderIds: string[]; trashedNoteIds: string[] }> {
  if (isAuthenticatedSession()) {
    return apiDeleteFolder(folderId);
  }
  const res = localDeleteFolder(folderId);
  refreshLocalCacheSummary();
  return res;
}

export async function storageSaveFrequentFolders(frequentFolderIds: string[]): Promise<string[]> {
  if (isAuthenticatedSession()) {
    return apiSaveFrequentFolders(frequentFolderIds);
  }
  const saved = localSaveFrequentFolders(frequentFolderIds);
  refreshLocalCacheSummary();
  return saved;
}

export async function storageSaveBookmarks(bookmarks: Partial<Bookmark>[]): Promise<Bookmark[]> {
  if (isAuthenticatedSession()) {
    return apiSaveBookmarks(bookmarks);
  }
  const saved = localSaveBookmarks(bookmarks);
  refreshLocalCacheSummary();
  return saved;
}

export async function storageDeleteBookmark(bookmarkId: string): Promise<void> {
  if (isAuthenticatedSession()) {
    return apiDeleteBookmark(bookmarkId);
  }
  localDeleteBookmark(bookmarkId);
  refreshLocalCacheSummary();
}

export async function storageBatchBookmarks(payload: {
  operation: 'move' | 'pin' | 'delete';
  bookmarkIds: string[];
  categoryId?: string;
  isPinned?: boolean;
}): Promise<string[]> {
  if (isAuthenticatedSession()) {
    return apiBatchBookmarks(payload);
  }
  const res = localBatchBookmarks(payload);
  refreshLocalCacheSummary();
  return res;
}

export async function storageReorderBookmarks(
  orders: Array<{ id: string; order: number; isPinned?: boolean }>
): Promise<void> {
  if (isAuthenticatedSession()) {
    return apiReorderBookmarks(orders);
  }
  localReorderBookmarks(orders);
  refreshLocalCacheSummary();
}

export async function storageSaveBookmarkCategories(
  categories: Partial<BookmarkCategory>[]
): Promise<BookmarkCategory[]> {
  if (isAuthenticatedSession()) {
    return apiSaveBookmarkCategories(categories);
  }
  const saved = localSaveBookmarkCategories(categories);
  refreshLocalCacheSummary();
  return saved;
}

export async function storageDeleteBookmarkCategory(
  categoryId: string
): Promise<{ deletedCategoryIds: string[]; fallbackCategoryId: string }> {
  if (isAuthenticatedSession()) {
    return apiDeleteBookmarkCategory(categoryId);
  }
  const res = localDeleteBookmarkCategory(categoryId);
  refreshLocalCacheSummary();
  return res;
}

export async function storageSaveUserSetting(key: string, value: string): Promise<void> {
  if (isAuthenticatedSession()) {
    return apiSaveUserSetting(key, value);
  }
  localSaveUserSetting(key, value);
}
