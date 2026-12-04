import type { Bookmark, BookmarkCategory, Folder, Note, NoteFormat } from '../types';
import type { ServerSearchResponseData, WorkspaceResponseData } from './serverApi';

const LOCAL_STORAGE_KEY = 'fengye_guest_workspace_v1';
const DEFAULT_LOCAL_FOLDER_ID = 'local-folder-root';
const DEFAULT_LOCAL_FOLDER_NAME = '本地笔记';
const LEGACY_DEFAULT_LOCAL_FOLDER_NAME = '我的笔记';

export interface LocalWorkspaceStore {
  version: string;
  hasUserMutations: boolean;
  updatedAt: number;
  folders: Folder[];
  frequentFolderIds: string[];
  notes: Note[];
  bookmarkCategories: BookmarkCategory[];
  bookmarks: Bookmark[];
  settings: Record<string, string>;
}

export interface LocalCacheSummary {
  hasData: boolean;
  foldersCount: number;
  notesCount: number;
  trashedNotesCount: number;
  bookmarkCategoriesCount: number;
  bookmarksCount: number;
  updatedAt: number;
}

function formatDateTime(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function genLocalId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-local-${Date.now()}-${rand}`;
}

function stripToPlainText(content: string, format: NoteFormat): string {
  if (!content) return '';
  if (format === 'mindmap') {
    try {
      const parsed = JSON.parse(content);
      const texts: string[] = [];
      const walk = (node: any) => {
        if (!node || typeof node !== 'object') return;
        if (typeof node.data?.text === 'string' && node.data.text.trim()) {
          texts.push(node.data.text.trim());
        }
        if (typeof node.data?.note === 'string' && node.data.note.trim()) {
          texts.push(node.data.note.trim());
        }
        if (Array.isArray(node.children)) {
          node.children.forEach(walk);
        }
      };
      walk(parsed.root || parsed);
      return texts.join(' ').replace(/\s+/g, ' ').trim();
    } catch {
      return content.replace(/\s+/g, ' ').trim();
    }
  }
  if (format === 'drawio') {
    return content
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  return content
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/```[^\n]*\n?|```/g, ' '))
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~|-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function computeSummaryAndWordCount(content: string, format: NoteFormat): {
  plainText: string;
  summary: string;
  wordCount: number;
} {
  const plainText = stripToPlainText(content, format);
  return {
    plainText,
    summary: plainText.slice(0, 140),
    wordCount: plainText.replace(/\s+/g, '').length,
  };
}

function createEmptyStore(): LocalWorkspaceStore {
  const nowStr = formatDateTime();
  const nowMs = Date.now();
  return {
    version: '4.0.0-local',
    hasUserMutations: false,
    updatedAt: nowMs,
    folders: [
      {
        id: DEFAULT_LOCAL_FOLDER_ID,
        name: DEFAULT_LOCAL_FOLDER_NAME,
        parentId: null,
        order: 1,
        isOpen: true,
        createdAt: nowStr,
        updatedAt: nowStr,
        updatedAtMs: nowMs,
      },
    ],
    frequentFolderIds: [],
    notes: [],
    bookmarkCategories: [],
    bookmarks: [],
    settings: {},
  };
}

function readRawStore(): LocalWorkspaceStore | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      version: String(parsed.version || '4.0.0-local'),
      hasUserMutations: Boolean(parsed.hasUserMutations),
      updatedAt: Number(parsed.updatedAt) || Date.now(),
      folders: Array.isArray(parsed.folders) ? parsed.folders : [],
      frequentFolderIds: Array.isArray(parsed.frequentFolderIds) ? parsed.frequentFolderIds : [],
      notes: Array.isArray(parsed.notes) ? parsed.notes : [],
      bookmarkCategories: Array.isArray(parsed.bookmarkCategories) ? parsed.bookmarkCategories : [],
      bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : [],
      settings: parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : {},
    };
  } catch {
    return null;
  }
}

function readStoreOrDefault(): LocalWorkspaceStore {
  const existing = readRawStore();
  if (!existing) return createEmptyStore();
  if (existing.folders.length === 0) {
    const empty = createEmptyStore();
    existing.folders = empty.folders;
  } else if (!existing.hasUserMutations) {
    existing.folders = existing.folders.map((f) =>
      f.id === DEFAULT_LOCAL_FOLDER_ID && !f.parentId && f.name === LEGACY_DEFAULT_LOCAL_FOLDER_NAME
        ? { ...f, name: DEFAULT_LOCAL_FOLDER_NAME }
        : f
    );
  }
  return existing;
}

function writeStore(store: LocalWorkspaceStore, markMutated = true): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (markMutated) {
      store.hasUserMutations = true;
    }
    store.updatedAt = Date.now();
    window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(store));
  } catch (err: any) {
    if (err?.name === 'QuotaExceededError') {
      throw new Error('浏览器本地缓存空间已满，建议登录账号同步至云端或导出备份');
    }
    throw new Error('写入本地缓存失败，请检查浏览器存储权限');
  }
}

export function getLocalCacheSummary(): LocalCacheSummary {
  const raw = readRawStore();
  if (!raw) {
    return {
      hasData: false,
      foldersCount: 0,
      notesCount: 0,
      trashedNotesCount: 0,
      bookmarkCategoriesCount: 0,
      bookmarksCount: 0,
      updatedAt: 0,
    };
  }

  const activeNotes = raw.notes.filter((n) => !n.isDeleted);
  const trashedNotes = raw.notes.filter((n) => n.isDeleted);
  const customFolders = raw.folders.filter(
    (f) =>
      !(
        f.id === DEFAULT_LOCAL_FOLDER_ID &&
        !f.parentId &&
        (f.name === DEFAULT_LOCAL_FOLDER_NAME || f.name === LEGACY_DEFAULT_LOCAL_FOLDER_NAME)
      )
  );

  const hasMeaningfulContent =
    raw.notes.length > 0 ||
    raw.bookmarks.length > 0 ||
    raw.bookmarkCategories.length > 0 ||
    (raw.hasUserMutations && customFolders.length > 0);

  return {
    hasData: hasMeaningfulContent,
    foldersCount: raw.folders.length,
    notesCount: activeNotes.length,
    trashedNotesCount: trashedNotes.length,
    bookmarkCategoriesCount: raw.bookmarkCategories.length,
    bookmarksCount: raw.bookmarks.length,
    updatedAt: raw.updatedAt,
  };
}

export function exportLocalCacheAsBackupPayload(): Record<string, any> {
  const store = readStoreOrDefault();
  return {
    version: '4.0.0-local',
    exportedAt: new Date().toISOString(),
    folders: store.folders,
    frequentFolderIds: store.frequentFolderIds,
    notes: store.notes.map((n) => ({
      ...n,
      content: n.content ?? '',
    })),
    bookmarkCategories: store.bookmarkCategories,
    bookmarks: store.bookmarks,
    settings: store.settings,
  };
}

export function clearLocalCache(): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(LOCAL_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

// ==========================================
// Local Workspace Operations (Mirroring serverApi.ts)
// ==========================================
export function localGetWorkspace(): WorkspaceResponseData {
  const store = readStoreOrDefault();
  const tagSet = new Set<string>();
  store.notes.forEach((n) => {
    if (Array.isArray(n.tags)) {
      n.tags.forEach((t) => {
        if (t && t.trim()) tagSet.add(t.trim());
      });
    }
  });

  return {
    folders: store.folders.map((f) => ({ ...f })),
    frequentFolderIds: [...store.frequentFolderIds],
    notes: store.notes.map((n) => ({ ...n, contentLoaded: true })),
    tags: Array.from(tagSet),
    bookmarkCategories: store.bookmarkCategories.map((c) => ({ ...c })),
    bookmarks: store.bookmarks.map((b) => ({ ...b })),
    settings: { ...store.settings },
    serverTime: Date.now(),
  };
}

export function localGetNoteDetail(noteId: string): Note | null {
  const store = readStoreOrDefault();
  const found = store.notes.find((n) => n.id === noteId);
  if (!found) return null;
  return { ...found, content: found.content ?? '', contentLoaded: true };
}

export function localCreateNote(payload: {
  title: string;
  content: string;
  folderId: string;
  format: NoteFormat;
  tags?: string[];
  isStarred?: boolean;
  previewSvg?: string;
}): Note {
  const store = readStoreOrDefault();
  const nowStr = formatDateTime();
  const nowMs = Date.now();

  let targetFolderId = payload.folderId || '';
  if (!targetFolderId || !store.folders.some((f) => f.id === targetFolderId)) {
    targetFolderId = store.folders[0]?.id || DEFAULT_LOCAL_FOLDER_ID;
  }

  const format: NoteFormat = payload.format || 'markdown';
  const content = typeof payload.content === 'string' ? payload.content : '';
  const { summary, wordCount } = computeSummaryAndWordCount(content, format);

  const created: Note = {
    id: genLocalId('note'),
    title: (payload.title || '').trim() || '无标题笔记',
    content,
    summary,
    wordCount,
    folderId: targetFolderId,
    format,
    type: format === 'mindmap' || format === 'drawio' ? format : 'markdown',
    tags: Array.isArray(payload.tags) ? Array.from(new Set(payload.tags.filter(Boolean))) : [],
    isStarred: Boolean(payload.isStarred),
    isDeleted: false,
    previewSvg: payload.previewSvg,
    contentLoaded: true,
    createdAt: nowStr,
    updatedAt: nowStr,
    updatedAtMs: nowMs,
  };

  store.notes.unshift(created);
  writeStore(store, true);
  return { ...created };
}

export function localUpdateNote(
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
  }>
): Note | null {
  const store = readStoreOrDefault();
  const idx = store.notes.findIndex((n) => n.id === noteId);
  if (idx === -1) return null;

  const cur = store.notes[idx];
  const nowStr = formatDateTime();
  const nowMs = Date.now();
  const nextFormat = updates.format || cur.format || 'markdown';
  const nextContent = updates.content !== undefined ? updates.content : cur.content ?? '';

  let summary = cur.summary || '';
  let wordCount = cur.wordCount || 0;
  if (updates.content !== undefined || updates.format !== undefined) {
    const metrics = computeSummaryAndWordCount(nextContent, nextFormat);
    summary = metrics.summary;
    wordCount = metrics.wordCount;
  }

  const nextIsDeleted =
    updates.isDeleted !== undefined ? Boolean(updates.isDeleted) : Boolean(cur.isDeleted);

  const updated: Note = {
    ...cur,
    ...(updates.title !== undefined ? { title: updates.title } : {}),
    ...(updates.folderId !== undefined ? { folderId: updates.folderId } : {}),
    format: nextFormat,
    type: nextFormat === 'mindmap' || nextFormat === 'drawio' ? nextFormat : 'markdown',
    ...(updates.isStarred !== undefined ? { isStarred: Boolean(updates.isStarred) } : {}),
    isDeleted: nextIsDeleted,
    deletedAt: nextIsDeleted ? cur.deletedAt || nowStr : undefined,
    ...(updates.tags !== undefined ? { tags: Array.from(new Set(updates.tags.filter(Boolean))) } : {}),
    content: nextContent,
    summary,
    wordCount,
    ...(updates.previewSvg !== undefined ? { previewSvg: updates.previewSvg } : {}),
    contentLoaded: true,
    updatedAt: nowStr,
    updatedAtMs: nowMs,
  };

  store.notes[idx] = updated;
  writeStore(store, true);
  return { ...updated };
}

export function localDuplicateNote(noteId: string): Note | null {
  const store = readStoreOrDefault();
  const source = store.notes.find((n) => n.id === noteId);
  if (!source) return null;
  return localCreateNote({
    title: `${source.title || '无标题笔记'} (副本)`,
    content: source.content || '',
    folderId: source.folderId,
    format: source.format || 'markdown',
    tags: [...(source.tags || [])],
    isStarred: false,
    previewSvg: source.previewSvg,
  });
}

export function localDeleteNote(noteId: string, permanent = false): boolean {
  const store = readStoreOrDefault();
  const idx = store.notes.findIndex((n) => n.id === noteId);
  if (idx === -1) return false;

  if (permanent) {
    store.notes.splice(idx, 1);
  } else {
    const nowStr = formatDateTime();
    store.notes[idx] = {
      ...store.notes[idx],
      isDeleted: true,
      deletedAt: nowStr,
      updatedAt: nowStr,
      updatedAtMs: Date.now(),
    };
  }
  writeStore(store, true);
  return true;
}

export function localBatchNotes(payload: {
  operation: 'move' | 'star' | 'trash' | 'restore' | 'permanent_delete';
  noteIds: string[];
  folderId?: string;
  isStarred?: boolean;
}): { affectedIds: string[]; updatedAt: string; updatedAtMs: number } {
  const store = readStoreOrDefault();
  const idSet = new Set(payload.noteIds || []);
  const nowStr = formatDateTime();
  const nowMs = Date.now();
  const affectedIds: string[] = [];

  if (payload.operation === 'permanent_delete') {
    store.notes = store.notes.filter((n) => {
      if (idSet.has(n.id)) {
        affectedIds.push(n.id);
        return false;
      }
      return true;
    });
  } else {
    store.notes.forEach((n) => {
      if (!idSet.has(n.id)) return;
      affectedIds.push(n.id);
      if (payload.operation === 'move' && payload.folderId !== undefined) {
        n.folderId = payload.folderId;
      } else if (payload.operation === 'star' && payload.isStarred !== undefined) {
        n.isStarred = Boolean(payload.isStarred);
      } else if (payload.operation === 'trash') {
        n.isDeleted = true;
        n.deletedAt = nowStr;
      } else if (payload.operation === 'restore') {
        n.isDeleted = false;
        n.deletedAt = undefined;
      }
      n.updatedAt = nowStr;
      n.updatedAtMs = nowMs;
    });
  }

  writeStore(store, true);
  return { affectedIds, updatedAt: nowStr, updatedAtMs: nowMs };
}

export function localEmptyTrash(): { deletedCount: number; deletedIds: string[] } {
  const store = readStoreOrDefault();
  const deletedIds: string[] = [];
  store.notes = store.notes.filter((n) => {
    if (n.isDeleted) {
      deletedIds.push(n.id);
      return false;
    }
    return true;
  });
  writeStore(store, true);
  return { deletedCount: deletedIds.length, deletedIds };
}

export function localSearchWorkspace(query: string): ServerSearchResponseData {
  const q = (query || '').trim().toLowerCase();
  if (!q) return { notes: [], bookmarks: [] };
  const store = readStoreOrDefault();

  const noteHits: Array<{ note: Note; matchedContentSnippet?: string }> = [];
  for (const n of store.notes) {
    if (n.isDeleted) continue;
    const titleMatch = (n.title || '').toLowerCase().includes(q);
    const tagMatch = Array.isArray(n.tags) && n.tags.some((t) => t.toLowerCase().includes(q));
    const plainText = stripToPlainText(n.content || '', n.format || 'markdown');
    const lowerPlain = plainText.toLowerCase();
    const contentIdx = lowerPlain.indexOf(q);
    const contentMatch = contentIdx !== -1;

    if (titleMatch || tagMatch || contentMatch) {
      let snippet: string | undefined;
      if (contentMatch) {
        const start = Math.max(0, contentIdx - 18);
        const end = Math.min(plainText.length, contentIdx + q.length + 72);
        snippet = `${start > 0 ? '...' : ''}${plainText.slice(start, end)}${end < plainText.length ? '...' : ''}`;
      }
      noteHits.push({
        note: { ...n, contentLoaded: true },
        matchedContentSnippet: snippet,
      });
    }
  }

  const bookmarkHits = store.bookmarks
    .filter((bm) => {
      return (
        (bm.title || '').toLowerCase().includes(q) ||
        (bm.url || '').toLowerCase().includes(q) ||
        (bm.description || '').toLowerCase().includes(q)
      );
    })
    .map((bm) => ({ ...bm }));

  return { notes: noteHits, bookmarks: bookmarkHits };
}

export function localSaveFolders(items: Partial<Folder>[]): Folder[] {
  const store = readStoreOrDefault();
  const nowStr = formatDateTime();
  const nowMs = Date.now();
  const saved: Folder[] = [];

  for (const item of items) {
    if (!item) continue;
    const id = item.id || genLocalId('folder');
    const idx = store.folders.findIndex((f) => f.id === id);
    if (idx !== -1) {
      const cur = store.folders[idx];
      const updated: Folder = {
        ...cur,
        ...(item.name !== undefined ? { name: item.name } : {}),
        ...(item.parentId !== undefined ? { parentId: item.parentId } : {}),
        ...(item.order !== undefined ? { order: item.order } : {}),
        ...(item.isOpen !== undefined ? { isOpen: Boolean(item.isOpen) } : {}),
        updatedAt: nowStr,
        updatedAtMs: nowMs,
      };
      store.folders[idx] = updated;
      saved.push({ ...updated });
    } else {
      const created: Folder = {
        id,
        name: (item.name || '').trim() || '新建文件夹',
        parentId: item.parentId ?? null,
        order: typeof item.order === 'number' ? item.order : store.folders.length + 1,
        isOpen: item.isOpen !== undefined ? Boolean(item.isOpen) : true,
        createdAt: item.createdAt || nowStr,
        updatedAt: nowStr,
        updatedAtMs: nowMs,
      };
      store.folders.push(created);
      saved.push({ ...created });
    }
  }

  writeStore(store, true);
  return saved;
}

export function localDeleteFolder(folderId: string): {
  deletedFolderIds: string[];
  trashedNoteIds: string[];
} {
  const store = readStoreOrDefault();
  const deletedSet = new Set<string>([folderId]);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const f of store.folders) {
      if (f.parentId && deletedSet.has(f.parentId) && !deletedSet.has(f.id)) {
        deletedSet.add(f.id);
        expanded = true;
      }
    }
  }

  const nowStr = formatDateTime();
  const nowMs = Date.now();
  const trashedNoteIds: string[] = [];
  store.notes.forEach((n) => {
    if (deletedSet.has(n.folderId) && !n.isDeleted) {
      n.isDeleted = true;
      n.deletedAt = nowStr;
      n.updatedAt = nowStr;
      n.updatedAtMs = nowMs;
      trashedNoteIds.push(n.id);
    }
  });

  store.folders = store.folders.filter((f) => !deletedSet.has(f.id));
  store.frequentFolderIds = store.frequentFolderIds.filter((id) => !deletedSet.has(id));
  writeStore(store, true);

  return {
    deletedFolderIds: Array.from(deletedSet),
    trashedNoteIds,
  };
}

export function localSaveFrequentFolders(ids: string[]): string[] {
  const store = readStoreOrDefault();
  const validSet = new Set(store.folders.map((f) => f.id));
  const clean = Array.from(new Set(ids.filter((id) => validSet.has(id))));
  store.frequentFolderIds = clean;
  writeStore(store, true);
  return [...clean];
}

export function localSaveBookmarks(items: Partial<Bookmark>[]): Bookmark[] {
  const store = readStoreOrDefault();
  const nowStr = formatDateTime();
  const nowMs = Date.now();
  const saved: Bookmark[] = [];

  for (const item of items) {
    if (!item) continue;
    const id = item.id || genLocalId('bm');
    const idx = store.bookmarks.findIndex((b) => b.id === id);
    if (idx !== -1) {
      const cur = store.bookmarks[idx];
      const updated: Bookmark = {
        ...cur,
        ...item,
        id,
        updatedAt: nowStr,
        updatedAtMs: nowMs,
      };
      store.bookmarks[idx] = updated;
      saved.push({ ...updated });
    } else if (item.url) {
      const created: Bookmark = {
        id,
        title: item.title || item.url,
        url: item.url,
        description: item.description || '',
        categoryId: item.categoryId || '',
        tags: Array.isArray(item.tags) ? item.tags : [],
        isPinned: Boolean(item.isPinned),
        order: typeof item.order === 'number' ? item.order : 0,
        iconUrl: item.iconUrl,
        createdAt: item.createdAt || nowStr,
        updatedAt: nowStr,
        updatedAtMs: nowMs,
      };
      store.bookmarks.unshift(created);
      saved.push({ ...created });
    }
  }

  writeStore(store, true);
  return saved;
}

export function localDeleteBookmark(id: string): void {
  const store = readStoreOrDefault();
  store.bookmarks = store.bookmarks.filter((b) => b.id !== id);
  writeStore(store, true);
}

export function localBatchBookmarks(payload: {
  operation: 'move' | 'pin' | 'delete';
  bookmarkIds: string[];
  categoryId?: string;
  isPinned?: boolean;
}): string[] {
  const store = readStoreOrDefault();
  const idSet = new Set(payload.bookmarkIds || []);
  const nowStr = formatDateTime();
  const nowMs = Date.now();
  const affected: string[] = [];

  if (payload.operation === 'delete') {
    store.bookmarks = store.bookmarks.filter((b) => {
      if (idSet.has(b.id)) {
        affected.push(b.id);
        return false;
      }
      return true;
    });
  } else {
    store.bookmarks.forEach((b) => {
      if (!idSet.has(b.id)) return;
      affected.push(b.id);
      if (payload.operation === 'move' && payload.categoryId !== undefined) {
        b.categoryId = payload.categoryId;
      } else if (payload.operation === 'pin' && payload.isPinned !== undefined) {
        b.isPinned = Boolean(payload.isPinned);
      }
      b.updatedAt = nowStr;
      b.updatedAtMs = nowMs;
    });
  }

  writeStore(store, true);
  return affected;
}

export function localReorderBookmarks(
  orders: Array<{ id: string; order: number; isPinned?: boolean }>
): void {
  const store = readStoreOrDefault();
  const map = new Map(orders.map((o) => [o.id, o]));
  const nowStr = formatDateTime();
  const nowMs = Date.now();
  store.bookmarks.forEach((b) => {
    const entry = map.get(b.id);
    if (!entry) return;
    b.order = entry.order;
    if (entry.isPinned !== undefined) {
      b.isPinned = Boolean(entry.isPinned);
    }
    b.updatedAt = nowStr;
    b.updatedAtMs = nowMs;
  });
  writeStore(store, true);
}

export function localSaveBookmarkCategories(items: Partial<BookmarkCategory>[]): BookmarkCategory[] {
  const store = readStoreOrDefault();
  const nowStr = formatDateTime();
  const nowMs = Date.now();
  const saved: BookmarkCategory[] = [];

  for (const item of items) {
    if (!item) continue;
    const id = item.id || genLocalId('bm-cat');
    const idx = store.bookmarkCategories.findIndex((c) => c.id === id);
    if (idx !== -1) {
      const updated: BookmarkCategory = {
        ...store.bookmarkCategories[idx],
        ...item,
        id,
        updatedAt: nowStr,
        updatedAtMs: nowMs,
      };
      store.bookmarkCategories[idx] = updated;
      saved.push({ ...updated });
    } else {
      const created: BookmarkCategory = {
        id,
        name: (item.name || '').trim() || '新建分类',
        parentId: item.parentId ?? null,
        isOpen: item.isOpen !== undefined ? Boolean(item.isOpen) : true,
        order: typeof item.order === 'number' ? item.order : store.bookmarkCategories.length + 1,
        color: item.color || '#2563eb',
        createdAt: item.createdAt || nowStr,
        updatedAt: nowStr,
        updatedAtMs: nowMs,
      };
      store.bookmarkCategories.push(created);
      saved.push({ ...created });
    }
  }

  writeStore(store, true);
  return saved;
}

export function localDeleteBookmarkCategory(id: string): {
  deletedCategoryIds: string[];
  fallbackCategoryId: string;
} {
  const store = readStoreOrDefault();
  const target = store.bookmarkCategories.find((c) => c.id === id);
  const fallbackCategoryId = target?.parentId || '';

  const deletedSet = new Set<string>([id]);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const c of store.bookmarkCategories) {
      if (c.parentId && deletedSet.has(c.parentId) && !deletedSet.has(c.id)) {
        deletedSet.add(c.id);
        expanded = true;
      }
    }
  }

  const nowStr = formatDateTime();
  const nowMs = Date.now();
  store.bookmarks.forEach((bm) => {
    if (deletedSet.has(bm.categoryId)) {
      bm.categoryId = fallbackCategoryId;
      bm.updatedAt = nowStr;
      bm.updatedAtMs = nowMs;
    }
  });

  store.bookmarkCategories = store.bookmarkCategories.filter((c) => !deletedSet.has(c.id));
  writeStore(store, true);

  return {
    deletedCategoryIds: Array.from(deletedSet),
    fallbackCategoryId,
  };
}

export function localSaveUserSetting(key: string, value: string): void {
  const existing = readRawStore();
  // Don't mark store as having meaningful user notes/folders just because sidebar collapsed
  const store = existing || createEmptyStore();
  store.settings[key] = value;
  writeStore(store, existing ? existing.hasUserMutations : false);
}
