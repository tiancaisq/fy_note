import express from 'express';
import path from 'path';
import dns from 'dns';
import net from 'net';
import crypto from 'crypto';
import { createServer as createViteServer } from 'vite';
import {
  getDb,
  getHealthStats,
  getWorkspaceData,
  listNotesMeta,
  getNoteDetailById,
  createNoteRecord,
  updateNoteRecord,
  duplicateNoteRecord,
  deleteNoteRecord,
  batchNotesAction,
  emptyTrashRecords,
  searchWorkspaceRecords,
  upsertFoldersRecords,
  deleteFolderRecord,
  setFrequentFoldersRecords,
  upsertBookmarksRecords,
  deleteBookmarksRecords,
  batchBookmarksAction,
  reorderBookmarksRecords,
  upsertBookmarkCategoriesRecords,
  deleteBookmarkCategoryRecord,
  saveUserSetting,
  exportFullUserBackup,
  importFullUserBackup,
  type AuthUser,
  hasAnyUsers,
  normalizeUsername,
  findUserRecordByUsername,
  verifyPasswordHash,
  ensureEnvAdminUser,
  setupInitialAdminUser,
  registerUserAccount,
  createUserSession,
  getSessionUserByToken,
  deleteUserSessionByToken,
} from './server/database';
import type { NoteFormat } from './src/types';

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthUser;
      authVia?: 'bearer' | 'cookie' | 'api_token';
      rawSessionToken?: string;
    }
  }
}

const app = express();
const PORT = 3000;
const SESSION_COOKIE_NAME = 'fy_session';
const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

const ALLOWED_NOTE_FORMATS = new Set<string>(['markdown', 'mindmap', 'drawio', 'text']);
const USERNAME_REGEX = /^[a-zA-Z0-9_.-]{3,32}$/;

// Simple in-memory rate limiter for auth endpoints (per IP, 15 attempts per 5 minutes)
const authRateBuckets = new Map<string, { count: number; resetAt: number }>();
const AUTH_RATE_WINDOW_MS = 5 * 60 * 1000;
const AUTH_RATE_MAX_ATTEMPTS = 15;

function checkAuthRateLimit(req: express.Request, res: express.Response): boolean {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = forwarded || req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const bucket = authRateBuckets.get(ip);

  if (!bucket || now > bucket.resetAt) {
    authRateBuckets.set(ip, { count: 1, resetAt: now + AUTH_RATE_WINDOW_MS });
    return true;
  }
  bucket.count += 1;
  if (bucket.count > AUTH_RATE_MAX_ATTEMPTS) {
    res.status(429).json({
      code: 429,
      success: false,
      message: '尝试次数过多，请 5 分钟后再试',
    });
    return false;
  }
  return true;
}

function getEnvAdminCredentials(): { username: string; password: string } | null {
  const password = (process.env.ADMIN_PASSWORD || '').trim();
  if (!password) return null;
  const username = normalizeUsername(process.env.ADMIN_USERNAME || 'admin') || 'admin';
  return { username, password };
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

function setSessionCookie(res: express.Response, token: string): void {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${SESSION_MAX_AGE_SECONDS}`
  );
}

function clearSessionCookie(res: express.Response): void {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0`
  );
}

function getExpectedHost(req: express.Request): string {
  const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  return (forwardedHost || String(req.headers.host || '')).toLowerCase();
}

function isSameOriginHeader(req: express.Request): boolean {
  const origin = String(req.headers.origin || '').trim();
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const expectedHost = getExpectedHost(req);
    return Boolean(expectedHost) && originHost === expectedHost;
  } catch {
    return false;
  }
}

function extractUserId(req: express.Request): string {
  // Always bind resource ownership strictly to the authenticated session user
  if (req.authUser?.id) {
    return req.authUser.id;
  }
  const raw =
    (req.headers['x-user-id'] as string) ||
    (req.query.userId as string) ||
    (req.body?.userId as string) ||
    'default_user';
  const cleaned = String(raw || 'default_user')
    .trim()
    .replace(/[^a-zA-Z0-9_@.-]/g, '')
    .slice(0, 64);
  return cleaned || 'default_user';
}

function validateSafeHttpUrl(rawUrl: string): string | null {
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

function safeTokenEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function resolveRequestAuth(req: express.Request): void {
  if (req.authUser) return;

  const authHeader = String(req.headers['authorization'] || '');
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  const bearerToken = bearerMatch ? bearerMatch[1].trim() : '';

  // 1. Check optional static CLOUD_API_TOKEN for server-to-server automation
  const expectedApiToken = (process.env.CLOUD_API_TOKEN || process.env.API_TOKEN || '').trim();
  const headerApiKey = String(req.headers['x-api-key'] || '').trim();
  const candidateApiToken = bearerToken || headerApiKey;
  if (expectedApiToken && candidateApiToken && safeTokenEquals(candidateApiToken, expectedApiToken)) {
    req.authUser = {
      id: 'default_user',
      username: 'api',
      displayName: 'API Token',
      role: 'admin',
      createdAt: '',
    };
    req.authVia = 'api_token';
    return;
  }

  // 2. Check Authorization: Bearer session token
  if (bearerToken) {
    const user = getSessionUserByToken(bearerToken);
    if (user) {
      req.authUser = user;
      req.authVia = 'bearer';
      req.rawSessionToken = bearerToken;
      return;
    }
  }

  // 3. Check HttpOnly session cookie
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken) {
    const user = getSessionUserByToken(cookieToken);
    if (user) {
      req.authUser = user;
      req.authVia = 'cookie';
      req.rawSessionToken = cookieToken;
    }
  }
}

