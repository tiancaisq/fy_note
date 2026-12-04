import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  INITIAL_FOLDERS,
  INITIAL_NOTES,
  INITIAL_BOOKMARKS,
  INITIAL_BOOKMARK_CATEGORIES,
} from '../src/data/initialData';
import type { Bookmark, BookmarkCategory, Folder, Note, NoteFormat } from '../src/types';

export interface NoteContentPayload {
  content: string;
  previewSvg?: string;
  contentVersion: number;
  contentHash: string;
}

export interface SearchNoteHit {
  note: Note;
  matchedContentSnippet?: string;
}

export interface WorkspacePayload {
  folders: Folder[];
  frequentFolderIds: string[];
  notes: Note[]; // Lightweight metadata only — NO content field!
  tags: string[];
  bookmarkCategories: BookmarkCategory[];
  bookmarks: Bookmark[];
  settings: Record<string, string>;
}

const DATA_DIR = path.join(process.cwd(), 'data');
const DB_PATH = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(DATA_DIR, 'fengye_notes.db');

let dbInstance: DatabaseSync | null = null;

export function formatServerDateTime(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input || '', 'utf8').digest('hex');
}

export function extractPlainTextFromContent(content: string, format: string): string {
  const raw = typeof content === 'string' ? content : '';
  if (!raw.trim()) return '';

  if (format === 'mindmap') {
    try {
      const parsed = JSON.parse(raw);
      const texts: string[] = [];
      const walk = (node: any) => {
        if (!node || typeof node !== 'object') return;
        if (typeof node.data?.text === 'string' && node.data.text.trim()) {
          texts.push(node.data.text.trim());
        } else if (typeof node.text === 'string' && node.text.trim()) {
          texts.push(node.text.trim());
        }
        if (typeof node.data?.note === 'string' && node.data.note.trim()) {
          texts.push(node.data.note.trim());
        }
        if (Array.isArray(node.children)) {
          for (const child of node.children) walk(child);
        }
      };
      walk(parsed.root || parsed);
      return texts.join(' ').replace(/\s+/g, ' ').trim();
    } catch {
      return raw.replace(/\s+/g, ' ').trim().slice(0, 8000);
    }
  }

  if (format === 'drawio') {
    const texts: string[] = [];
    const valueRegex = /\bvalue="([^"]+)"/gi;
    let m: RegExpExecArray | null;
    while ((m = valueRegex.exec(raw)) !== null) {
      const decoded = m[1]
        .replace(/&lt;[^&]*&gt;/g, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&nbsp;/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (decoded) texts.push(decoded);
    }
    return texts.join(' ').trim();
  }

  // Markdown / plain text
  return raw
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[^\n]*\n?/g, ' ').replace(/```/g, ' '))
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_~`>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function deriveSummary(plainText: string, maxLen = 180): string {
  const clean = (plainText || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}

export function countWords(plainText: string): number {
  const clean = (plainText || '').trim();
  if (!clean) return 0;
  // Count CJK characters + space-delimited Latin words
  const cjkCount = (clean.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  const nonCjk = clean.replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ').trim();
  const latinWords = nonCjk ? nonCjk.split(/\s+/).filter(Boolean).length : 0;
  return cjkCount + latinWords;
}

function buildSnippet(plainText: string, query: string, beforeRadius = 18, afterRadius = 72): string | undefined {
  const q = (query || '').trim();
  if (!plainText || !q) return undefined;
  const lowerText = plainText.toLowerCase();
  const lowerQuery = q.toLowerCase();
  const idx = lowerText.indexOf(lowerQuery);
  if (idx === -1) return undefined;
  const start = Math.max(0, idx - beforeRadius);
  const end = Math.min(plainText.length, idx + q.length + afterRadius);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < plainText.length ? '…' : '';
  return `${prefix}${plainText.slice(start, end).trim()}${suffix}`;
}

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;

  const dir = path.dirname(DB_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA synchronous = NORMAL;');

  initSchema(db);
  dbInstance = db;
  return db;
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS folders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'default_user',
      parent_id TEXT DEFAULT NULL,
      name TEXT NOT NULL DEFAULT '',
      order_num INTEGER NOT NULL DEFAULT 0,
      is_collapsed INTEGER NOT NULL DEFAULT 0,
      color TEXT DEFAULT NULL,
      is_frequent INTEGER NOT NULL DEFAULT 0,
      frequent_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT '',
      updated_at_ms INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_folders_user_parent_order ON folders(user_id, parent_id, order_num);
    CREATE INDEX IF NOT EXISTS idx_folders_user_frequent ON folders(user_id, is_frequent, frequent_order);

    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'default_user',
      folder_id TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '未命名笔记',
      summary TEXT NOT NULL DEFAULT '',
      format TEXT NOT NULL DEFAULT 'markdown',
      word_count INTEGER NOT NULL DEFAULT 0,
      content_size INTEGER NOT NULL DEFAULT 0,
      is_starred INTEGER NOT NULL DEFAULT 0,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      deleted_at TEXT DEFAULT NULL,
      created_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT '',
      updated_at_ms INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_notes_user_folder_deleted ON notes(user_id, folder_id, is_deleted);
    CREATE INDEX IF NOT EXISTS idx_notes_user_starred ON notes(user_id, is_starred, is_deleted);
    CREATE INDEX IF NOT EXISTS idx_notes_user_format ON notes(user_id, format, is_deleted);
    CREATE INDEX IF NOT EXISTS idx_notes_user_updated ON notes(user_id, updated_at);
    CREATE INDEX IF NOT EXISTS idx_notes_user_created ON notes(user_id, created_at);

    CREATE TABLE IF NOT EXISTS note_contents (
      note_id TEXT PRIMARY KEY,
      content TEXT NOT NULL DEFAULT '',
      plain_text TEXT NOT NULL DEFAULT '',
      preview_svg TEXT DEFAULT NULL,
      content_hash TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (note_id) REFERENCES notes(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS tags (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'default_user',
      name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT '',
      UNIQUE(user_id, name)
    );

    CREATE TABLE IF NOT EXISTS note_tags (
      note_id TEXT NOT NULL,
      tag_id TEXT NOT NULL,
      PRIMARY KEY (note_id, tag_id),
      FOREIGN KEY (note_id) REFERENCES notes(id) ON DELETE CASCADE,
      FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_note_tags_tag ON note_tags(tag_id, note_id);

    CREATE TABLE IF NOT EXISTS bookmark_categories (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'default_user',
      parent_id TEXT DEFAULT NULL,
      name TEXT NOT NULL DEFAULT '',
      order_num INTEGER NOT NULL DEFAULT 0,
      is_collapsed INTEGER NOT NULL DEFAULT 0,
      color TEXT DEFAULT NULL,
      created_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT '',
      updated_at_ms INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_bcat_user_parent_order ON bookmark_categories(user_id, parent_id, order_num);

    CREATE TABLE IF NOT EXISTS bookmarks (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'default_user',
      category_id TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL DEFAULT '',
      description TEXT DEFAULT '',
      is_pinned INTEGER NOT NULL DEFAULT 0,
      order_num INTEGER NOT NULL DEFAULT 0,
      icon_url TEXT DEFAULT NULL,
      created_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT '',
      updated_at_ms INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_bm_user_category ON bookmarks(user_id, category_id);
    CREATE INDEX IF NOT EXISTS idx_bm_user_pinned_order ON bookmarks(user_id, is_pinned, order_num, updated_at);

    CREATE TABLE IF NOT EXISTS user_settings (
      user_id TEXT NOT NULL DEFAULT 'default_user',
      setting_key TEXT NOT NULL,
      setting_value TEXT DEFAULT NULL,
      updated_at TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (user_id, setting_key)
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      created_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at_ms INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions(expires_at_ms);
  `);
}

function runInTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    throw err;
  }
}

export function ensureUserSeeded(userId: string): void {
  const db = getDb();
  const seededRow = db
    .prepare('SELECT setting_value FROM user_settings WHERE user_id = ? AND setting_key = ?')
    .get(userId, '__initialized__') as { setting_value?: string } | undefined;

  if (seededRow?.setting_value === '1') {
    return;
  }

  const existingFolder = db
    .prepare('SELECT id FROM folders WHERE user_id = ? LIMIT 1')
    .get(userId) as { id?: string } | undefined;
  const existingNote = db
    .prepare('SELECT id FROM notes WHERE user_id = ? LIMIT 1')
    .get(userId) as { id?: string } | undefined;

  if (existingFolder || existingNote) {
    db.prepare(
      'INSERT OR REPLACE INTO user_settings (user_id, setting_key, setting_value, updated_at) VALUES (?, ?, ?, ?)'
    ).run(userId, '__initialized__', '1', formatServerDateTime());
    return;
  }

  const nowStr = formatServerDateTime();
  const nowMs = Date.now();

  runInTransaction(db, () => {
    const insertFolder = db.prepare(`
      INSERT OR IGNORE INTO folders
        (id, user_id, parent_id, name, order_num, is_collapsed, color, is_frequent, frequent_order, created_at, updated_at, updated_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const f of INITIAL_FOLDERS) {
      const fid = userId === 'default_user' ? f.id : `${userId}:${f.id}`;
      const pid = f.parentId ? (userId === 'default_user' ? f.parentId : `${userId}:${f.parentId}`) : null;
      insertFolder.run(
        fid,
        userId,
        pid,
        f.name,
        Number(f.order || 0),
        f.isOpen === false ? 1 : 0,
        null,
        0,
        0,
        f.createdAt || nowStr,
        f.updatedAt || nowStr,
        nowMs
      );
    }

    const insertNote = db.prepare(`
      INSERT OR IGNORE INTO notes
        (id, user_id, folder_id, title, summary, format, word_count, content_size, is_starred, is_deleted, deleted_at, created_at, updated_at, updated_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertContent = db.prepare(`
      INSERT OR IGNORE INTO note_contents
        (note_id, content, plain_text, preview_svg, content_hash, version, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    for (const n of INITIAL_NOTES) {
      const nid = userId === 'default_user' ? n.id : `${userId}:${n.id}`;
      const folderId = n.folderId
        ? userId === 'default_user'
          ? n.folderId
          : `${userId}:${n.folderId}`
        : '';
      const fmt = n.format || n.type || 'markdown';
      const content = n.content || '';
      const plainText = extractPlainTextFromContent(content, fmt);
      const summary = deriveSummary(plainText);
      const wordCount = countWords(plainText);
      const contentSize = Buffer.byteLength(content, 'utf8');

      insertNote.run(
        nid,
        userId,
        folderId,
        n.title || '未命名笔记',
        summary,
        fmt,
        wordCount,
        contentSize,
        n.isStarred ? 1 : 0,
        n.isDeleted ? 1 : 0,
        n.deletedAt || null,
        n.createdAt || nowStr,
        n.updatedAt || nowStr,
        nowMs
      );

      insertContent.run(
        nid,
        content,
        plainText,
        n.previewSvg || null,
        sha256Hex(content),
        1,
        n.updatedAt || nowStr
      );

      if (Array.isArray(n.tags) && n.tags.length > 0) {
        replaceNoteTagsInternal(db, userId, nid, n.tags, n.createdAt || nowStr);
      }
    }

    const insertCat = db.prepare(`
      INSERT OR IGNORE INTO bookmark_categories
        (id, user_id, parent_id, name, order_num, is_collapsed, color, created_at, updated_at, updated_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const c of INITIAL_BOOKMARK_CATEGORIES) {
      const cid = userId === 'default_user' ? c.id : `${userId}:${c.id}`;
      const pid = c.parentId ? (userId === 'default_user' ? c.parentId : `${userId}:${c.parentId}`) : null;
      insertCat.run(
        cid,
        userId,
        pid,
        c.name,
        Number(c.order || 0),
        c.isOpen === false ? 1 : 0,
        c.color || null,
        c.createdAt || nowStr,
        c.updatedAt || nowStr,
        nowMs
      );
    }

    const insertBm = db.prepare(`
      INSERT OR IGNORE INTO bookmarks
        (id, user_id, category_id, title, url, description, is_pinned, order_num, icon_url, created_at, updated_at, updated_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const b of INITIAL_BOOKMARKS) {
      const bid = userId === 'default_user' ? b.id : `${userId}:${b.id}`;
      const cid = b.categoryId
        ? userId === 'default_user'
          ? b.categoryId
          : `${userId}:${b.categoryId}`
        : '';
      insertBm.run(
        bid,
        userId,
        cid,
        b.title,
        b.url,
        b.description || '',
        b.isPinned ? 1 : 0,
        Number(b.order || 0),
        b.iconUrl || null,
        b.createdAt || nowStr,
        b.updatedAt || nowStr,
        nowMs
      );
    }

    db.prepare(
      'INSERT OR REPLACE INTO user_settings (user_id, setting_key, setting_value, updated_at) VALUES (?, ?, ?, ?)'
    ).run(userId, '__initialized__', '1', nowStr);
  });
}

function replaceNoteTagsInternal(
  db: DatabaseSync,
  userId: string,
  noteId: string,
  tags: string[],
  createdAt: string
): string[] {
  const cleanTags = Array.from(
    new Set(
      (tags || [])
        .map((t) => String(t || '').trim().slice(0, 64))
        .filter(Boolean)
    )
  );

  db.prepare('DELETE FROM note_tags WHERE note_id = ?').run(noteId);

  const findTag = db.prepare('SELECT id FROM tags WHERE user_id = ? AND name = ?');
  const insertTag = db.prepare('INSERT INTO tags (id, user_id, name, created_at) VALUES (?, ?, ?, ?)');
  const insertLink = db.prepare('INSERT OR IGNORE INTO note_tags (note_id, tag_id) VALUES (?, ?)');

  for (const tagName of cleanTags) {
    let row = findTag.get(userId, tagName) as { id?: string } | undefined;
    let tagId = row?.id;
    if (!tagId) {
      tagId = `tag-${crypto.randomBytes(6).toString('hex')}`;
      insertTag.run(tagId, userId, tagName, createdAt);
    }
    insertLink.run(noteId, tagId);
  }

  return cleanTags;
}

function loadTagsMapForNotes(db: DatabaseSync, userId: string, noteIds?: string[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  let rows: Array<{ note_id: string; name: string }> = [];

  if (noteIds && noteIds.length > 0) {
    const placeholders = noteIds.map(() => '?').join(', ');
    rows = db
      .prepare(
        `SELECT nt.note_id, t.name
         FROM note_tags nt
         INNER JOIN tags t ON t.id = nt.tag_id
         WHERE t.user_id = ? AND nt.note_id IN (${placeholders})
         ORDER BY t.name ASC`
      )
      .all(userId, ...noteIds) as Array<{ note_id: string; name: string }>;
  } else {
    rows = db
      .prepare(
        `SELECT nt.note_id, t.name
         FROM note_tags nt
         INNER JOIN tags t ON t.id = nt.tag_id
         WHERE t.user_id = ?
         ORDER BY t.name ASC`
      )
      .all(userId) as Array<{ note_id: string; name: string }>;
  }

  for (const r of rows) {
    if (!map.has(r.note_id)) map.set(r.note_id, []);
    map.get(r.note_id)!.push(r.name);
  }
  return map;
}

function rowToFolder(row: any): Folder {
  return {
    id: String(row.id),
    name: String(row.name || ''),
    parentId: row.parent_id ? String(row.parent_id) : null,
    order: Number(row.order_num || 0),
    isOpen: !Boolean(row.is_collapsed),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
    updatedAtMs: Number(row.updated_at_ms || 0),
  };
}

function rowToNoteMeta(row: any, tags: string[]): Note {
  const format = (row.format || 'markdown') as NoteFormat;
  return {
    id: String(row.id),
    title: String(row.title || '未命名笔记'),
    summary: String(row.summary || ''),
    folderId: String(row.folder_id || ''),
    format,
    type: format === 'mindmap' || format === 'drawio' ? format : 'markdown',
    wordCount: Number(row.word_count || 0),
    contentSize: Number(row.content_size || 0),
    isStarred: Boolean(row.is_starred),
    isDeleted: Boolean(row.is_deleted),
    deletedAt: row.deleted_at ? String(row.deleted_at) : undefined,
    tags,
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
    updatedAtMs: Number(row.updated_at_ms || 0),
    contentLoaded: false,
  };
}

function rowToBookmarkCategory(row: any): BookmarkCategory {
  return {
    id: String(row.id),
    name: String(row.name || ''),
    parentId: row.parent_id ? String(row.parent_id) : null,
    order: Number(row.order_num || 0),
    isOpen: !Boolean(row.is_collapsed),
    color: row.color ? String(row.color) : null,
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
    updatedAtMs: Number(row.updated_at_ms || 0),
  };
}

function rowToBookmark(row: any): Bookmark {
  return {
    id: String(row.id),
    title: String(row.title || ''),
    url: String(row.url || ''),
    description: String(row.description || ''),
    categoryId: String(row.category_id || ''),
    tags: [],
    isPinned: Boolean(row.is_pinned),
    order: Number(row.order_num || 0),
    iconUrl: row.icon_url ? String(row.icon_url) : undefined,
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
    updatedAtMs: Number(row.updated_at_ms || 0),
  };
}

// ==========================================
// Workspace Bootstrap (Metadata ONLY — NO note content!)
// ==========================================
export function getWorkspaceData(userId: string): WorkspacePayload {
  ensureUserSeeded(userId);
  const db = getDb();

  const folderRows = db
    .prepare('SELECT * FROM folders WHERE user_id = ? ORDER BY order_num ASC, created_at ASC')
    .all(userId) as any[];
  const folders = folderRows.map(rowToFolder);

  const frequentFolderIds = folderRows
    .filter((r) => Boolean(r.is_frequent))
    .sort((a, b) => Number(a.frequent_order || 0) - Number(b.frequent_order || 0))
    .map((r) => String(r.id));

  // Query ONLY the lightweight `notes` metadata table — NEVER touching `note_contents`
  const noteRows = db
    .prepare(
      `SELECT id, folder_id, title, summary, format, word_count, content_size,
              is_starred, is_deleted, deleted_at, created_at, updated_at, updated_at_ms
       FROM notes
       WHERE user_id = ?
       ORDER BY created_at DESC`
    )
    .all(userId) as any[];

  const tagsMap = loadTagsMapForNotes(db, userId);
  const notes = noteRows.map((row) => rowToNoteMeta(row, tagsMap.get(String(row.id)) || []));

  const allTagsRows = db
    .prepare('SELECT name FROM tags WHERE user_id = ? ORDER BY name ASC')
    .all(userId) as Array<{ name: string }>;

  const bmCatRows = db
    .prepare('SELECT * FROM bookmark_categories WHERE user_id = ? ORDER BY order_num ASC, created_at ASC')
    .all(userId) as any[];
  const bookmarkCategories = bmCatRows.map(rowToBookmarkCategory);

  const bmRows = db
    .prepare('SELECT * FROM bookmarks WHERE user_id = ? ORDER BY order_num ASC, updated_at DESC')
    .all(userId) as any[];
  const bookmarks = bmRows.map(rowToBookmark);

  const settingRows = db
    .prepare(
      "SELECT setting_key, setting_value FROM user_settings WHERE user_id = ? AND setting_key != '__initialized__'"
    )
    .all(userId) as Array<{ setting_key: string; setting_value: string | null }>;
  const settings: Record<string, string> = {};
  for (const s of settingRows) {
    if (s.setting_value !== null && s.setting_value !== undefined) {
      settings[s.setting_key] = s.setting_value;
    }
  }

  return {
    folders,
    frequentFolderIds,
    notes,
    tags: allTagsRows.map((t) => t.name),
    bookmarkCategories,
    bookmarks,
    settings,
  };
}

export function getHealthStats(userId: string) {
  ensureUserSeeded(userId);
  const db = getDb();
  const noteCount = Number(
    (db.prepare('SELECT COUNT(*) AS cnt FROM notes WHERE user_id = ?').get(userId) as any)?.cnt || 0
  );
  const folderCount = Number(
    (db.prepare('SELECT COUNT(*) AS cnt FROM folders WHERE user_id = ?').get(userId) as any)?.cnt || 0
  );
  const bookmarksCount = Number(
    (db.prepare('SELECT COUNT(*) AS cnt FROM bookmarks WHERE user_id = ?').get(userId) as any)?.cnt || 0
  );
  const bookmarkCategoriesCount = Number(
    (db.prepare('SELECT COUNT(*) AS cnt FROM bookmark_categories WHERE user_id = ?').get(userId) as any)?.cnt || 0
  );
  const tagsCount = Number(
    (db.prepare('SELECT COUNT(*) AS cnt FROM tags WHERE user_id = ?').get(userId) as any)?.cnt || 0
  );
  return {
    noteCount,
    folderCount,
    bookmarksCount,
    bookmarkCategoriesCount,
    tagsCount,
  };
}

// ==========================================
// Notes CRUD (Metadata + Separated Content)
// ==========================================
export function listNotesMeta(
  userId: string,
  filters?: {
    folderId?: string;
    starred?: boolean;
    deleted?: boolean;
    format?: string;
    tag?: string;
  }
): Note[] {
  ensureUserSeeded(userId);
  const db = getDb();
  const where: string[] = ['n.user_id = ?'];
  const params: any[] = [userId];

  if (filters?.deleted !== undefined) {
    where.push('n.is_deleted = ?');
    params.push(filters.deleted ? 1 : 0);
  }
  if (filters?.starred) {
    where.push('n.is_starred = 1');
  }
  if (filters?.folderId) {
    where.push('n.folder_id = ?');
    params.push(filters.folderId);
  }
  if (filters?.format && filters.format !== 'all') {
    where.push('n.format = ?');
    params.push(filters.format);
  }

  let sql = `
    SELECT n.id, n.folder_id, n.title, n.summary, n.format, n.word_count, n.content_size,
           n.is_starred, n.is_deleted, n.deleted_at, n.created_at, n.updated_at, n.updated_at_ms
    FROM notes n
  `;

  if (filters?.tag) {
    sql += `
      INNER JOIN note_tags nt ON nt.note_id = n.id
      INNER JOIN tags t ON t.id = nt.tag_id AND t.user_id = n.user_id AND t.name = ?
    `;
    params.unshift(filters.tag);
  }

  sql += ` WHERE ${where.join(' AND ')} ORDER BY n.created_at DESC`;

  const rows = db.prepare(sql).all(...params) as any[];
  const ids = rows.map((r) => String(r.id));
  const tagsMap = ids.length ? loadTagsMapForNotes(db, userId, ids) : new Map<string, string[]>();
  return rows.map((row) => rowToNoteMeta(row, tagsMap.get(String(row.id)) || []));
}

export function getNoteDetailById(userId: string, noteId: string): Note | null {
  ensureUserSeeded(userId);
  const db = getDb();
  const row = db
    .prepare(
      `SELECT n.id, n.folder_id, n.title, n.summary, n.format, n.word_count, n.content_size,
              n.is_starred, n.is_deleted, n.deleted_at, n.created_at, n.updated_at, n.updated_at_ms,
              c.content, c.preview_svg, c.version AS content_version
       FROM notes n
       LEFT JOIN note_contents c ON c.note_id = n.id
       WHERE n.user_id = ? AND n.id = ?`
    )
    .get(userId, noteId) as any;

  if (!row) return null;
  const tagsMap = loadTagsMapForNotes(db, userId, [noteId]);
  const meta = rowToNoteMeta(row, tagsMap.get(noteId) || []);
  return {
    ...meta,
    content: typeof row.content === 'string' ? row.content : '',
    previewSvg: row.preview_svg ? String(row.preview_svg) : undefined,
    contentVersion: Number(row.content_version || 1),
    contentLoaded: true,
  };
}

export function createNoteRecord(
  userId: string,
  input: {
    id?: string;
    title?: string;
    content?: string;
    folderId?: string;
    format?: NoteFormat;
    tags?: string[];
    isStarred?: boolean;
    previewSvg?: string;
  }
): Note {
  ensureUserSeeded(userId);
  const db = getDb();
  const nowStr = formatServerDateTime();
  const nowMs = Date.now();
  const id = (input.id && String(input.id).trim()) || `note-${nowMs}-${crypto.randomBytes(3).toString('hex')}`;
  const title = (input.title || '').trim() || '无标题笔记';
  const format: NoteFormat = (input.format || 'markdown') as NoteFormat;
  const content = typeof input.content === 'string' ? input.content : '';
  const folderId = String(input.folderId || '');
  const plainText = extractPlainTextFromContent(content, format);
  const summary = deriveSummary(plainText);
  const wordCount = countWords(plainText);
  const contentSize = Buffer.byteLength(content, 'utf8');
  const contentHash = sha256Hex(content);

  let savedTags: string[] = [];
  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO notes
         (id, user_id, folder_id, title, summary, format, word_count, content_size, is_starred, is_deleted, deleted_at, created_at, updated_at, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?)`
    ).run(
      id,
      userId,
      folderId,
      title,
      summary,
      format,
      wordCount,
      contentSize,
      input.isStarred ? 1 : 0,
      nowStr,
      nowStr,
      nowMs
    );

    db.prepare(
      `INSERT INTO note_contents
         (note_id, content, plain_text, preview_svg, content_hash, version, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?)`
    ).run(id, content, plainText, input.previewSvg || null, contentHash, nowStr);

    savedTags = replaceNoteTagsInternal(db, userId, id, input.tags || [], nowStr);
  });

  return {
    id,
    title,
    summary,
    content,
    folderId,
    format,
    type: format === 'mindmap' || format === 'drawio' ? format : 'markdown',
    wordCount,
    contentSize,
    isStarred: Boolean(input.isStarred),
    isDeleted: false,
    tags: savedTags,
    previewSvg: input.previewSvg,
    contentVersion: 1,
    contentLoaded: true,
    createdAt: nowStr,
    updatedAt: nowStr,
    updatedAtMs: nowMs,
  };
}

export function updateNoteRecord(
  userId: string,
  noteId: string,
  updates: {
    title?: string;
    folderId?: string;
    format?: NoteFormat;
    isStarred?: boolean;
    isDeleted?: boolean;
    tags?: string[];
    content?: string;
    previewSvg?: string;
  }
): Note | null {
  ensureUserSeeded(userId);
  const db = getDb();

  const existing = db
    .prepare('SELECT * FROM notes WHERE user_id = ? AND id = ?')
    .get(userId, noteId) as any;
  if (!existing) return null;

  const nowStr = formatServerDateTime();
  const nowMs = Date.now();

  const nextTitle = updates.title !== undefined ? String(updates.title).trim() || '未命名笔记' : String(existing.title);
  const nextFolderId = updates.folderId !== undefined ? String(updates.folderId) : String(existing.folder_id);
  const nextFormat = (updates.format || existing.format || 'markdown') as NoteFormat;
  const nextIsStarred = updates.isStarred !== undefined ? (updates.isStarred ? 1 : 0) : Number(existing.is_starred);
  const nextIsDeleted = updates.isDeleted !== undefined ? (updates.isDeleted ? 1 : 0) : Number(existing.is_deleted);
  const nextDeletedAt =
    updates.isDeleted === true
      ? existing.deleted_at || nowStr
      : updates.isDeleted === false
      ? null
      : existing.deleted_at;

  let nextSummary = String(existing.summary || '');
  let nextWordCount = Number(existing.word_count || 0);
  let nextContentSize = Number(existing.content_size || 0);
  let nextContentVersion: number | undefined;
  const hasContentUpdate = updates.content !== undefined;

  runInTransaction(db, () => {
    if (hasContentUpdate) {
      const content = String(updates.content ?? '');
      const plainText = extractPlainTextFromContent(content, nextFormat);
      nextSummary = deriveSummary(plainText);
      nextWordCount = countWords(plainText);
      nextContentSize = Buffer.byteLength(content, 'utf8');
      const contentHash = sha256Hex(content);

      const curContent = db
        .prepare('SELECT version, preview_svg FROM note_contents WHERE note_id = ?')
        .get(noteId) as { version?: number; preview_svg?: string | null } | undefined;

      const nextVersion = Number(curContent?.version || 0) + 1;
      nextContentVersion = nextVersion;
      const nextSvg =
        updates.previewSvg !== undefined ? updates.previewSvg || null : curContent?.preview_svg ?? null;

      db.prepare(
        `INSERT INTO note_contents (note_id, content, plain_text, preview_svg, content_hash, version, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(note_id) DO UPDATE SET
           content = excluded.content,
           plain_text = excluded.plain_text,
           preview_svg = excluded.preview_svg,
           content_hash = excluded.content_hash,
           version = excluded.version,
           updated_at = excluded.updated_at`
      ).run(noteId, content, plainText, nextSvg, contentHash, nextVersion, nowStr);
    } else if (updates.previewSvg !== undefined) {
      db.prepare('UPDATE note_contents SET preview_svg = ?, updated_at = ? WHERE note_id = ?').run(
        updates.previewSvg || null,
        nowStr,
        noteId
      );
    }

    db.prepare(
      `UPDATE notes
       SET folder_id = ?, title = ?, summary = ?, format = ?, word_count = ?, content_size = ?,
           is_starred = ?, is_deleted = ?, deleted_at = ?, updated_at = ?, updated_at_ms = ?
       WHERE user_id = ? AND id = ?`
    ).run(
      nextFolderId,
      nextTitle,
      nextSummary,
      nextFormat,
      nextWordCount,
      nextContentSize,
      nextIsStarred,
      nextIsDeleted,
      nextDeletedAt,
      nowStr,
      nowMs,
      userId,
      noteId
    );

    if (updates.tags !== undefined) {
      replaceNoteTagsInternal(db, userId, noteId, updates.tags, nowStr);
    }
  });

  const tagsMap = loadTagsMapForNotes(db, userId, [noteId]);
  const base: Note = {
    id: noteId,
    title: nextTitle,
    summary: nextSummary,
    folderId: nextFolderId,
    format: nextFormat,
    type: nextFormat === 'mindmap' || nextFormat === 'drawio' ? nextFormat : 'markdown',
    wordCount: nextWordCount,
    contentSize: nextContentSize,
    isStarred: Boolean(nextIsStarred),
    isDeleted: Boolean(nextIsDeleted),
    deletedAt: nextDeletedAt ? String(nextDeletedAt) : undefined,
    tags: tagsMap.get(noteId) || [],
    createdAt: String(existing.created_at || ''),
    updatedAt: nowStr,
    updatedAtMs: nowMs,
    contentLoaded: hasContentUpdate,
  };

  if (hasContentUpdate) {
    base.content = String(updates.content ?? '');
    base.contentVersion = nextContentVersion;
    if (updates.previewSvg !== undefined) {
      base.previewSvg = updates.previewSvg;
    }
  }
  return base;
}

export function duplicateNoteRecord(userId: string, sourceNoteId: string): Note | null {
  ensureUserSeeded(userId);
  const source = getNoteDetailById(userId, sourceNoteId);
  if (!source) return null;

  return createNoteRecord(userId, {
    title: `${source.title} (副本)`,
    content: source.content || '',
    folderId: source.folderId,
    format: source.format,
    tags: source.tags,
    isStarred: source.isStarred,
    previewSvg: source.previewSvg,
  });
}

export function deleteNoteRecord(userId: string, noteId: string, permanent: boolean): boolean {
  ensureUserSeeded(userId);
  const db = getDb();

  if (permanent) {
    const info = db.prepare('DELETE FROM notes WHERE user_id = ? AND id = ?').run(userId, noteId);
    return Number(info.changes || 0) > 0;
  }

  const nowStr = formatServerDateTime();
  const nowMs = Date.now();
  const info = db
    .prepare(
      'UPDATE notes SET is_deleted = 1, deleted_at = ?, updated_at = ?, updated_at_ms = ? WHERE user_id = ? AND id = ?'
    )
    .run(nowStr, nowStr, nowMs, userId, noteId);
  return Number(info.changes || 0) > 0;
}

export function batchNotesAction(
  userId: string,
  action: 'move' | 'star' | 'trash' | 'restore' | 'permanent_delete',
  noteIds: string[],
  options?: { folderId?: string; isStarred?: boolean }
): { affectedIds: string[]; updatedAt: string; updatedAtMs: number } {
  ensureUserSeeded(userId);
  const cleanIds = Array.from(new Set((noteIds || []).map(String).filter(Boolean)));
  const nowStr = formatServerDateTime();
  const nowMs = Date.now();
  if (!cleanIds.length) {
    return { affectedIds: [], updatedAt: nowStr, updatedAtMs: nowMs };
  }

  const db = getDb();
  const placeholders = cleanIds.map(() => '?').join(', ');

  runInTransaction(db, () => {
    if (action === 'permanent_delete') {
      db.prepare(`DELETE FROM notes WHERE user_id = ? AND id IN (${placeholders})`).run(userId, ...cleanIds);
    } else if (action === 'move') {
      const targetFolderId = String(options?.folderId || '');
      db.prepare(
        `UPDATE notes SET folder_id = ?, updated_at = ?, updated_at_ms = ? WHERE user_id = ? AND id IN (${placeholders})`
      ).run(targetFolderId, nowStr, nowMs, userId, ...cleanIds);
    } else if (action === 'star') {
      const val = options?.isStarred ? 1 : 0;
      db.prepare(
        `UPDATE notes SET is_starred = ?, updated_at = ?, updated_at_ms = ? WHERE user_id = ? AND id IN (${placeholders})`
      ).run(val, nowStr, nowMs, userId, ...cleanIds);
    } else if (action === 'trash') {
      db.prepare(
        `UPDATE notes SET is_deleted = 1, deleted_at = ?, updated_at = ?, updated_at_ms = ? WHERE user_id = ? AND id IN (${placeholders})`
      ).run(nowStr, nowStr, nowMs, userId, ...cleanIds);
    } else if (action === 'restore') {
      db.prepare(
        `UPDATE notes SET is_deleted = 0, deleted_at = NULL, updated_at = ?, updated_at_ms = ? WHERE user_id = ? AND id IN (${placeholders})`
      ).run(nowStr, nowMs, userId, ...cleanIds);
    }
  });

  return { affectedIds: cleanIds, updatedAt: nowStr, updatedAtMs: nowMs };
}

export function emptyTrashRecords(userId: string): { deletedCount: number; deletedIds: string[] } {
  ensureUserSeeded(userId);
  const db = getDb();
  const rows = db
    .prepare('SELECT id FROM notes WHERE user_id = ? AND is_deleted = 1')
    .all(userId) as Array<{ id: string }>;
  const deletedIds = rows.map((r) => String(r.id));

  if (deletedIds.length > 0) {
    db.prepare('DELETE FROM notes WHERE user_id = ? AND is_deleted = 1').run(userId);
  }
  return { deletedCount: deletedIds.length, deletedIds };
}

// ==========================================
// Server-Side Full-Text SQL Search (No full content download to browser!)
// ==========================================
export function searchWorkspaceRecords(
  userId: string,
  rawQuery: string,
  limit = 40
): { notes: SearchNoteHit[]; bookmarks: Bookmark[] } {
  ensureUserSeeded(userId);
  const q = (rawQuery || '').trim();
  if (!q) return { notes: [], bookmarks: [] };

  const db = getDb();
  const likePattern = `%${q.replace(/[%_\\]/g, '\\$&')}%`;

  const noteRows = db
    .prepare(
      `SELECT DISTINCT n.id, n.folder_id, n.title, n.summary, n.format, n.word_count, n.content_size,
              n.is_starred, n.is_deleted, n.deleted_at, n.created_at, n.updated_at, n.updated_at_ms,
              c.plain_text
       FROM notes n
       LEFT JOIN note_contents c ON c.note_id = n.id
       LEFT JOIN note_tags nt ON nt.note_id = n.id
       LEFT JOIN tags t ON t.id = nt.tag_id
       WHERE n.user_id = ? AND n.is_deleted = 0
         AND (
           n.title LIKE ? ESCAPE '\\'
           OR c.plain_text LIKE ? ESCAPE '\\'
           OR t.name LIKE ? ESCAPE '\\'
         )
       ORDER BY n.updated_at DESC
       LIMIT ?`
    )
    .all(userId, likePattern, likePattern, likePattern, limit) as any[];

  const noteIds = noteRows.map((r) => String(r.id));
  const tagsMap = noteIds.length ? loadTagsMapForNotes(db, userId, noteIds) : new Map<string, string[]>();

  const notes: SearchNoteHit[] = noteRows.map((row) => {
    const meta = rowToNoteMeta(row, tagsMap.get(String(row.id)) || []);
    const snippet = buildSnippet(String(row.plain_text || ''), q);
    return {
      note: meta,
      matchedContentSnippet: snippet,
    };
  });

  const bmRows = db
    .prepare(
      `SELECT b.*
       FROM bookmarks b
       LEFT JOIN bookmark_categories bc ON bc.id = b.category_id AND bc.user_id = b.user_id
       WHERE b.user_id = ?
         AND (
           b.title LIKE ? ESCAPE '\\'
           OR b.url LIKE ? ESCAPE '\\'
           OR b.description LIKE ? ESCAPE '\\'
           OR bc.name LIKE ? ESCAPE '\\'
         )
       ORDER BY b.is_pinned DESC, b.order_num ASC, b.updated_at DESC
       LIMIT ?`
    )
    .all(userId, likePattern, likePattern, likePattern, likePattern, 20) as any[];

  return {
    notes,
    bookmarks: bmRows.map(rowToBookmark),
  };
}

// ==========================================
// Folders CRUD & Frequent Folders
// ==========================================
export function upsertFoldersRecords(userId: string, items: Partial<Folder>[]): Folder[] {
  ensureUserSeeded(userId);
  const db = getDb();
  const nowStr = formatServerDateTime();
  const nowMs = Date.now();

  const savedIds: string[] = [];
  runInTransaction(db, () => {
    const findExisting = db.prepare('SELECT * FROM folders WHERE user_id = ? AND id = ?');
    const upsertStmt = db.prepare(`
      INSERT INTO folders
        (id, user_id, parent_id, name, order_num, is_collapsed, color, is_frequent, frequent_order, created_at, updated_at, updated_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        parent_id = excluded.parent_id,
        name = excluded.name,
        order_num = excluded.order_num,
        is_collapsed = excluded.is_collapsed,
        updated_at = excluded.updated_at,
        updated_at_ms = excluded.updated_at_ms
      WHERE folders.user_id = excluded.user_id
    `);

    for (const item of items) {
      if (!item) continue;
      const id = (item.id && String(item.id).trim()) || `folder-${nowMs}-${crypto.randomBytes(3).toString('hex')}`;
      const existing = findExisting.get(userId, id) as any;
      const parentId =
        item.parentId !== undefined
          ? item.parentId
            ? String(item.parentId)
            : null
          : existing?.parent_id ?? null;
      const name = item.name !== undefined ? String(item.name).trim() || '新建文件夹' : String(existing?.name || '新建文件夹');
      const orderNum =
        typeof item.order === 'number' && !Number.isNaN(item.order)
          ? item.order
          : Number(existing?.order_num || 0);
      const isCollapsed =
        item.isOpen !== undefined
          ? item.isOpen
            ? 0
            : 1
          : Number(existing?.is_collapsed || 0);

      upsertStmt.run(
        id,
        userId,
        parentId,
        name,
        orderNum,
        isCollapsed,
        existing?.color ?? null,
        Number(existing?.is_frequent || 0),
        Number(existing?.frequent_order || 0),
        existing?.created_at || item.createdAt || nowStr,
        nowStr,
        nowMs
      );
      savedIds.push(id);
    }
  });

  if (!savedIds.length) return [];
  const placeholders = savedIds.map(() => '?').join(', ');
  const rows = db
    .prepare(`SELECT * FROM folders WHERE user_id = ? AND id IN (${placeholders}) ORDER BY order_num ASC`)
    .all(userId, ...savedIds) as any[];
  return rows.map(rowToFolder);
}

export function deleteFolderRecord(
  userId: string,
  folderId: string
): { deletedFolderIds: string[]; trashedNoteIds: string[] } {
  ensureUserSeeded(userId);
  const db = getDb();

  const allFolders = db
    .prepare('SELECT id, parent_id FROM folders WHERE user_id = ?')
    .all(userId) as Array<{ id: string; parent_id: string | null }>;

  const toDelete = new Set<string>([folderId]);
  let added = true;
  while (added) {
    added = false;
    for (const f of allFolders) {
      if (f.parent_id && toDelete.has(f.parent_id) && !toDelete.has(f.id)) {
        toDelete.add(f.id);
        added = true;
      }
    }
  }

  const deletedFolderIds = Array.from(toDelete);
  const placeholders = deletedFolderIds.map(() => '?').join(', ');
  const nowStr = formatServerDateTime();
  const nowMs = Date.now();
  let trashedNoteIds: string[] = [];

  runInTransaction(db, () => {
    const affectedNotes = db
      .prepare(`SELECT id FROM notes WHERE user_id = ? AND folder_id IN (${placeholders}) AND is_deleted = 0`)
      .all(userId, ...deletedFolderIds) as Array<{ id: string }>;
    trashedNoteIds = affectedNotes.map((r) => String(r.id));

    if (trashedNoteIds.length > 0) {
      db.prepare(
        `UPDATE notes SET is_deleted = 1, deleted_at = ?, updated_at = ?, updated_at_ms = ?
         WHERE user_id = ? AND folder_id IN (${placeholders}) AND is_deleted = 0`
      ).run(nowStr, nowStr, nowMs, userId, ...deletedFolderIds);
    }

    db.prepare(`DELETE FROM folders WHERE user_id = ? AND id IN (${placeholders})`).run(
      userId,
      ...deletedFolderIds
    );
  });

  return { deletedFolderIds, trashedNoteIds };
}

export function setFrequentFoldersRecords(userId: string, folderIds: string[]): string[] {
  ensureUserSeeded(userId);
  const db = getDb();
  const cleanIds = Array.from(new Set((folderIds || []).map(String).filter(Boolean)));

  const validRows = db
    .prepare('SELECT id FROM folders WHERE user_id = ?')
    .all(userId) as Array<{ id: string }>;
  const validSet = new Set(validRows.map((r) => String(r.id)));
  const finalIds = cleanIds.filter((id) => validSet.has(id));

  runInTransaction(db, () => {
    db.prepare('UPDATE folders SET is_frequent = 0, frequent_order = 0 WHERE user_id = ?').run(userId);
    const stmt = db.prepare('UPDATE folders SET is_frequent = 1, frequent_order = ? WHERE user_id = ? AND id = ?');
    finalIds.forEach((fid, index) => {
      stmt.run(index + 1, userId, fid);
    });
  });

  return finalIds;
}

// ==========================================
// Bookmarks & Bookmark Categories CRUD
// ==========================================
export function upsertBookmarksRecords(userId: string, items: Partial<Bookmark>[]): Bookmark[] {
  ensureUserSeeded(userId);
  const db = getDb();
  const nowStr = formatServerDateTime();
  const nowMs = Date.now();
  const savedIds: string[] = [];

  runInTransaction(db, () => {
    const findExisting = db.prepare('SELECT * FROM bookmarks WHERE user_id = ? AND id = ?');
    const upsertStmt = db.prepare(`
      INSERT INTO bookmarks
        (id, user_id, category_id, title, url, description, is_pinned, order_num, icon_url, created_at, updated_at, updated_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        category_id = excluded.category_id,
        title = excluded.title,
        url = excluded.url,
        description = excluded.description,
        is_pinned = excluded.is_pinned,
        order_num = excluded.order_num,
        icon_url = excluded.icon_url,
        updated_at = excluded.updated_at,
        updated_at_ms = excluded.updated_at_ms
      WHERE bookmarks.user_id = excluded.user_id
    `);

    for (const item of items) {
      if (!item) continue;
      const id = (item.id && String(item.id).trim()) || `bm-${nowMs}-${crypto.randomBytes(3).toString('hex')}`;
      const existing = findExisting.get(userId, id) as any;

      const url = item.url !== undefined ? String(item.url).trim() : String(existing?.url || '');
      if (!url) continue;

      const title = item.title !== undefined ? String(item.title).trim() : String(existing?.title || url);
      const description =
        item.description !== undefined ? String(item.description).trim() : String(existing?.description || '');
      const categoryId =
        item.categoryId !== undefined ? String(item.categoryId) : String(existing?.category_id || '');
      const isPinned =
        item.isPinned !== undefined ? (item.isPinned ? 1 : 0) : Number(existing?.is_pinned || 0);
      const orderNum =
        typeof item.order === 'number' && !Number.isNaN(item.order)
          ? item.order
          : Number(existing?.order_num || 0);
      const iconUrl =
        item.iconUrl !== undefined ? (item.iconUrl ? String(item.iconUrl).trim() : null) : existing?.icon_url ?? null;

      upsertStmt.run(
        id,
        userId,
        categoryId,
        title,
        url,
        description,
        isPinned,
        orderNum,
        iconUrl,
        existing?.created_at || item.createdAt || nowStr,
        nowStr,
        nowMs
      );
      savedIds.push(id);
    }
  });

  if (!savedIds.length) return [];
  const placeholders = savedIds.map(() => '?').join(', ');
  const rows = db
    .prepare(`SELECT * FROM bookmarks WHERE user_id = ? AND id IN (${placeholders}) ORDER BY order_num ASC`)
    .all(userId, ...savedIds) as any[];
  return rows.map(rowToBookmark);
}

export function deleteBookmarksRecords(userId: string, bookmarkIds: string[]): string[] {
  ensureUserSeeded(userId);
  const cleanIds = Array.from(new Set((bookmarkIds || []).map(String).filter(Boolean)));
  if (!cleanIds.length) return [];
  const db = getDb();
  const placeholders = cleanIds.map(() => '?').join(', ');
  db.prepare(`DELETE FROM bookmarks WHERE user_id = ? AND id IN (${placeholders})`).run(userId, ...cleanIds);
  return cleanIds;
}

export function batchBookmarksAction(
  userId: string,
  action: 'move' | 'pin' | 'delete',
  bookmarkIds: string[],
  options?: { categoryId?: string; isPinned?: boolean }
): string[] {
  ensureUserSeeded(userId);
  const cleanIds = Array.from(new Set((bookmarkIds || []).map(String).filter(Boolean)));
  if (!cleanIds.length) return [];

  const db = getDb();
  const placeholders = cleanIds.map(() => '?').join(', ');
  const nowStr = formatServerDateTime();
  const nowMs = Date.now();

  runInTransaction(db, () => {
    if (action === 'delete') {
      db.prepare(`DELETE FROM bookmarks WHERE user_id = ? AND id IN (${placeholders})`).run(userId, ...cleanIds);
    } else if (action === 'move') {
      const catId = String(options?.categoryId || '');
      db.prepare(
        `UPDATE bookmarks SET category_id = ?, updated_at = ?, updated_at_ms = ? WHERE user_id = ? AND id IN (${placeholders})`
      ).run(catId, nowStr, nowMs, userId, ...cleanIds);
    } else if (action === 'pin') {
      const val = options?.isPinned ? 1 : 0;
      db.prepare(
        `UPDATE bookmarks SET is_pinned = ?, updated_at = ?, updated_at_ms = ? WHERE user_id = ? AND id IN (${placeholders})`
      ).run(val, nowStr, nowMs, userId, ...cleanIds);
    }
  });

  return cleanIds;
}

export function reorderBookmarksRecords(
  userId: string,
  orders: Array<{ id: string; order: number; isPinned?: boolean }>
): void {
  ensureUserSeeded(userId);
  if (!orders.length) return;
  const db = getDb();
  const nowStr = formatServerDateTime();
  const nowMs = Date.now();

  runInTransaction(db, () => {
    const updateOrderOnly = db.prepare(
      'UPDATE bookmarks SET order_num = ?, updated_at = ?, updated_at_ms = ? WHERE user_id = ? AND id = ?'
    );
    const updateWithPin = db.prepare(
      'UPDATE bookmarks SET order_num = ?, is_pinned = ?, updated_at = ?, updated_at_ms = ? WHERE user_id = ? AND id = ?'
    );
    for (const item of orders) {
      if (!item.id) continue;
      if (item.isPinned !== undefined) {
        updateWithPin.run(item.order, item.isPinned ? 1 : 0, nowStr, nowMs, userId, item.id);
      } else {
        updateOrderOnly.run(item.order, nowStr, nowMs, userId, item.id);
      }
    }
  });
}

export function upsertBookmarkCategoriesRecords(
  userId: string,
  items: Partial<BookmarkCategory>[]
): BookmarkCategory[] {
  ensureUserSeeded(userId);
  const db = getDb();
  const nowStr = formatServerDateTime();
  const nowMs = Date.now();
  const savedIds: string[] = [];

  runInTransaction(db, () => {
    const findExisting = db.prepare('SELECT * FROM bookmark_categories WHERE user_id = ? AND id = ?');
    const upsertStmt = db.prepare(`
      INSERT INTO bookmark_categories
        (id, user_id, parent_id, name, order_num, is_collapsed, color, created_at, updated_at, updated_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        parent_id = excluded.parent_id,
        name = excluded.name,
        order_num = excluded.order_num,
        is_collapsed = excluded.is_collapsed,
        color = excluded.color,
        updated_at = excluded.updated_at,
        updated_at_ms = excluded.updated_at_ms
      WHERE bookmark_categories.user_id = excluded.user_id
    `);

    for (const item of items) {
      if (!item) continue;
      const id = (item.id && String(item.id).trim()) || `bm-cat-${nowMs}-${crypto.randomBytes(3).toString('hex')}`;
      const existing = findExisting.get(userId, id) as any;

      const parentId =
        item.parentId !== undefined
          ? item.parentId
            ? String(item.parentId)
            : null
          : existing?.parent_id ?? null;
      const name = item.name !== undefined ? String(item.name).trim() || '新建目录' : String(existing?.name || '新建目录');
      const orderNum =
        typeof item.order === 'number' && !Number.isNaN(item.order)
          ? item.order
          : Number(existing?.order_num || 0);
      const isCollapsed =
        item.isOpen !== undefined
          ? item.isOpen
            ? 0
            : 1
          : Number(existing?.is_collapsed || 0);
      const color = item.color !== undefined ? item.color : existing?.color ?? '#2563eb';

      upsertStmt.run(
        id,
        userId,
        parentId,
        name,
        orderNum,
        isCollapsed,
        color,
        existing?.created_at || item.createdAt || nowStr,
        nowStr,
        nowMs
      );
      savedIds.push(id);
    }
  });

  if (!savedIds.length) return [];
  const placeholders = savedIds.map(() => '?').join(', ');
  const rows = db
    .prepare(`SELECT * FROM bookmark_categories WHERE user_id = ? AND id IN (${placeholders}) ORDER BY order_num ASC`)
    .all(userId, ...savedIds) as any[];
  return rows.map(rowToBookmarkCategory);
}

export function deleteBookmarkCategoryRecord(
  userId: string,
  categoryId: string
): { deletedCategoryIds: string[]; fallbackCategoryId: string } {
  ensureUserSeeded(userId);
  const db = getDb();

  const allCats = db
    .prepare('SELECT id, parent_id FROM bookmark_categories WHERE user_id = ?')
    .all(userId) as Array<{ id: string; parent_id: string | null }>;

  const target = allCats.find((c) => c.id === categoryId);
  const toDelete = new Set<string>([categoryId]);
  let added = true;
  while (added) {
    added = false;
    for (const c of allCats) {
      if (c.parent_id && toDelete.has(c.parent_id) && !toDelete.has(c.id)) {
        toDelete.add(c.id);
        added = true;
      }
    }
  }

  const deletedCategoryIds = Array.from(toDelete);
  const fallbackCategoryId =
    target?.parent_id && !toDelete.has(target.parent_id) ? target.parent_id : '';
  const placeholders = deletedCategoryIds.map(() => '?').join(', ');
  const nowStr = formatServerDateTime();
  const nowMs = Date.now();

  runInTransaction(db, () => {
    db.prepare(
      `UPDATE bookmarks SET category_id = ?, updated_at = ?, updated_at_ms = ?
       WHERE user_id = ? AND category_id IN (${placeholders})`
    ).run(fallbackCategoryId, nowStr, nowMs, userId, ...deletedCategoryIds);

    db.prepare(`DELETE FROM bookmark_categories WHERE user_id = ? AND id IN (${placeholders})`).run(
      userId,
      ...deletedCategoryIds
    );
  });

  return { deletedCategoryIds, fallbackCategoryId };
}

// ==========================================
// User Settings (Server-Side Preferences)
// ==========================================
export function saveUserSetting(userId: string, key: string, value: string): void {
  ensureUserSeeded(userId);
  const cleanKey = String(key || '').trim().slice(0, 64);
  if (!cleanKey || cleanKey === '__initialized__') return;
  const db = getDb();
  db.prepare(
    'INSERT OR REPLACE INTO user_settings (user_id, setting_key, setting_value, updated_at) VALUES (?, ?, ?, ?)'
  ).run(userId, cleanKey, String(value ?? ''), formatServerDateTime());
}

// ==========================================
// Full Server-Side Backup Export (Assembles notes + note_contents)
// ==========================================
export function exportFullUserBackup(userId: string) {
  const workspace = getWorkspaceData(userId);
  const db = getDb();
  const contentRows = db
    .prepare(
      `SELECT c.note_id, c.content, c.preview_svg, c.version
       FROM note_contents c
       INNER JOIN notes n ON n.id = c.note_id
       WHERE n.user_id = ?`
    )
    .all(userId) as Array<{
    note_id: string;
    content: string;
    preview_svg: string | null;
    version: number;
  }>;

  const contentMap = new Map(contentRows.map((r) => [String(r.note_id), r]));

  const fullNotes = workspace.notes.map((n) => {
    const c = contentMap.get(n.id);
    return {
      ...n,
      content: c?.content || '',
      previewSvg: c?.preview_svg || undefined,
      contentVersion: c?.version || 1,
      contentLoaded: true,
    };
  });

  return {
    version: '4.0-server-only',
    exportedAt: new Date().toISOString(),
    folders: workspace.folders,
    frequentFolderIds: workspace.frequentFolderIds,
    notes: fullNotes,
    bookmarkCategories: workspace.bookmarkCategories,
    bookmarks: workspace.bookmarks,
  };
}

// ==========================================
// Full Server-Side Backup Import (v4.0 + Legacy v1/v2/v3 Compatible)
// ==========================================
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

function parseBooleanFlag(val: any, defaultVal = false): boolean {
  if (val === undefined || val === null) return defaultVal;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  if (typeof val === 'string') {
    const low = val.trim().toLowerCase();
    if (low === '1' || low === 'true' || low === 'yes') return true;
    if (low === '0' || low === 'false' || low === 'no' || low === '') return false;
  }
  return Boolean(val);
}

function parseLegacyTags(raw: any): string[] {
  if (Array.isArray(raw)) {
    return raw.map((t) => String(t || '').trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.map((t) => String(t || '').trim()).filter(Boolean);
        }
      } catch {
        // fallback to comma split
      }
    }
    return trimmed
      .split(/[,，]/)
      .map((t) => t.trim())
      .filter(Boolean);
  }
  return [];
}

function inferNoteFormat(rawFormat: any, rawType: any, content: string): NoteFormat {
  const candidate = String(rawFormat || rawType || '').trim().toLowerCase();
  if (candidate === 'markdown' || candidate === 'mindmap' || candidate === 'drawio' || candidate === 'text') {
    return candidate as NoteFormat;
  }
  const trimmed = (content || '').trim();
  if (trimmed.startsWith('{') && trimmed.includes('"root"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && parsed.root) {
        return 'mindmap';
      }
    } catch {
      // ignore
    }
  }
  if (trimmed.includes('<mxfile') || trimmed.includes('<mxGraphModel')) {
    return 'drawio';
  }
  return 'markdown';
}

function sanitizeSafeHttpUrlForImport(rawUrl: any): string | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;
  if (/^(javascript|data|vbscript|file):/i.test(trimmed)) return null;
  try {
    const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function importFullUserBackup(
  userId: string,
  rawPayload: any,
  mode: 'merge' | 'replace' = 'merge'
): BackupImportResult {
  if (!rawPayload || (typeof rawPayload !== 'object' && !Array.isArray(rawPayload))) {
    throw new Error('备份文件格式无效：需要 JSON 对象或笔记数组');
  }

  // Unwrap common API/backup wrapper envelopes (e.g. { data: {...} } or raw array of notes)
  let root: any = rawPayload;
  if (Array.isArray(root)) {
    root = { version: 'legacy-array', notes: root };
  } else if (root.data && typeof root.data === 'object' && !Array.isArray(root.data)) {
    const inner = root.data;
    if (
      Array.isArray(inner.notes) ||
      Array.isArray(inner.folders) ||
      Array.isArray(inner.bookmarks)
    ) {
      root = inner;
    }
  }

  const rawFolders: any[] = Array.isArray(root.folders) ? root.folders : [];
  const rawNotes: any[] = Array.isArray(root.notes) ? root.notes : [];
  const rawBookmarkCategories: any[] = Array.isArray(root.bookmarkCategories)
    ? root.bookmarkCategories
    : Array.isArray(root.bookmark_categories)
    ? root.bookmark_categories
    : [];
  const rawBookmarks: any[] = Array.isArray(root.bookmarks) ? root.bookmarks : [];

  if (
    rawFolders.length === 0 &&
    rawNotes.length === 0 &&
    rawBookmarkCategories.length === 0 &&
    rawBookmarks.length === 0
  ) {
    throw new Error('备份文件中未检测到有效的目录、笔记或书签数据');
  }

  if (
    rawFolders.length > 5000 ||
    rawNotes.length > 10000 ||
    rawBookmarkCategories.length > 5000 ||
    rawBookmarks.length > 10000
  ) {
    throw new Error('备份数据量超出单次导入上限');
  }

  const sourceVersion = String(
    root.version || (root.bookmarkCategories || root.bookmark_categories ? 'legacy-v3' : 'legacy-v1/v2')
  ).slice(0, 64);

  // Gather frequent folder IDs from all legacy & v4.0 locations
  const rawFrequentList: string[] = [];
  const pushFreq = (val: any) => {
    if (!val) return;
    if (typeof val === 'string' && val.trim()) {
      rawFrequentList.push(val.trim());
    } else if (typeof val === 'object' && typeof val.id === 'string' && val.id.trim()) {
      rawFrequentList.push(val.id.trim());
    }
  };

  if (Array.isArray(root.frequentFolderIds)) {
    root.frequentFolderIds.forEach(pushFreq);
  } else if (Array.isArray(root.frequent_folder_ids)) {
    root.frequent_folder_ids.forEach(pushFreq);
  } else if (Array.isArray(root.frequentFolders)) {
    root.frequentFolders.forEach(pushFreq);
  } else if (root.settings && typeof root.settings === 'object') {
    const sf = root.settings.frequent_folder_ids || root.settings.frequentFolderIds;
    if (Array.isArray(sf)) {
      sf.forEach(pushFreq);
    } else if (typeof sf === 'string' && sf.trim().startsWith('[')) {
      try {
        const parsed = JSON.parse(sf);
        if (Array.isArray(parsed)) parsed.forEach(pushFreq);
      } catch {}
    }
  }

  // Also capture per-folder isFrequent / is_frequent flags from v4/SQL exports
  const folderFlaggedFrequent = rawFolders
    .filter((f) => f && parseBooleanFlag(f.isFrequent ?? f.is_frequent, false))
    .sort((a, b) => Number(a.frequentOrder ?? a.frequent_order ?? 0) - Number(b.frequentOrder ?? b.frequent_order ?? 0));
  for (const f of folderFlaggedFrequent) {
    if (f?.id) rawFrequentList.push(String(f.id));
  }

  const db = getDb();
  const nowStr = formatServerDateTime();
  const nowMs = Date.now();

  let foldersCount = 0;
  let notesCount = 0;
  let frequentFoldersCount = 0;
  let bookmarkCategoriesCount = 0;
  let bookmarksCount = 0;
  let skippedBookmarksCount = 0;

  runInTransaction(db, () => {
    // Mark user initialized so seed data will not overwrite imported backup
    db.prepare(
      'INSERT OR REPLACE INTO user_settings (user_id, setting_key, setting_value, updated_at) VALUES (?, ?, ?, ?)'
    ).run(userId, '__initialized__', '1', nowStr);

    if (mode === 'replace') {
      // Strictly delete ONLY records belonging to the current authenticated userId
      db.prepare('DELETE FROM bookmarks WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM bookmark_categories WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM notes WHERE user_id = ?').run(userId); // Cascades to note_contents & note_tags
      db.prepare('DELETE FROM tags WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM folders WHERE user_id = ?').run(userId);
    }

    // Helper: detect IDs owned by OTHER users so cross-tenant rows can never be overwritten
    const getForeignOwner = (table: 'folders' | 'notes' | 'bookmark_categories' | 'bookmarks', id: string): boolean => {
      const row = db.prepare(`SELECT user_id FROM ${table} WHERE id = ? LIMIT 1`).get(id) as
        | { user_id?: string }
        | undefined;
      return Boolean(row && String(row.user_id) !== userId);
    };

    const folderIdMap = new Map<string, string>();
    const normalizedFolders: Array<{
      id: string;
      rawParentId: string | null;
      name: string;
      orderNum: number;
      isCollapsed: number;
      color: string | null;
      createdAt: string;
      updatedAt: string;
      updatedAtMs: number;
    }> = [];

    for (let i = 0; i < rawFolders.length; i++) {
      const f = rawFolders[i];
      if (!f || typeof f !== 'object') continue;
      const rawId = String(f.id || '').trim() || `folder-imp-${crypto.randomBytes(6).toString('hex')}`;
      let targetId = rawId.slice(0, 64);
      if (getForeignOwner('folders', targetId)) {
        targetId = `folder-${crypto.randomBytes(8).toString('hex')}`;
      }
      folderIdMap.set(rawId, targetId);

      const rawParent = f.parentId ?? f.parent_id ?? null;
      const rawIsCollapsed =
        f.is_collapsed !== undefined
          ? parseBooleanFlag(f.is_collapsed, false)
          : f.isOpen !== undefined
          ? !parseBooleanFlag(f.isOpen, true)
          : false;

      normalizedFolders.push({
        id: targetId,
        rawParentId: rawParent ? String(rawParent).trim() : null,
        name: String(f.name || '未命名文件夹').trim().slice(0, 128) || '未命名文件夹',
        orderNum: Number(f.order ?? f.order_num ?? i + 1) || 0,
        isCollapsed: rawIsCollapsed ? 1 : 0,
        color: f.color ? String(f.color).slice(0, 32) : null,
        createdAt: String(f.createdAt || f.created_at || nowStr).slice(0, 32),
        updatedAt: String(f.updatedAt || f.updated_at || nowStr).slice(0, 32),
        updatedAtMs: Number(f.updatedAtMs ?? f.updated_at_ms ?? nowMs) || nowMs,
      });
    }

    // Build ordered frequent folder map using remapped IDs
    const uniqueFrequentIds: string[] = [];
    const seenFreq = new Set<string>();
    for (const rawFid of rawFrequentList) {
      const mapped = folderIdMap.get(rawFid) || rawFid;
      if (!seenFreq.has(mapped)) {
        seenFreq.add(mapped);
        uniqueFrequentIds.push(mapped);
      }
    }
    const frequentOrderMap = new Map<string, number>();
    uniqueFrequentIds.forEach((fid, idx) => {
      frequentOrderMap.set(fid, idx + 1);
    });

    const upsertFolderStmt = db.prepare(`
      INSERT INTO folders
        (id, user_id, parent_id, name, order_num, is_collapsed, color, is_frequent, frequent_order, created_at, updated_at, updated_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        parent_id = excluded.parent_id,
        name = excluded.name,
        order_num = excluded.order_num,
        is_collapsed = excluded.is_collapsed,
        color = excluded.color,
        is_frequent = excluded.is_frequent,
        frequent_order = excluded.frequent_order,
        updated_at = excluded.updated_at,
        updated_at_ms = excluded.updated_at_ms
      WHERE folders.user_id = excluded.user_id
    `);

    const validImportedFolderIds = new Set(normalizedFolders.map((f) => f.id));
    for (const f of normalizedFolders) {
      let parentId: string | null = null;
      if (f.rawParentId) {
        const mappedParent = folderIdMap.get(f.rawParentId) || f.rawParentId;
        if (mappedParent !== f.id) {
          parentId = mappedParent;
        }
      }
      const freqOrder = frequentOrderMap.get(f.id) || 0;
      const isFreq = freqOrder > 0 ? 1 : 0;
      if (isFreq) frequentFoldersCount++;

      upsertFolderStmt.run(
        f.id,
        userId,
        parentId,
        f.name,
        f.orderNum,
        f.isCollapsed,
        f.color,
        isFreq,
        freqOrder,
        f.createdAt,
        f.updatedAt,
        f.updatedAtMs
      );
      foldersCount++;
    }

    // Ensure at least one folder exists if backup contained only notes without folders
    let fallbackFolderId = normalizedFolders[0]?.id || '';
    if (!fallbackFolderId && rawNotes.length > 0) {
      const existingFolder = db
        .prepare('SELECT id FROM folders WHERE user_id = ? ORDER BY order_num ASC LIMIT 1')
        .get(userId) as { id?: string } | undefined;
      if (existingFolder?.id) {
        fallbackFolderId = String(existingFolder.id);
      } else {
        fallbackFolderId = `folder-imported-${crypto.randomBytes(6).toString('hex')}`;
        upsertFolderStmt.run(
          fallbackFolderId,
          userId,
          null,
          '导入的笔记',
          1,
          0,
          '#3b82f6',
          0,
          0,
          nowStr,
          nowStr,
          nowMs
        );
        foldersCount++;
        validImportedFolderIds.add(fallbackFolderId);
      }
    }

    // Import Notes (Metadata + Separated Content + Normalized Tags)
    const upsertNoteStmt = db.prepare(`
      INSERT INTO notes
        (id, user_id, folder_id, title, summary, format, word_count, content_size, is_starred, is_deleted, deleted_at, created_at, updated_at, updated_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        folder_id = excluded.folder_id,
        title = excluded.title,
        summary = excluded.summary,
        format = excluded.format,
        word_count = excluded.word_count,
        content_size = excluded.content_size,
        is_starred = excluded.is_starred,
        is_deleted = excluded.is_deleted,
        deleted_at = excluded.deleted_at,
        updated_at = excluded.updated_at,
        updated_at_ms = excluded.updated_at_ms
      WHERE notes.user_id = excluded.user_id
    `);

    const upsertContentStmt = db.prepare(`
      INSERT INTO note_contents
        (note_id, content, plain_text, preview_svg, content_hash, version, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(note_id) DO UPDATE SET
        content = excluded.content,
        plain_text = excluded.plain_text,
        preview_svg = excluded.preview_svg,
        content_hash = excluded.content_hash,
        version = note_contents.version + 1,
        updated_at = excluded.updated_at
    `);

    for (const n of rawNotes) {
      if (!n || typeof n !== 'object') continue;
      const rawId = String(n.id || '').trim() || `note-imp-${crypto.randomBytes(6).toString('hex')}`;
      let targetNoteId = rawId.slice(0, 64);
      if (getForeignOwner('notes', targetNoteId)) {
        targetNoteId = `note-${crypto.randomBytes(8).toString('hex')}`;
      }

      const rawFolderId = String(n.folderId ?? n.folder_id ?? '').trim();
      let targetFolderId = rawFolderId ? folderIdMap.get(rawFolderId) || rawFolderId : fallbackFolderId;
      if (!targetFolderId) {
        targetFolderId = fallbackFolderId;
      }

      // Normalize legacy content (string or raw JSON object)
      let contentStr = '';
      if (typeof n.content === 'string') {
        contentStr = n.content;
      } else if (n.content && typeof n.content === 'object') {
        try {
          contentStr = JSON.stringify(n.content, null, 2);
        } catch {
          contentStr = '';
        }
      }

      const format = inferNoteFormat(n.format, n.type, contentStr);
      const plainText = extractPlainTextFromContent(contentStr, format);
      const summary = deriveSummary(plainText) || String(n.summary || '').slice(0, 512);
      const wordCount = countWords(plainText);
      const contentSize = Buffer.byteLength(contentStr, 'utf8');
      const contentHash = sha256Hex(contentStr);

      const title = String(n.title || '无标题笔记').trim().slice(0, 255) || '无标题笔记';
      const isStarred = parseBooleanFlag(n.isStarred ?? n.is_starred, false) ? 1 : 0;
      const isDeleted = parseBooleanFlag(n.isDeleted ?? n.is_deleted, false) ? 1 : 0;
      const deletedAtRaw = n.deletedAt ?? n.deleted_at ?? null;
      const deletedAt = isDeleted ? String(deletedAtRaw || nowStr).slice(0, 32) : null;
      const createdAt = String(n.createdAt || n.created_at || nowStr).slice(0, 32);
      const updatedAt = String(n.updatedAt || n.updated_at || createdAt || nowStr).slice(0, 32);
      const updatedAtMs = Number(n.updatedAtMs ?? n.updated_at_ms ?? nowMs) || nowMs;
      const previewSvg =
        typeof (n.previewSvg ?? n.preview_svg) === 'string'
          ? String(n.previewSvg ?? n.preview_svg)
          : null;
      const version = Math.max(1, Number(n.contentVersion ?? n.content_version ?? n.version ?? 1) || 1);

      upsertNoteStmt.run(
        targetNoteId,
        userId,
        targetFolderId,
        title,
        summary,
        format,
        wordCount,
        contentSize,
        isStarred,
        isDeleted,
        deletedAt,
        createdAt,
        updatedAt,
        updatedAtMs
      );

      upsertContentStmt.run(
        targetNoteId,
        contentStr,
        plainText,
        previewSvg,
        contentHash,
        version,
        updatedAt
      );

      const tags = parseLegacyTags(n.tags);
      replaceNoteTagsInternal(db, userId, targetNoteId, tags, createdAt);
      notesCount++;
    }

    // Import Bookmark Categories
    const bcatIdMap = new Map<string, string>();
    const normalizedBmCats: Array<{
      id: string;
      rawParentId: string | null;
      name: string;
      orderNum: number;
      isCollapsed: number;
      color: string | null;
      createdAt: string;
      updatedAt: string;
      updatedAtMs: number;
    }> = [];

    for (let i = 0; i < rawBookmarkCategories.length; i++) {
      const c = rawBookmarkCategories[i];
      if (!c || typeof c !== 'object') continue;
      const rawId = String(c.id || '').trim() || `bcat-imp-${crypto.randomBytes(6).toString('hex')}`;
      let targetId = rawId.slice(0, 64);
      if (getForeignOwner('bookmark_categories', targetId)) {
        targetId = `bcat-${crypto.randomBytes(8).toString('hex')}`;
      }
      bcatIdMap.set(rawId, targetId);

      const rawParent = c.parentId ?? c.parent_id ?? null;
      const rawCollapsed =
        c.is_collapsed !== undefined
          ? parseBooleanFlag(c.is_collapsed, false)
          : c.isOpen !== undefined
          ? !parseBooleanFlag(c.isOpen, true)
          : false;

      normalizedBmCats.push({
        id: targetId,
        rawParentId: rawParent ? String(rawParent).trim() : null,
        name: String(c.name || '未命名书签目录').trim().slice(0, 128) || '未命名书签目录',
        orderNum: Number(c.order ?? c.order_num ?? i + 1) || 0,
        isCollapsed: rawCollapsed ? 1 : 0,
        color: c.color ? String(c.color).slice(0, 32) : null,
        createdAt: String(c.createdAt || c.created_at || nowStr).slice(0, 32),
        updatedAt: String(c.updatedAt || c.updated_at || nowStr).slice(0, 32),
        updatedAtMs: Number(c.updatedAtMs ?? c.updated_at_ms ?? nowMs) || nowMs,
      });
    }

    const upsertBcatStmt = db.prepare(`
      INSERT INTO bookmark_categories
        (id, user_id, parent_id, name, order_num, is_collapsed, color, created_at, updated_at, updated_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        parent_id = excluded.parent_id,
        name = excluded.name,
        order_num = excluded.order_num,
        is_collapsed = excluded.is_collapsed,
        color = excluded.color,
        updated_at = excluded.updated_at,
        updated_at_ms = excluded.updated_at_ms
      WHERE bookmark_categories.user_id = excluded.user_id
    `);

    for (const c of normalizedBmCats) {
      let parentId: string | null = null;
      if (c.rawParentId) {
        const mappedParent = bcatIdMap.get(c.rawParentId) || c.rawParentId;
        if (mappedParent !== c.id) {
          parentId = mappedParent;
        }
      }
      upsertBcatStmt.run(
        c.id,
        userId,
        parentId,
        c.name,
        c.orderNum,
        c.isCollapsed,
        c.color,
        c.createdAt,
        c.updatedAt,
        c.updatedAtMs
      );
      bookmarkCategoriesCount++;
    }

    // Import Bookmarks (validating http/https URLs strictly)
    const upsertBmStmt = db.prepare(`
      INSERT INTO bookmarks
        (id, user_id, category_id, title, url, description, is_pinned, order_num, icon_url, created_at, updated_at, updated_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        category_id = excluded.category_id,
        title = excluded.title,
        url = excluded.url,
        description = excluded.description,
        is_pinned = excluded.is_pinned,
        order_num = excluded.order_num,
        icon_url = excluded.icon_url,
        updated_at = excluded.updated_at,
        updated_at_ms = excluded.updated_at_ms
      WHERE bookmarks.user_id = excluded.user_id
    `);

    for (let i = 0; i < rawBookmarks.length; i++) {
      const b = rawBookmarks[i];
      if (!b || typeof b !== 'object') continue;
      const safeUrl = sanitizeSafeHttpUrlForImport(b.url);
      if (!safeUrl) {
        skippedBookmarksCount++;
        continue;
      }

      const rawId = String(b.id || '').trim() || `bm-imp-${crypto.randomBytes(6).toString('hex')}`;
      let targetId = rawId.slice(0, 64);
      if (getForeignOwner('bookmarks', targetId)) {
        targetId = `bm-${crypto.randomBytes(8).toString('hex')}`;
      }

      const rawCatId = String(b.categoryId ?? b.category_id ?? '').trim();
      const targetCatId = rawCatId ? bcatIdMap.get(rawCatId) || rawCatId : '';
      const safeIcon = b.iconUrl || b.icon_url ? sanitizeSafeHttpUrlForImport(b.iconUrl ?? b.icon_url) : null;

      upsertBmStmt.run(
        targetId,
        userId,
        targetCatId,
        String(b.title || safeUrl).trim().slice(0, 255),
        safeUrl,
        String(b.description || '').slice(0, 2000),
        parseBooleanFlag(b.isPinned ?? b.is_pinned, false) ? 1 : 0,
        Number(b.order ?? b.order_num ?? i + 1) || 0,
        safeIcon,
        String(b.createdAt || b.created_at || nowStr).slice(0, 32),
        String(b.updatedAt || b.updated_at || nowStr).slice(0, 32),
        Number(b.updatedAtMs ?? b.updated_at_ms ?? nowMs) || nowMs
      );
      bookmarksCount++;
    }

    // Optional whitelisted UI settings restore
    if (root.settings && typeof root.settings === 'object' && !Array.isArray(root.settings)) {
      const allowedSettings = new Set(['sidebar_collapsed', 'bookmark_sort_mode']);
      for (const [k, v] of Object.entries(root.settings)) {
        if (allowedSettings.has(k) && v !== undefined && v !== null) {
          db.prepare(
            'INSERT OR REPLACE INTO user_settings (user_id, setting_key, setting_value, updated_at) VALUES (?, ?, ?, ?)'
          ).run(userId, k, String(v), nowStr);
        }
      }
    }
  });

  return {
    mode,
    sourceVersion,
    foldersCount,
    notesCount,
    frequentFoldersCount,
    bookmarkCategoriesCount,
    bookmarksCount,
    skippedBookmarksCount,
  };
}

// ==========================================
// Authentication & Server-Side Sessions
// ==========================================
export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  role: 'admin' | 'user';
  createdAt: string;
}

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPasswordHash(password: string, storedHash: string): boolean {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex || keyHex.length !== 128) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const storedBuf = Buffer.from(keyHex, 'hex');
    if (derived.length !== storedBuf.length) return false;
    return crypto.timingSafeEqual(derived, storedBuf);
  } catch {
    return false;
  }
}

function rowToAuthUser(row: any): AuthUser {
  return {
    id: String(row.id),
    username: String(row.username),
    displayName: String(row.display_name || row.username),
    role: row.role === 'admin' ? 'admin' : 'user',
    createdAt: String(row.created_at || ''),
  };
}

export function normalizeUsername(raw: string): string {
  return String(raw || '').trim().toLowerCase();
}

export function hasAnyUsers(): boolean {
  const db = getDb();
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
  return Number(row?.cnt || 0) > 0;
}

export function findUserRecordByUsername(username: string): {
  user: AuthUser;
  passwordHash: string;
} | null {
  const clean = normalizeUsername(username);
  if (!clean) return null;
  const db = getDb();
  const row = db
    .prepare('SELECT id, username, display_name, password_hash, role, created_at FROM users WHERE username = ? LIMIT 1')
    .get(clean) as any;
  if (!row) return null;
  return {
    user: rowToAuthUser(row),
    passwordHash: String(row.password_hash || ''),
  };
}

export function findUserById(userId: string): AuthUser | null {
  const db = getDb();
  const row = db
    .prepare('SELECT id, username, display_name, role, created_at FROM users WHERE id = ? LIMIT 1')
    .get(userId) as any;
  return row ? rowToAuthUser(row) : null;
}

export function ensureEnvAdminUser(rawUsername: string): AuthUser {
  const username = normalizeUsername(rawUsername) || 'admin';
  const db = getDb();
  const nowStr = formatServerDateTime();

  return runInTransaction(db, () => {
    const existingDefault = db
      .prepare('SELECT id, username, display_name, role, created_at FROM users WHERE id = ? LIMIT 1')
      .get('default_user') as any;

    if (existingDefault) {
      if (existingDefault.username !== username) {
        const conflict = db
          .prepare('SELECT id FROM users WHERE username = ? AND id != ? LIMIT 1')
          .get(username, 'default_user') as any;
        if (!conflict) {
          db.prepare('UPDATE users SET username = ?, updated_at = ? WHERE id = ?').run(
            username,
            nowStr,
            'default_user'
          );
          existingDefault.username = username;
        }
      }
      return rowToAuthUser(existingDefault);
    }

    db.prepare(
      `INSERT INTO users (id, username, display_name, password_hash, role, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'admin', ?, ?)`
    ).run('default_user', username, username, 'ENV_MANAGED', nowStr, nowStr);

    return {
      id: 'default_user',
      username,
      displayName: username,
      role: 'admin',
      createdAt: nowStr,
    };
  });
}

export function setupInitialAdminUser(
  rawUsername: string,
  password: string,
  rawDisplayName?: string
): AuthUser {
  const username = normalizeUsername(rawUsername);
  const displayName = String(rawDisplayName || rawUsername || '').trim().slice(0, 40) || username;
  const db = getDb();
  const nowStr = formatServerDateTime();
  const passwordHash = hashPassword(password);

  return runInTransaction(db, () => {
    const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
    if (Number(countRow?.cnt || 0) > 0) {
      throw new Error('ALREADY_INITIALIZED');
    }

    db.prepare(
      `INSERT INTO users (id, username, display_name, password_hash, role, created_at, updated_at)
       VALUES ('default_user', ?, ?, ?, 'admin', ?, ?)`
    ).run(username, displayName, passwordHash, nowStr, nowStr);

    return {
      id: 'default_user',
      username,
      displayName,
      role: 'admin',
      createdAt: nowStr,
    };
  });
}

export function registerUserAccount(
  rawUsername: string,
  password: string,
  rawDisplayName?: string
): AuthUser {
  const username = normalizeUsername(rawUsername);
  const displayName = String(rawDisplayName || rawUsername || '').trim().slice(0, 40) || username;
  const db = getDb();
  const nowStr = formatServerDateTime();
  const passwordHash = hashPassword(password);
  const userId = `user-${crypto.randomBytes(8).toString('hex')}`;

  return runInTransaction(db, () => {
    const exists = db
      .prepare('SELECT id FROM users WHERE username = ? LIMIT 1')
      .get(username) as any;
    if (exists) {
      throw new Error('USERNAME_EXISTS');
    }

    db.prepare(
      `INSERT INTO users (id, username, display_name, password_hash, role, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'user', ?, ?)`
    ).run(userId, username, displayName, passwordHash, nowStr, nowStr);

    return {
      id: userId,
      username,
      displayName,
      role: 'user',
      createdAt: nowStr,
    };
  });
}

export function createUserSession(userId: string): { token: string; expiresAtMs: number } {
  const db = getDb();
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha256Hex(rawToken);
  const nowMs = Date.now();
  const expiresAtMs = nowMs + SESSION_TTL_MS;
  const nowStr = formatServerDateTime();

  runInTransaction(db, () => {
    db.prepare('DELETE FROM user_sessions WHERE expires_at_ms <= ?').run(nowMs);
    db.prepare(
      'INSERT INTO user_sessions (token_hash, user_id, expires_at_ms, created_at) VALUES (?, ?, ?, ?)'
    ).run(tokenHash, userId, expiresAtMs, nowStr);
  });

  return { token: rawToken, expiresAtMs };
}

export function getSessionUserByToken(rawToken: string): AuthUser | null {
  const cleaned = String(rawToken || '').trim();
  if (!cleaned || cleaned.length < 32) return null;
  const db = getDb();
  const tokenHash = sha256Hex(cleaned);
  const row = db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.role, u.created_at, s.expires_at_ms
       FROM user_sessions s
       INNER JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?
       LIMIT 1`
    )
    .get(tokenHash) as any;

  if (!row) return null;
  if (Number(row.expires_at_ms || 0) <= Date.now()) {
    db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }
  return rowToAuthUser(row);
}

export function deleteUserSessionByToken(rawToken: string): void {
  const cleaned = String(rawToken || '').trim();
  if (!cleaned) return;
  const db = getDb();
  const tokenHash = sha256Hex(cleaned);
  db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(tokenHash);
}