// Parse JSON & URL-encoded payloads
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Same-origin CORS only (never wildcard on authenticated endpoints)
app.use((req, res, next) => {
  const origin = String(req.headers.origin || '').trim();
  if (origin && isSameOriginHeader(req)) {
    res.header('Access-Control-Allow-Origin', origin);
    res.header('Vary', 'Origin');
    res.header('Access-Control-Allow-Credentials', 'true');
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS, PATCH');
    res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, X-Api-Key');
    res.header('Access-Control-Max-Age', '86400');
  }
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

// Initialize SQLite relational database on startup
getDb();

// ==========================================
// 0. Authentication Endpoints (Public before login)
// ==========================================
app.get('/api/auth/status', (req, res) => {
  resolveRequestAuth(req);
  const envAdmin = getEnvAdminCredentials();
  const initialized = Boolean(envAdmin) || hasAnyUsers();
  return res.json({
    code: 200,
    success: true,
    data: {
      initialized,
      envAdminConfigured: Boolean(envAdmin),
      authenticated: Boolean(req.authUser),
      user: req.authUser || null,
    },
    serverTime: Date.now(),
  });
});

app.get('/api/auth/me', (req, res) => {
  resolveRequestAuth(req);
  if (!req.authUser) {
    return res.status(401).json({
      code: 401,
      success: false,
      message: '请先登录',
    });
  }
  return res.json({
    code: 200,
    success: true,
    data: { user: req.authUser },
    serverTime: Date.now(),
  });
});

app.post('/api/auth/setup', (req, res) => {
  if (!checkAuthRateLimit(req, res)) return;
  if (!isSameOriginHeader(req)) {
    return res.status(403).json({ code: 403, success: false, message: '非法跨站请求' });
  }
  if (getEnvAdminCredentials() || hasAnyUsers()) {
    return res.status(403).json({
      code: 403,
      success: false,
      message: '管理员账号已初始化，请直接登录',
    });
  }

  const username = normalizeUsername(req.body?.username || '');
  const password = String(req.body?.password || '');
  const displayName = String(req.body?.displayName || username).trim();

  if (!USERNAME_REGEX.test(username)) {
    return res.status(400).json({
      code: 400,
      success: false,
      message: '用户名需为 3~32 位字母、数字、下划线或点号',
    });
  }
  if (password.length < 6 || password.length > 128) {
    return res.status(400).json({
      code: 400,
      success: false,
      message: '密码长度需在 6~128 个字符之间',
    });
  }

  try {
    const user = setupInitialAdminUser(username, password, displayName);
    const session = createUserSession(user.id);
    setSessionCookie(res, session.token);
    return res.status(201).json({
      code: 200,
      success: true,
      message: '管理员账号初始化成功',
      data: { user, token: session.token, expiresAtMs: session.expiresAtMs },
      serverTime: Date.now(),
    });
  } catch (err: any) {
    if (err?.message === 'ALREADY_INITIALIZED') {
      return res.status(403).json({
        code: 403,
        success: false,
        message: '管理员账号已初始化，请直接登录',
      });
    }
    console.error('[API POST /auth/setup] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '初始化账号失败' });
  }
});

app.post('/api/auth/login', (req, res) => {
  if (!checkAuthRateLimit(req, res)) return;
  if (!isSameOriginHeader(req)) {
    return res.status(403).json({ code: 403, success: false, message: '非法跨站请求' });
  }

  const username = normalizeUsername(req.body?.username || '');
  const password = String(req.body?.password || '');
  if (!username || !password) {
    return res.status(400).json({
      code: 400,
      success: false,
      message: '请输入用户名和密码',
    });
  }

  try {
    const envAdmin = getEnvAdminCredentials();
    // Configured process.env ADMIN_PASSWORD always overrides any fallback DB hash for that admin username
    if (envAdmin && username === envAdmin.username) {
      if (!safeTokenEquals(password, envAdmin.password)) {
        return res.status(401).json({
          code: 401,
          success: false,
          message: '用户名或密码错误',
        });
      }
      const user = ensureEnvAdminUser(envAdmin.username);
      const session = createUserSession(user.id);
      setSessionCookie(res, session.token);
      return res.json({
        code: 200,
        success: true,
        message: '登录成功',
        data: { user, token: session.token, expiresAtMs: session.expiresAtMs },
        serverTime: Date.now(),
      });
    }

    const record = findUserRecordByUsername(username);
    if (!record || !verifyPasswordHash(password, record.passwordHash)) {
      return res.status(401).json({
        code: 401,
        success: false,
        message: '用户名或密码错误',
      });
    }

    const session = createUserSession(record.user.id);
    setSessionCookie(res, session.token);
    return res.json({
      code: 200,
      success: true,
      message: '登录成功',
      data: { user: record.user, token: session.token, expiresAtMs: session.expiresAtMs },
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error('[API POST /auth/login] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '登录服务异常' });
  }
});

app.post('/api/auth/register', (req, res) => {
  if (!checkAuthRateLimit(req, res)) return;
  if (!isSameOriginHeader(req)) {
    return res.status(403).json({ code: 403, success: false, message: '非法跨站请求' });
  }

  const envAdmin = getEnvAdminCredentials();
  if (!envAdmin && !hasAnyUsers()) {
    return res.status(400).json({
      code: 400,
      success: false,
      message: '请先完成首次管理员账号初始化',
    });
  }

  const username = normalizeUsername(req.body?.username || '');
  const password = String(req.body?.password || '');
  const displayName = String(req.body?.displayName || username).trim();

  if (!USERNAME_REGEX.test(username)) {
    return res.status(400).json({
      code: 400,
      success: false,
      message: '用户名需为 3~32 位字母、数字、下划线或点号',
    });
  }
  if (password.length < 6 || password.length > 128) {
    return res.status(400).json({
      code: 400,
      success: false,
      message: '密码长度需在 6~128 个字符之间',
    });
  }
  if (envAdmin && username === envAdmin.username) {
    return res.status(409).json({
      code: 409,
      success: false,
      message: '该用户名已被占用',
    });
  }

  try {
    const user = registerUserAccount(username, password, displayName);
    const session = createUserSession(user.id);
    setSessionCookie(res, session.token);
    return res.status(201).json({
      code: 200,
      success: true,
      message: '账号注册成功',
      data: { user, token: session.token, expiresAtMs: session.expiresAtMs },
      serverTime: Date.now(),
    });
  } catch (err: any) {
    if (err?.message === 'USERNAME_EXISTS') {
      return res.status(409).json({
        code: 409,
        success: false,
        message: '该用户名已被注册',
      });
    }
    console.error('[API POST /auth/register] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '注册账号失败' });
  }
});

app.post('/api/auth/logout', (req, res) => {
  if (!isSameOriginHeader(req)) {
    return res.status(403).json({ code: 403, success: false, message: '非法跨站请求' });
  }
  resolveRequestAuth(req);
  if (req.rawSessionToken) {
    deleteUserSessionByToken(req.rawSessionToken);
  }
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[SESSION_COOKIE_NAME]) {
    deleteUserSessionByToken(cookies[SESSION_COOKIE_NAME]);
  }
  clearSessionCookie(res);
  return res.json({
    code: 200,
    success: true,
    message: '已安全退出登录',
    serverTime: Date.now(),
  });
});

// Require authentication + CSRF protection on all protected /api and /api.php routes
app.use(['/api', '/api.php'], (req, res, next) => {
  const fullPath = `${req.baseUrl}${req.path}`;
  const action = String(req.query.action || req.body?.action || '').trim();
  const isPublicEndpoint =
    fullPath === '/api/health' ||
    fullPath === '/api/ping' ||
    fullPath.startsWith('/api/auth/') ||
    ((fullPath === '/api.php' || fullPath === '/api') && (action === 'health' || action === 'ping'));

  if (isPublicEndpoint) {
    return next();
  }

  resolveRequestAuth(req);
  if (!req.authUser) {
    return res.status(401).json({
      code: 401,
      success: false,
      message: '请先登录后再访问',
    });
  }

  // CSRF check for cookie-authenticated state-changing requests
  const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase());
  if (isMutation && req.authVia === 'cookie') {
    const hasCustomHeader = Boolean(req.headers['x-requested-with']);
    const hasOrigin = Boolean(req.headers.origin);
    if (!isSameOriginHeader(req) || (!hasCustomHeader && !hasOrigin)) {
      return res.status(403).json({
        code: 403,
        success: false,
        message: '请求来源校验未通过',
      });
    }
  }

  next();
});

// ==========================================
// 1. Health / Ping Check
// ==========================================
function handleHealth(req: express.Request, res: express.Response) {
  resolveRequestAuth(req);
  const authenticated = Boolean(req.authUser);
  const userStats = authenticated && req.authUser ? { userId: req.authUser.id, ...getHealthStats(req.authUser.id) } : {};
  return res.json({
    code: 200,
    success: true,
    message: '枫叶云笔记纯服务端连接正常',
    data: {
      service: 'fengye-notes-server-only',
      version: '4.0.0',
      architecture: 'normalized-relational-sql',
      storage: 'server-sqlite',
      authenticated,
      ...userStats,
      serverTime: Date.now(),
    },
    serverTime: Date.now(),
  });
}

app.get('/api/ping', handleHealth);
app.get('/api/health', handleHealth);

// ==========================================
// 2. Workspace Bootstrap (Metadata ONLY — NO note.content!)
// ==========================================
function handleGetWorkspace(req: express.Request, res: express.Response) {
  try {
    const userId = extractUserId(req);
    const workspace = getWorkspaceData(userId);
    return res.json({
      code: 200,
      success: true,
      message: '工作区数据加载成功',
      data: {
        ...workspace,
        serverTime: Date.now(),
      },
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error('[API /workspace] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '加载工作区数据失败' });
  }
}

app.get('/api/workspace', handleGetWorkspace);

// ==========================================
// 3. Notes CRUD (Separated Metadata & Content)
// ==========================================

// List notes metadata ONLY (never returns content)
function handleListNotes(req: express.Request, res: express.Response) {
  try {
    const userId = extractUserId(req);
    const folderId = req.query.folderId ? String(req.query.folderId) : undefined;
    const starred = req.query.starred === '1' || req.query.starred === 'true' ? true : undefined;
    const deleted =
      req.query.deleted === '1' || req.query.deleted === 'true'
        ? true
        : req.query.deleted === '0' || req.query.deleted === 'false'
        ? false
        : undefined;
    const format = req.query.format ? String(req.query.format) : undefined;
    const tag = req.query.tag ? String(req.query.tag) : undefined;

    const notes = listNotesMeta(userId, { folderId, starred, deleted, format, tag });
    return res.json({
      code: 200,
      success: true,
      data: { notes, total: notes.length },
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error('[API GET /notes] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '查询笔记列表失败' });
  }
}

// Get single note detail WITH content from `note_contents` (on-demand lazy load)
function handleGetNoteDetail(req: express.Request, res: express.Response) {
  try {
    const userId = extractUserId(req);
    const noteId = String(req.params.id || req.query.id || '').trim();
    if (!noteId) {
      return res.status(400).json({ code: 400, success: false, message: '缺少笔记 ID' });
    }
    const note = getNoteDetailById(userId, noteId);
    if (!note) {
      return res.status(404).json({ code: 404, success: false, message: '笔记不存在' });
    }
    return res.json({
      code: 200,
      success: true,
      data: { note },
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error('[API GET /notes/:id] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '获取笔记内容失败' });
  }
}

// Create note (writes to `notes` + `note_contents` + `tags`/`note_tags`)
function handleCreateNote(req: express.Request, res: express.Response) {
  try {
    const userId = extractUserId(req);
    const body = req.body?.note || req.body || {};
    const format = ALLOWED_NOTE_FORMATS.has(String(body.format || 'markdown'))
      ? (String(body.format || 'markdown') as NoteFormat)
      : 'markdown';

    const created = createNoteRecord(userId, {
      id: body.id ? String(body.id) : undefined,
      title: body.title !== undefined ? String(body.title) : '无标题笔记',
      content: typeof body.content === 'string' ? body.content : '',
      folderId: body.folderId !== undefined ? String(body.folderId) : '',
      format,
      tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
      isStarred: Boolean(body.isStarred),
      previewSvg: typeof body.previewSvg === 'string' ? body.previewSvg : undefined,
    });

    return res.status(201).json({
      code: 200,
      success: true,
      message: '笔记已保存至服务器',
      data: { note: created },
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error('[API POST /notes] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '创建笔记失败' });
  }
}

// Update note metadata and/or content (supports metadata-only updates without touching note_contents!)
function handleUpdateNote(req: express.Request, res: express.Response) {
  try {
    const userId = extractUserId(req);
    const noteId = String(req.params.id || req.query.id || req.body?.id || '').trim();
    if (!noteId) {
      return res.status(400).json({ code: 400, success: false, message: '缺少笔记 ID' });
    }
    const body = req.body?.updates || req.body?.note || req.body || {};
    const updates: Parameters<typeof updateNoteRecord>[2] = {};

    if (body.title !== undefined) updates.title = String(body.title);
    if (body.folderId !== undefined) updates.folderId = String(body.folderId);
    if (body.format !== undefined && ALLOWED_NOTE_FORMATS.has(String(body.format))) {
      updates.format = String(body.format) as NoteFormat;
    }
    if (body.isStarred !== undefined) updates.isStarred = Boolean(body.isStarred);
    if (body.isDeleted !== undefined) updates.isDeleted = Boolean(body.isDeleted);
    if (Array.isArray(body.tags)) updates.tags = body.tags.map(String);
    if (body.content !== undefined) updates.content = String(body.content);
    if (body.previewSvg !== undefined) updates.previewSvg = String(body.previewSvg);

    const updated = updateNoteRecord(userId, noteId, updates);
    if (!updated) {
      return res.status(404).json({ code: 404, success: false, message: '笔记不存在' });
    }

    return res.json({
      code: 200,
      success: true,
      message: '笔记已更新',
      data: { note: updated },
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error('[API PUT /notes/:id] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '更新笔记失败' });
  }
}

function handleDuplicateNote(req: express.Request, res: express.Response) {
  try {
    const userId = extractUserId(req);
    const noteId = String(req.params.id || req.query.id || req.body?.id || '').trim();
    if (!noteId) {
      return res.status(400).json({ code: 400, success: false, message: '缺少源笔记 ID' });
    }
    const copy = duplicateNoteRecord(userId, noteId);
    if (!copy) {
      return res.status(404).json({ code: 404, success: false, message: '源笔记不存在' });
    }
    return res.json({
      code: 200,
      success: true,
      message: '已创建笔记副本',
      data: { note: copy },
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error('[API POST /notes/:id/duplicate] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '复制笔记失败' });
  }
}

function handleDeleteNote(req: express.Request, res: express.Response) {
  try {
    const userId = extractUserId(req);
    const noteId = String(req.params.id || req.query.id || req.body?.id || '').trim();
    if (!noteId) {
      return res.status(400).json({ code: 400, success: false, message: '缺少笔记 ID' });
    }
    const permanent =
      req.query.permanent === '1' ||
      req.query.permanent === 'true' ||
      Boolean(req.body?.permanent);

    const ok = deleteNoteRecord(userId, noteId, permanent);
    if (!ok) {
      return res.status(404).json({ code: 404, success: false, message: '笔记不存在' });
    }
    return res.json({
      code: 200,
      success: true,
      message: permanent ? '笔记已彻底删除' : '已移入回收站',
      data: { id: noteId, permanent },
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error('[API DELETE /notes/:id] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '删除笔记失败' });
  }
}

function handleBatchNotes(req: express.Request, res: express.Response) {
  try {
    const userId = extractUserId(req);
    const op = String(req.body?.operation || req.body?.op || '').trim();
    const noteIds = Array.isArray(req.body?.noteIds) ? req.body.noteIds.map(String) : [];

    if (!['move', 'star', 'trash', 'restore', 'permanent_delete'].includes(op)) {
      return res.status(400).json({ code: 400, success: false, message: '不支持的批量操作类型' });
    }
    const result = batchNotesAction(userId, op as any, noteIds, {
      folderId: req.body?.folderId !== undefined ? String(req.body.folderId) : undefined,
      isStarred: req.body?.isStarred !== undefined ? Boolean(req.body.isStarred) : undefined,
    });
    return res.json({
      code: 200,
      success: true,
      message: '批量操作已完成',
      data: result,
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error('[API POST /notes/batch] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '批量操作笔记失败' });
  }
}

function handleEmptyTrash(req: express.Request, res: express.Response) {
  try {
    const userId = extractUserId(req);
    const result = emptyTrashRecords(userId);
    return res.json({
      code: 200,
      success: true,
      message: '回收站已清空',
      data: result,
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error('[API POST /trash/empty] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '清空回收站失败' });
  }
}

app.get('/api/notes', handleListNotes);
app.post('/api/notes', handleCreateNote);
app.post('/api/notes/batch', handleBatchNotes);
app.get('/api/notes/:id', handleGetNoteDetail);
app.put('/api/notes/:id', handleUpdateNote);
app.patch('/api/notes/:id', handleUpdateNote);
app.post('/api/notes/:id/duplicate', handleDuplicateNote);
app.delete('/api/notes/:id', handleDeleteNote);
app.post('/api/trash/empty', handleEmptyTrash);

// ==========================================
// 4. Server-Side Full-Text SQL Search & Full Export
// ==========================================
function handleSearch(req: express.Request, res: express.Response) {
  try {
    const userId = extractUserId(req);
    const q = String(req.query.q || req.body?.q || '').trim().slice(0, 120);
    const result = searchWorkspaceRecords(userId, q);
    return res.json({
      code: 200,
      success: true,
      data: result,
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error('[API GET /search] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '服务端检索失败' });
  }
}

function handleExportAll(req: express.Request, res: express.Response) {
  try {
    const userId = extractUserId(req);
    const backup = exportFullUserBackup(userId);
    return res.json({
      code: 200,
      success: true,
      data: backup,
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error('[API GET /export] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '导出全量数据失败' });
  }
}

function handleImportAll(req: express.Request, res: express.Response) {
  try {
    const userId = extractUserId(req);
    const rawMode = String(req.body?.mode || req.query.mode || 'merge').trim().toLowerCase();
    if (rawMode !== 'merge' && rawMode !== 'replace') {
      return res.status(400).json({
        code: 400,
        success: false,
        message: '无效的导入模式，仅支持 merge（合并）或 replace（覆盖）',
      });
    }

    const mode: 'merge' | 'replace' = rawMode;
    let backupPayload: unknown = req.body?.backup !== undefined ? req.body.backup : req.body;
    if (typeof backupPayload === 'string') {
      try {
        backupPayload = JSON.parse(backupPayload);
      } catch {
        return res.status(400).json({
          code: 400,
          success: false,
          message: '备份文件不是有效的 JSON 格式',
        });
      }
    }

    if (!backupPayload || typeof backupPayload !== 'object') {
      return res.status(400).json({
        code: 400,
        success: false,
        message: '请上传有效的全量备份 JSON 数据',
      });
    }

    const result = importFullUserBackup(userId, backupPayload, mode);
    return res.json({
      code: 200,
      success: true,
      message: mode === 'replace' ? '已完成全量覆盖导入' : '已完成全量合并导入',
      data: result,
      serverTime: Date.now(),
    });
  } catch (err: any) {
    const msg = String(err?.message || '');
    const isClientError =
      msg.includes('无效') ||
      msg.includes('未检测到') ||
      msg.includes('超出') ||
      msg.includes('格式');
    if (isClientError) {
      return res.status(400).json({ code: 400, success: false, message: msg });
    }
    console.error('[API POST /import] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '导入全量备份失败，请稍后重试' });
  }
}

app.get('/api/search', handleSearch);
app.get('/api/export', handleExportAll);
app.post('/api/import', handleImportAll);

// ==========================================
// 5. Folders & Frequent Folders
// ==========================================
function handleUpsertFolders(req: express.Request, res: express.Response) {
  try {
    const userId = extractUserId(req);
    const items = Array.isArray(req.body?.folders)
      ? req.body.folders
      : req.body?.folder
      ? [req.body.folder]
      : [req.body];

    const saved = upsertFoldersRecords(userId, items);
    return res.json({
      code: 200,
      success: true,
      message: '文件夹已保存',
      data: { folders: saved },
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error('[API POST /folders] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '保存文件夹失败' });
  }
}

function handleDeleteFolder(req: express.Request, res: express.Response) {
  try {
    const userId = extractUserId(req);
    const folderId = String(req.params.id || req.query.id || req.body?.id || '').trim();
    if (!folderId) {
      return res.status(400).json({ code: 400, success: false, message: '缺少文件夹 ID' });
    }
    const result = deleteFolderRecord(userId, folderId);
    return res.json({
      code: 200,
      success: true,
      message: '文件夹已删除',
      data: result,
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error('[API DELETE /folders/:id] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '删除文件夹失败' });
  }
}

function handleSetFrequentFolders(req: express.Request, res: express.Response) {
  try {
    const userId = extractUserId(req);
    const ids = Array.isArray(req.body?.frequentFolderIds)
      ? req.body.frequentFolderIds.map(String)
      : Array.isArray(req.body?.folderIds)
      ? req.body.folderIds.map(String)
      : [];
    const saved = setFrequentFoldersRecords(userId, ids);
    return res.json({
      code: 200,
      success: true,
      message: '常用目录已更新',
      data: { frequentFolderIds: saved },
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error('[API PUT /frequent-folders] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '更新常用目录失败' });
  }
}

app.post('/api/folders', handleUpsertFolders);
app.put('/api/folders', handleUpsertFolders);
app.delete('/api/folders/:id', handleDeleteFolder);
app.put('/api/frequent-folders', handleSetFrequentFolders);
app.post('/api/frequent-folders', handleSetFrequentFolders);

// ==========================================
// 6. Bookmarks & Bookmark Categories
// ==========================================
function handleUpsertBookmarks(req: express.Request, res: express.Response) {
  try {
    const userId = extractUserId(req);
    const rawItems = Array.isArray(req.body?.bookmarks)
      ? req.body.bookmarks
      : req.body?.bookmark
      ? [req.body.bookmark]
      : [req.body];

    const sanitized = [];
    for (const item of rawItems) {
      if (!item) continue;
      if (item.url !== undefined) {
        const safeUrl = validateSafeHttpUrl(item.url);
        if (!safeUrl) {
          return res.status(400).json({ code: 400, success: false, message: '仅支持有效的 http/https 网址' });
        }
        item.url = safeUrl;
      }
      if (item.iconUrl) {
        const safeIcon = validateSafeHttpUrl(item.iconUrl);
        item.iconUrl = safeIcon || undefined;
      }
      sanitized.push(item);
    }

    const saved = upsertBookmarksRecords(userId, sanitized);
    return res.json({
      code: 200,
      success: true,
      message: '书签已保存',
      data: { bookmarks: saved },
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error('[API POST /bookmarks] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '保存书签失败' });
  }
}

function handleDeleteBookmark(req: express.Request, res: express.Response) {
  try {
    const userId = extractUserId(req);
    const id = String(req.params.id || req.query.id || req.body?.id || '').trim();
    if (!id) {
      return res.status(400).json({ code: 400, success: false, message: '缺少书签 ID' });
    }
    const deletedIds = deleteBookmarksRecords(userId, [id]);
    return res.json({
      code: 200,
      success: true,
      message: '书签已彻底删除',
      data: { deletedIds },
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error('[API DELETE /bookmarks/:id] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '删除书签失败' });
  }
}

function handleBatchBookmarks(req: express.Request, res: express.Response) {
  try {
    const userId = extractUserId(req);
    const op = String(req.body?.operation || req.body?.op || '').trim();
    const bookmarkIds = Array.isArray(req.body?.bookmarkIds) ? req.body.bookmarkIds.map(String) : [];
    if (!['move', 'pin', 'delete'].includes(op)) {
      return res.status(400).json({ code: 400, success: false, message: '不支持的书签批量操作' });
    }
    const affectedIds = batchBookmarksAction(userId, op as any, bookmarkIds, {
      categoryId: req.body?.categoryId !== undefined ? String(req.body.categoryId) : undefined,
      isPinned: req.body?.isPinned !== undefined ? Boolean(req.body.isPinned) : undefined,
    });
    return res.json({
      code: 200,
      success: true,
      message: '书签批量操作已完成',
      data: { affectedIds },
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error('[API POST /bookmarks/batch] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '批量操作书签失败' });
  }
}

function handleReorderBookmarks(req: express.Request, res: express.Response) {
  try {
    const userId = extractUserId(req);
    const orders = Array.isArray(req.body?.orders) ? req.body.orders : [];
    reorderBookmarksRecords(userId, orders);
    return res.json({
      code: 200,
      success: true,
      message: '书签顺序已更新',
      data: { count: orders.length },
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error('[API POST /bookmarks/reorder] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '更新书签排序失败' });
  }
}

function handleUpsertBookmarkCategories(req: express.Request, res: express.Response) {
  try {
    const userId = extractUserId(req);
    const items = Array.isArray(req.body?.categories)
      ? req.body.categories
      : req.body?.category
      ? [req.body.category]
      : [req.body];
    const saved = upsertBookmarkCategoriesRecords(userId, items);
    return res.json({
      code: 200,
      success: true,
      message: '书签目录已保存',
      data: { categories: saved },
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error('[API POST /bookmark-categories] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '保存书签目录失败' });
  }
}

function handleDeleteBookmarkCategory(req: express.Request, res: express.Response) {
  try {
    const userId = extractUserId(req);
    const id = String(req.params.id || req.query.id || req.body?.id || '').trim();
    if (!id) {
      return res.status(400).json({ code: 400, success: false, message: '缺少书签目录 ID' });
    }
    const result = deleteBookmarkCategoryRecord(userId, id);
    return res.json({
      code: 200,
      success: true,
      message: '书签目录已删除',
      data: result,
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error('[API DELETE /bookmark-categories/:id] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '删除书签目录失败' });
  }
}

app.post('/api/bookmarks', handleUpsertBookmarks);
app.put('/api/bookmarks', handleUpsertBookmarks);
app.post('/api/bookmarks/batch', handleBatchBookmarks);
app.post('/api/bookmarks/reorder', handleReorderBookmarks);
app.delete('/api/bookmarks/:id', handleDeleteBookmark);

app.post('/api/bookmark-categories', handleUpsertBookmarkCategories);
app.put('/api/bookmark-categories', handleUpsertBookmarkCategories);
app.delete('/api/bookmark-categories/:id', handleDeleteBookmarkCategory);

// ==========================================
// 7. User Settings (Server-side UI Preferences)
// ==========================================
function handleSaveSetting(req: express.Request, res: express.Response) {
  try {
    const userId = extractUserId(req);
    const key = String(req.body?.key || '').trim();
    if (!key) {
      return res.status(400).json({ code: 400, success: false, message: '缺少设置键名' });
    }
    saveUserSetting(userId, key, String(req.body?.value ?? ''));
    return res.json({
      code: 200,
      success: true,
      data: { key, value: String(req.body?.value ?? '') },
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error('[API PUT /settings] Error:', err);
    return res.status(500).json({ code: 500, success: false, message: '保存偏好设置失败' });
  }
}

app.put('/api/settings', handleSaveSetting);
app.post('/api/settings', handleSaveSetting);

// ==========================================
// 8. Automatic Target Website Favicon Resolver (SSRF-safe)
// ==========================================
function isPrivateIpAddress(ip: string): boolean {
  const clean = ip.replace(/^::ffff:/i, '');
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(clean)) {
    const lower = clean.toLowerCase();
    if (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80')
    ) {
      return true;
    }
    return false;
  }
  return true;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/\s+/g, ' ')
    .trim();
}

function extractIconAndTitleFromHtml(html: string, baseUrl: string): { iconUrl?: string; title?: string } {
  let title: string | undefined;
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch && titleMatch[1]) {
    const decoded = decodeHtmlEntities(titleMatch[1]);
    if (decoded) {
      title = decoded.slice(0, 120);
    }
  }

  const linkRegex = /<link\b[^>]*>/gi;
  const candidates: { href: string; score: number }[] = [];
  let match: RegExpExecArray | null;

  while ((match = linkRegex.exec(html)) !== null) {
    const tag = match[0];
    const relMatch = tag.match(/\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const hrefMatch = tag.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (!relMatch || !hrefMatch) continue;

    const rel = (relMatch[1] || relMatch[2] || relMatch[3] || '').toLowerCase();
    const rawHref = (hrefMatch[1] || hrefMatch[2] || hrefMatch[3] || '').trim();
    if (!rawHref || rawHref.startsWith('data:')) continue;

    const relTokens = rel.split(/\s+/).filter(Boolean);
    const isIconRel =
      relTokens.includes('icon') ||
      relTokens.includes('apple-touch-icon') ||
      relTokens.includes('apple-touch-icon-precomposed') ||
      rel === 'shortcut icon';
    if (!isIconRel) continue;

    let resolvedHref = '';
    try {
      const resolved = new URL(decodeHtmlEntities(rawHref), baseUrl);
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue;
      resolvedHref = resolved.toString();
    } catch {
      continue;
    }

    let score = 10;
    if (rel === 'icon' || rel === 'shortcut icon') score += 20;
    if (relTokens.includes('apple-touch-icon')) score += 15;
    if (/\.svg(\?|$)/i.test(resolvedHref)) score += 18;
    else if (/\.png(\?|$)/i.test(resolvedHref)) score += 12;
    else if (/\.ico(\?|$)/i.test(resolvedHref)) score += 6;

    const sizesMatch = tag.match(/\bsizes\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const sizesStr = (sizesMatch?.[1] || sizesMatch?.[2] || sizesMatch?.[3] || '').toLowerCase();
    if (sizesStr === 'any') {
      score += 15;
    } else {
      const dim = sizesStr.match(/(\d+)x(\d+)/);
      if (dim) {
        const w = Number(dim[1]);
        if (w >= 32 && w <= 192) score += 10;
        else if (w > 192) score += 6;
      }
    }

    candidates.push({ href: resolvedHref, score });
  }

  candidates.sort((a, b) => b.score - a.score);
  return {
    iconUrl: candidates[0]?.href,
    title,
  };
}

async function handleFetchBookmarkFavicon(req: express.Request, res: express.Response) {
  const rawUrl = String(req.query.url || req.body?.url || '').trim();
  if (!rawUrl) {
    return res.status(400).json({ code: 400, success: false, message: '缺少 url 参数' });
  }

  const safeUrl = validateSafeHttpUrl(rawUrl);
  if (!safeUrl) {
    return res.status(400).json({ code: 400, success: false, message: '仅支持有效的 http/https 网址' });
  }

  const parsed = new URL(safeUrl);
  const defaultIconUrl = `${parsed.origin}/favicon.ico`;
  const hostname = parsed.hostname.toLowerCase();

  if (
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    (net.isIP(hostname) && isPrivateIpAddress(hostname))
  ) {
    return res.json({
      code: 200,
      success: true,
      data: { iconUrl: defaultIconUrl, resolvedFromHtml: false },
    });
  }

  // Resolve DNS and block private/loopback IPs
  try {
    const records = await dns.promises.lookup(hostname, { all: true });
    if (!records.length || records.some((r) => isPrivateIpAddress(r.address))) {
      return res.json({
        code: 200,
        success: true,
        data: { iconUrl: defaultIconUrl, resolvedFromHtml: false },
      });
    }
  } catch {
    return res.json({
      code: 200,
      success: true,
      data: { iconUrl: defaultIconUrl, resolvedFromHtml: false },
    });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3800);

  try {
    const response = await fetch(parsed.toString(), {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
    });

    const finalUrl = response.url || parsed.toString();
    let finalOrigin = parsed.origin;
    try {
      const finalParsed = new URL(finalUrl);
      if (finalParsed.protocol === 'http:' || finalParsed.protocol === 'https:') {
        finalOrigin = finalParsed.origin;
      }
    } catch {}

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (!response.ok || (!contentType.includes('text/html') && !contentType.includes('xhtml'))) {
      return res.json({
        code: 200,
        success: true,
        data: { iconUrl: `${finalOrigin}/favicon.ico`, resolvedFromHtml: false },
      });
    }

    const reader = response.body?.getReader();
    let htmlChunk = '';
    if (reader) {
      const decoder = new TextDecoder('utf-8', { fatal: false });
      let bytesRead = 0;
      const MAX_BYTES = 131072;
      while (bytesRead < MAX_BYTES) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        bytesRead += value.byteLength;
        htmlChunk += decoder.decode(value, { stream: true });
        if (/<\/head>/i.test(htmlChunk)) break;
      }
      try {
        await reader.cancel();
      } catch {}
    } else {
      htmlChunk = (await response.text()).slice(0, 131072);
    }

    const extracted = extractIconAndTitleFromHtml(htmlChunk, finalUrl);
    return res.json({
      code: 200,
      success: true,
      data: {
        iconUrl: extracted.iconUrl || `${finalOrigin}/favicon.ico`,
        title: extracted.title,
        resolvedFromHtml: Boolean(extracted.iconUrl),
      },
    });
  } catch {
    return res.json({
      code: 200,
      success: true,
      data: { iconUrl: defaultIconUrl, resolvedFromHtml: false },
    });
  } finally {
    clearTimeout(timeout);
  }
}

app.get('/api/bookmark-favicon', handleFetchBookmarkFavicon);

// ==========================================
// 9. Unified Query Action Dispatcher (compatible with PHP api.php deployment)
// ==========================================
app.all(['/api.php', '/api'], (req, res) => {
  const action = String(req.query.action || req.body?.action || '').trim();
  switch (action) {
    case 'ping':
    case 'health':
      return handleHealth(req, res);
    case 'workspace':
      return handleGetWorkspace(req, res);
    case 'list_notes':
      return handleListNotes(req, res);
    case 'get_note':
      return handleGetNoteDetail(req, res);
    case 'create_note':
      return handleCreateNote(req, res);
    case 'update_note':
      return handleUpdateNote(req, res);
    case 'duplicate_note':
      return handleDuplicateNote(req, res);
    case 'delete_note':
      return handleDeleteNote(req, res);
    case 'batch_notes':
      return handleBatchNotes(req, res);
    case 'empty_trash':
      return handleEmptyTrash(req, res);
    case 'search':
      return handleSearch(req, res);
    case 'export':
      return handleExportAll(req, res);
    case 'import':
      return handleImportAll(req, res);
    case 'upsert_folder':
      return handleUpsertFolders(req, res);
    case 'delete_folder':
      return handleDeleteFolder(req, res);
    case 'save_frequent_folders':
      return handleSetFrequentFolders(req, res);
    case 'upsert_bookmark':
      return handleUpsertBookmarks(req, res);
    case 'delete_bookmark':
      return handleDeleteBookmark(req, res);
    case 'batch_bookmarks':
      return handleBatchBookmarks(req, res);
    case 'reorder_bookmarks':
      return handleReorderBookmarks(req, res);
    case 'upsert_bookmark_category':
      return handleUpsertBookmarkCategories(req, res);
    case 'delete_bookmark_category':
      return handleDeleteBookmarkCategory(req, res);
    case 'save_setting':
      return handleSaveSetting(req, res);
    case 'fetch_favicon':
      return handleFetchBookmarkFavicon(req, res);
    default:
      if (req.method === 'GET' && !action) {
        return handleGetWorkspace(req, res);
      }
      return res.status(400).json({
        code: 400,
        success: false,
        message: `未知的操作指令 action: ${action}`,
      });
  }
});

// ==========================================
// 10. Start Server with Vite Middleware (Dev) or Static (Prod)
// ==========================================
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Fengye Notes Server v4.0] running on http://0.0.0.0:${PORT} (SQLite normalized relational mode)`);
  });
}

startServer();
