<?php
/**
 * ==============================================================================
 * 枫叶云笔记 (Fengye Cloud Notes) v4.0 - 纯服务端 MySQL 规范化接口 (PDO)
 * ==============================================================================
 *
 * 对应数据库表 (详见 docs/init.sql v4.0):
 * - folders              笔记目录树（含常用目录标记）
 * - notes                笔记轻量元数据（不含 content 大字段）
 * - note_contents        笔记正文独立表（1:1 关联 notes.id，按需加载 + 纯文本搜索列）
 * - tags / note_tags     规范化标签字典与关联表
 * - bookmark_categories  网站书签树形目录
 * - bookmarks            网站书签表
 * - user_settings        用户服务端偏好设置表
 *
 * 接口清单 (?action=xxx):
 * - GET    ?action=health                    健康检查与统计
 * - GET    ?action=workspace                 加载工作区（不含笔记正文 content）
 * - GET    ?action=list_notes                按目录/标星/格式/标签查询笔记元数据列表
 * - GET    ?action=get_note&id=xxx           按需加载单篇笔记完整正文（JOIN note_contents）
 * - POST   ?action=create_note               创建笔记（事务写入 notes + note_contents + note_tags）
 * - PUT    ?action=update_note&id=xxx        更新元数据与/或正文（仅修改元数据时不传输正文）
 * - POST   ?action=duplicate_note&id=xxx     服务端直接复制笔记及正文
 * - DELETE ?action=delete_note&id=xxx        移入回收站或 permanent=1 彻底删除（级联清理正文与标签）
 * - POST   ?action=batch_notes               批量移动/标星/移入回收站/还原/彻底删除
 * - POST   ?action=empty_trash               清空回收站
 * - GET    ?action=search&q=xxx              服务端 SQL 全文检索（含正文片段截取）
 * - GET    ?action=export                    服务端组装全量 JSON 备份
 * - POST   ?action=upsert_folder             新增/更新文件夹（支持批量）
 * - DELETE ?action=delete_folder&id=xxx      删除文件夹及其子目录（笔记移入回收站）
 * - POST   ?action=save_frequent_folders     更新常用目录列表及顺序
 * - POST   ?action=upsert_bookmark           新增/更新书签（支持批量）
 * - DELETE ?action=delete_bookmark&id=xxx    彻底删除书签
 * - POST   ?action=batch_bookmarks           批量移动/置顶/删除书签
 * - POST   ?action=reorder_bookmarks         批量更新书签排序
 * - POST   ?action=upsert_bookmark_category  新增/更新书签目录
 * - DELETE ?action=delete_bookmark_category  删除书签目录（书签安全上移）
 * - POST   ?action=save_setting              保存用户偏好设置
 * ==============================================================================
 */

header('Content-Type: application/json; charset=utf-8');

$configFile = __DIR__ . '/config.php';
$config = file_exists($configFile) ? require $configFile : [
    'db' => [
        'host' => getenv('DB_HOST') ?: '127.0.0.1',
        'port' => (int)(getenv('DB_PORT') ?: 3306),
        'dbname' => getenv('DB_NAME') ?: 'fengye_notes',
        'username' => getenv('DB_USER') ?: 'root',
        'password' => getenv('DB_PASS') ?: '',
        'charset' => 'utf8mb4',
    ],
    'auth' => [
        'enable_token' => false,
        'secret_token' => getenv('CLOUD_API_TOKEN') ?: '',
    ],
];

header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Authorization, X-Requested-With, X-User-Id, X-Api-Key');
header('Access-Control-Max-Age: 86400');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

function jsonResponse(int $code, bool $success, string $message, $data = null): void {
    http_response_code($code);
    echo json_encode([
        'code' => $code,
        'success' => $success,
        'message' => $message,
        'data' => $data,
        'serverTime' => (int)(microtime(true) * 1000),
    ], JSON_UNESCAPED_UNICODE);
    exit;
}

function getJsonBody(): array {
    $raw = file_get_contents('php://input');
    if (!$raw) return [];
    $decoded = json_decode($raw, true);
    return is_array($decoded) ? $decoded : [];
}

function getUserId(array $body): string {
    $raw = $_SERVER['HTTP_X_USER_ID'] ?? ($_GET['userId'] ?? ($body['userId'] ?? 'default_user'));
    $cleaned = preg_replace('/[^a-zA-Z0-9_@.\-]/', '', trim((string)$raw));
    return $cleaned !== '' ? substr($cleaned, 0, 64) : 'default_user';
}

function validateSafeHttpUrl(string $raw): ?string {
    $trimmed = trim($raw);
    if ($trimmed === '') return null;
    if (preg_match('/^(javascript|data|vbscript|file):/i', $trimmed)) return null;
    $candidate = preg_match('/^https?:\/\//i', $trimmed) ? $trimmed : ('https://' . $trimmed);
    $parts = parse_url($candidate);
    if (!$parts || empty($parts['scheme']) || empty($parts['host'])) return null;
    $scheme = strtolower($parts['scheme']);
    if ($scheme !== 'http' && $scheme !== 'https') return null;
    return $candidate;
}

function extractPlainText(string $content, string $format): string {
    $raw = trim($content);
    if ($raw === '') return '';

    if ($format === 'mindmap') {
        $decoded = json_decode($raw, true);
        if (is_array($decoded)) {
            $texts = [];
            $walk = function ($node) use (&$walk, &$texts) {
                if (!is_array($node)) return;
                if (!empty($node['data']['text']) && is_string($node['data']['text'])) {
                    $texts[] = trim($node['data']['text']);
                } elseif (!empty($node['text']) && is_string($node['text'])) {
                    $texts[] = trim($node['text']);
                }
                if (!empty($node['data']['note']) && is_string($node['data']['note'])) {
                    $texts[] = trim($node['data']['note']);
                }
                if (!empty($node['children']) && is_array($node['children'])) {
                    foreach ($node['children'] as $child) $walk($child);
                }
            };
            $walk($decoded['root'] ?? $decoded);
            return trim(preg_replace('/\s+/u', ' ', implode(' ', $texts)));
        }
    }

    if ($format === 'drawio') {
        $texts = [];
        if (preg_match_all('/\bvalue="([^"]+)"/i', $raw, $matches)) {
            foreach ($matches[1] as $val) {
                $clean = html_entity_decode(strip_tags(html_entity_decode($val, ENT_QUOTES, 'UTF-8')), ENT_QUOTES, 'UTF-8');
                $clean = trim(preg_replace('/\s+/u', ' ', $clean));
                if ($clean !== '') $texts[] = $clean;
            }
        }
        return implode(' ', $texts);
    }

    $text = preg_replace('/!\[([^\]]*)\]\([^)]*\)/u', '$1', $raw);
    $text = preg_replace('/\[([^\]]+)\]\([^)]*\)/u', '$1', $text);
    $text = preg_replace('/^#{1,6}\s+/mu', '', $text);
    $text = preg_replace('/[*_~`>|]/u', ' ', $text);
    return trim(preg_replace('/\s+/u', ' ', $text));
}

function deriveSummary(string $plainText, int $maxLen = 180): string {
    $clean = trim(preg_replace('/\s+/u', ' ', $plainText));
    if ($clean === '') return '';
    return mb_strlen($clean, 'UTF-8') > $maxLen
        ? mb_substr($clean, 0, $maxLen, 'UTF-8') . '…'
        : $clean;
}

function countWordsUtf8(string $plainText): int {
    $clean = trim($plainText);
    if ($clean === '') return 0;
    preg_match_all('/[\x{4e00}-\x{9fff}]/u', $clean, $cjk);
    $nonCjk = trim(preg_replace('/[\x{4e00}-\x{9fff}]/u', ' ', $clean));
    $latin = $nonCjk === '' ? 0 : count(preg_split('/\s+/u', $nonCjk, -1, PREG_SPLIT_NO_EMPTY));
    return count($cjk[0]) + $latin;
}

function buildSnippet(string $plainText, string $query, int $beforeRadius = 18, int $afterRadius = 72): ?string {
    $q = trim($query);
    if ($plainText === '' || $q === '') return null;
    $pos = mb_stripos($plainText, $q, 0, 'UTF-8');
    if ($pos === false) return null;
    $len = mb_strlen($plainText, 'UTF-8');
    $start = max(0, $pos - $beforeRadius);
    $end = min($len, $pos + mb_strlen($q, 'UTF-8') + $afterRadius);
    $prefix = $start > 0 ? '…' : '';
    $suffix = $end < $len ? '…' : '';
    return $prefix . trim(mb_substr($plainText, $start, $end - $start, 'UTF-8')) . $suffix;
}

function loadTagsMap(PDO $pdo, string $userId, ?array $noteIds = null): array {
    $map = [];
    if ($noteIds !== null && count($noteIds) > 0) {
        $placeholders = implode(',', array_fill(0, count($noteIds), '?'));
        $stmt = $pdo->prepare(
            "SELECT nt.note_id, t.name
             FROM note_tags nt
             INNER JOIN tags t ON t.id = nt.tag_id
             WHERE t.user_id = ? AND nt.note_id IN ($placeholders)
             ORDER BY t.name ASC"
        );
        $stmt->execute(array_merge([$userId], array_values($noteIds)));
    } else {
        $stmt = $pdo->prepare(
            "SELECT nt.note_id, t.name
             FROM note_tags nt
             INNER JOIN tags t ON t.id = nt.tag_id
             WHERE t.user_id = ?
             ORDER BY t.name ASC"
        );
        $stmt->execute([$userId]);
    }
    foreach ($stmt->fetchAll() as $row) {
        $nid = (string)$row['note_id'];
        if (!isset($map[$nid])) $map[$nid] = [];
        $map[$nid][] = (string)$row['name'];
    }
    return $map;
}

function replaceNoteTags(PDO $pdo, string $userId, string $noteId, array $tags, string $nowStr): array {
    $clean = [];
    foreach ($tags as $t) {
        $name = mb_substr(trim((string)$t), 0, 64, 'UTF-8');
        if ($name !== '' && !in_array($name, $clean, true)) {
            $clean[] = $name;
        }
    }

    $del = $pdo->prepare('DELETE FROM note_tags WHERE note_id = ?');
    $del->execute([$noteId]);

    $findTag = $pdo->prepare('SELECT id FROM tags WHERE user_id = ? AND name = ?');
    $insTag = $pdo->prepare('INSERT INTO tags (id, user_id, name, created_at) VALUES (?, ?, ?, ?)');
    $insLink = $pdo->prepare('INSERT IGNORE INTO note_tags (note_id, tag_id) VALUES (?, ?)');

    foreach ($clean as $tagName) {
        $findTag->execute([$userId, $tagName]);
        $row = $findTag->fetch();
        $tagId = $row ? (string)$row['id'] : ('tag-' . bin2hex(random_bytes(6)));
        if (!$row) {
            $insTag->execute([$tagId, $userId, $tagName, $nowStr]);
        }
        $insLink->execute([$noteId, $tagId]);
    }
    return $clean;
}

function formatNoteMetaRow(array $row, array $tags): array {
    $format = (string)($row['format'] ?? 'markdown');
    return [
        'id' => (string)$row['id'],
        'title' => (string)$row['title'],
        'summary' => (string)($row['summary'] ?? ''),
        'folderId' => (string)($row['folder_id'] ?? ''),
        'format' => $format,
        'type' => ($format === 'mindmap' || $format === 'drawio') ? $format : 'markdown',
        'wordCount' => (int)($row['word_count'] ?? 0),
        'contentSize' => (int)($row['content_size'] ?? 0),
        'isStarred' => (bool)$row['is_starred'],
        'isDeleted' => (bool)$row['is_deleted'],
        'deletedAt' => $row['deleted_at'] ?: null,
        'tags' => $tags,
        'createdAt' => (string)$row['created_at'],
        'updatedAt' => (string)$row['updated_at'],
        'updatedAtMs' => (int)($row['updated_at_ms'] ?? 0),
        'contentLoaded' => false,
    ];
}

// Token authentication check
if (!empty($config['auth']['enable_token']) && !empty($config['auth']['secret_token'])) {
    $expected = trim((string)$config['auth']['secret_token']);
    $headerKey = trim((string)($_SERVER['HTTP_X_API_KEY'] ?? ''));
    $authHeader = trim((string)($_SERVER['HTTP_AUTHORIZATION'] ?? ''));
    $token = preg_match('/^Bearer\s+(.+)$/i', $authHeader, $m) ? trim($m[1]) : $headerKey;
    if ($token === '' || !hash_equals($expected, $token)) {
        jsonResponse(401, false, '认证失败：API Token 无效或未授权');
    }
}

try {
    $dsn = sprintf(
        'mysql:host=%s;port=%d;dbname=%s;charset=%s',
        $config['db']['host'],
        $config['db']['port'],
        $config['db']['dbname'],
        $config['db']['charset'] ?? 'utf8mb4'
    );
    $pdo = new PDO($dsn, $config['db']['username'], $config['db']['password'], [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
    ]);
} catch (Throwable $e) {
    jsonResponse(500, false, '数据库连接失败');
}

$body = getJsonBody();
$userId = getUserId($body);
$action = trim((string)($_GET['action'] ?? ($body['action'] ?? 'workspace')));
$nowStr = date('Y-m-d H:i:s');
$nowMs = (int)(microtime(true) * 1000);
$allowedFormats = ['markdown', 'mindmap', 'drawio', 'text'];

switch ($action) {
    case 'health':
    case 'ping': {
        $cnt = function (string $table) use ($pdo, $userId): int {
            $stmt = $pdo->prepare("SELECT COUNT(*) FROM `$table` WHERE user_id = ?");
            $stmt->execute([$userId]);
            return (int)$stmt->fetchColumn();
        };
        jsonResponse(200, true, '枫叶云笔记纯服务端连接正常', [
            'service' => 'fengye-notes-php-server-only',
            'version' => '4.0.0',
            'userId' => $userId,
            'noteCount' => $cnt('notes'),
            'folderCount' => $cnt('folders'),
            'bookmarksCount' => $cnt('bookmarks'),
            'bookmarkCategoriesCount' => $cnt('bookmark_categories'),
            'tagsCount' => $cnt('tags'),
        ]);
    }

    case 'workspace': {
        $fStmt = $pdo->prepare('SELECT * FROM folders WHERE user_id = ? ORDER BY order_num ASC, created_at ASC');
        $fStmt->execute([$userId]);
        $folderRows = $fStmt->fetchAll();

        $folders = [];
        $freqRows = [];
        foreach ($folderRows as $r) {
            $folders[] = [
                'id' => (string)$r['id'],
                'name' => (string)$r['name'],
                'parentId' => $r['parent_id'] ?: null,
                'order' => (int)$r['order_num'],
                'isOpen' => !(bool)$r['is_collapsed'],
                'createdAt' => (string)$r['created_at'],
                'updatedAt' => (string)$r['updated_at'],
                'updatedAtMs' => (int)$r['updated_at_ms'],
            ];
            if (!empty($r['is_frequent'])) {
                $freqRows[] = ['id' => (string)$r['id'], 'order' => (int)$r['frequent_order']];
            }
        }
        usort($freqRows, fn($a, $b) => $a['order'] <=> $b['order']);
        $frequentFolderIds = array_column($freqRows, 'id');

        // Metadata ONLY — note_contents is NOT queried!
        $nStmt = $pdo->prepare(
            'SELECT id, folder_id, title, summary, format, word_count, content_size,
                    is_starred, is_deleted, deleted_at, created_at, updated_at, updated_at_ms
             FROM notes WHERE user_id = ? ORDER BY created_at DESC'
        );
        $nStmt->execute([$userId]);
        $tagsMap = loadTagsMap($pdo, $userId);
        $notes = [];
        foreach ($nStmt->fetchAll() as $r) {
            $notes[] = formatNoteMetaRow($r, $tagsMap[(string)$r['id']] ?? []);
        }

        $tStmt = $pdo->prepare('SELECT name FROM tags WHERE user_id = ? ORDER BY name ASC');
        $tStmt->execute([$userId]);
        $tags = array_column($tStmt->fetchAll(), 'name');

        $bcStmt = $pdo->prepare('SELECT * FROM bookmark_categories WHERE user_id = ? ORDER BY order_num ASC, created_at ASC');
        $bcStmt->execute([$userId]);
        $bookmarkCategories = array_map(fn($r) => [
            'id' => (string)$r['id'],
            'name' => (string)$r['name'],
            'parentId' => $r['parent_id'] ?: null,
            'order' => (int)$r['order_num'],
            'isOpen' => !(bool)$r['is_collapsed'],
            'color' => $r['color'] ?: null,
            'createdAt' => (string)$r['created_at'],
            'updatedAt' => (string)$r['updated_at'],
            'updatedAtMs' => (int)$r['updated_at_ms'],
        ], $bcStmt->fetchAll());

        $bmStmt = $pdo->prepare('SELECT * FROM bookmarks WHERE user_id = ? ORDER BY order_num ASC, updated_at DESC');
        $bmStmt->execute([$userId]);
        $bookmarks = array_map(fn($r) => [
            'id' => (string)$r['id'],
            'title' => (string)$r['title'],
            'url' => (string)$r['url'],
            'description' => (string)($r['description'] ?? ''),
            'categoryId' => (string)($r['category_id'] ?? ''),
            'tags' => [],
            'isPinned' => (bool)$r['is_pinned'],
            'order' => (int)$r['order_num'],
            'iconUrl' => $r['icon_url'] ?: null,
            'createdAt' => (string)$r['created_at'],
            'updatedAt' => (string)$r['updated_at'],
            'updatedAtMs' => (int)$r['updated_at_ms'],
        ], $bmStmt->fetchAll());

        $sStmt = $pdo->prepare('SELECT setting_key, setting_value FROM user_settings WHERE user_id = ?');
        $sStmt->execute([$userId]);
        $settings = [];
        foreach ($sStmt->fetchAll() as $s) {
            if ($s['setting_value'] !== null) {
                $settings[(string)$s['setting_key']] = (string)$s['setting_value'];
            }
        }

        jsonResponse(200, true, '工作区数据加载成功', [
            'folders' => $folders,
            'frequentFolderIds' => $frequentFolderIds,
            'notes' => $notes,
            'tags' => $tags,
            'bookmarkCategories' => $bookmarkCategories,
            'bookmarks' => $bookmarks,
            'settings' => $settings,
        ]);
    }

    case 'get_note': {
        $noteId = trim((string)($_GET['id'] ?? ($body['id'] ?? '')));
        if ($noteId === '') jsonResponse(400, false, '缺少笔记 ID');

        $stmt = $pdo->prepare(
            'SELECT n.id, n.folder_id, n.title, n.summary, n.format, n.word_count, n.content_size,
                    n.is_starred, n.is_deleted, n.deleted_at, n.created_at, n.updated_at, n.updated_at_ms,
                    c.content, c.preview_svg, c.version AS content_version
             FROM notes n
             LEFT JOIN note_contents c ON c.note_id = n.id
             WHERE n.user_id = ? AND n.id = ?'
        );
        $stmt->execute([$userId, $noteId]);
        $row = $stmt->fetch();
        if (!$row) jsonResponse(404, false, '笔记不存在');

        $tagsMap = loadTagsMap($pdo, $userId, [$noteId]);
        $note = formatNoteMetaRow($row, $tagsMap[$noteId] ?? []);
        $note['content'] = (string)($row['content'] ?? '');
        $note['previewSvg'] = $row['preview_svg'] ?: null;
        $note['contentVersion'] = (int)($row['content_version'] ?? 1);
        $note['contentLoaded'] = true;

        jsonResponse(200, true, '加载笔记正文成功', ['note' => $note]);
    }

    case 'create_note': {
        $in = $body['note'] ?? $body;
        $id = !empty($in['id']) ? trim((string)$in['id']) : ('note-' . $nowMs . '-' . bin2hex(random_bytes(3)));
        $title = trim((string)($in['title'] ?? '')) ?: '无标题笔记';
        $format = in_array((string)($in['format'] ?? 'markdown'), $allowedFormats, true) ? (string)$in['format'] : 'markdown';
        $content = (string)($in['content'] ?? '');
        $folderId = (string)($in['folderId'] ?? '');
        $plainText = extractPlainText($content, $format);
        $summary = deriveSummary($plainText);
        $wordCount = countWordsUtf8($plainText);
        $contentSize = strlen($content);
        $contentHash = hash('sha256', $content);
        $tags = is_array($in['tags'] ?? null) ? $in['tags'] : [];

        $pdo->beginTransaction();
        try {
            $pdo->prepare(
                'INSERT INTO notes (id, user_id, folder_id, title, summary, format, word_count, content_size, is_starred, is_deleted, deleted_at, created_at, updated_at, updated_at_ms)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?)'
            )->execute([$id, $userId, $folderId, $title, $summary, $format, $wordCount, $contentSize, !empty($in['isStarred']) ? 1 : 0, $nowStr, $nowStr, $nowMs]);

            $pdo->prepare(
                'INSERT INTO note_contents (note_id, content, plain_text, preview_svg, content_hash, version, updated_at)
                 VALUES (?, ?, ?, ?, ?, 1, ?)'
            )->execute([$id, $content, $plainText, $in['previewSvg'] ?? null, $contentHash, $nowStr]);

            $savedTags = replaceNoteTags($pdo, $userId, $id, $tags, $nowStr);
            $pdo->commit();
        } catch (Throwable $e) {
            $pdo->rollBack();
            jsonResponse(500, false, '创建笔记失败');
        }

        jsonResponse(200, true, '笔记已保存至服务器', [
            'note' => [
                'id' => $id,
                'title' => $title,
                'summary' => $summary,
                'content' => $content,
                'folderId' => $folderId,
                'format' => $format,
                'type' => ($format === 'mindmap' || $format === 'drawio') ? $format : 'markdown',
                'wordCount' => $wordCount,
                'contentSize' => $contentSize,
                'isStarred' => !empty($in['isStarred']),
                'isDeleted' => false,
                'tags' => $savedTags,
                'contentVersion' => 1,
                'contentLoaded' => true,
                'createdAt' => $nowStr,
                'updatedAt' => $nowStr,
                'updatedAtMs' => $nowMs,
            ],
        ]);
    }

    case 'update_note': {
        $noteId = trim((string)($_GET['id'] ?? ($body['id'] ?? '')));
        if ($noteId === '') jsonResponse(400, false, '缺少笔记 ID');

        $stmt = $pdo->prepare('SELECT * FROM notes WHERE user_id = ? AND id = ?');
        $stmt->execute([$userId, $noteId]);
        $existing = $stmt->fetch();
        if (!$existing) jsonResponse(404, false, '笔记不存在');

        $in = $body['updates'] ?? ($body['note'] ?? $body);
        $nextTitle = array_key_exists('title', $in) ? (trim((string)$in['title']) ?: '未命名笔记') : (string)$existing['title'];
        $nextFolderId = array_key_exists('folderId', $in) ? (string)$in['folderId'] : (string)$existing['folder_id'];
        $nextFormat = (array_key_exists('format', $in) && in_array((string)$in['format'], $allowedFormats, true))
            ? (string)$in['format'] : (string)$existing['format'];
        $nextStarred = array_key_exists('isStarred', $in) ? (!empty($in['isStarred']) ? 1 : 0) : (int)$existing['is_starred'];
        $nextDeleted = array_key_exists('isDeleted', $in) ? (!empty($in['isDeleted']) ? 1 : 0) : (int)$existing['is_deleted'];
        $nextDeletedAt = array_key_exists('isDeleted', $in)
            ? (!empty($in['isDeleted']) ? ($existing['deleted_at'] ?: $nowStr) : null)
            : $existing['deleted_at'];

        $nextSummary = (string)$existing['summary'];
        $nextWordCount = (int)$existing['word_count'];
        $nextContentSize = (int)$existing['content_size'];
        $hasContent = array_key_exists('content', $in);

        $pdo->beginTransaction();
        try {
            if ($hasContent) {
                $content = (string)$in['content'];
                $plainText = extractPlainText($content, $nextFormat);
                $nextSummary = deriveSummary($plainText);
                $nextWordCount = countWordsUtf8($plainText);
                $nextContentSize = strlen($content);
                $contentHash = hash('sha256', $content);

                $pdo->prepare(
                    'INSERT INTO note_contents (note_id, content, plain_text, preview_svg, content_hash, version, updated_at)
                     VALUES (?, ?, ?, ?, ?, 1, ?)
                     ON DUPLICATE KEY UPDATE
                       content = VALUES(content),
                       plain_text = VALUES(plain_text),
                       preview_svg = COALESCE(VALUES(preview_svg), preview_svg),
                       content_hash = VALUES(content_hash),
                       version = version + 1,
                       updated_at = VALUES(updated_at)'
                )->execute([$noteId, $content, $plainText, $in['previewSvg'] ?? null, $contentHash, $nowStr]);
            }

            $pdo->prepare(
                'UPDATE notes
                 SET folder_id = ?, title = ?, summary = ?, format = ?, word_count = ?, content_size = ?,
                     is_starred = ?, is_deleted = ?, deleted_at = ?, updated_at = ?, updated_at_ms = ?
                 WHERE user_id = ? AND id = ?'
            )->execute([
                $nextFolderId, $nextTitle, $nextSummary, $nextFormat, $nextWordCount, $nextContentSize,
                $nextStarred, $nextDeleted, $nextDeletedAt, $nowStr, $nowMs, $userId, $noteId
            ]);

            if (array_key_exists('tags', $in) && is_array($in['tags'])) {
                replaceNoteTags($pdo, $userId, $noteId, $in['tags'], $nowStr);
            }
            $pdo->commit();
        } catch (Throwable $e) {
            $pdo->rollBack();
            jsonResponse(500, false, '更新笔记失败');
        }

        $tagsMap = loadTagsMap($pdo, $userId, [$noteId]);
        $resultNote = [
            'id' => $noteId,
            'title' => $nextTitle,
            'summary' => $nextSummary,
            'folderId' => $nextFolderId,
            'format' => $nextFormat,
            'type' => ($nextFormat === 'mindmap' || $nextFormat === 'drawio') ? $nextFormat : 'markdown',
            'wordCount' => $nextWordCount,
            'contentSize' => $nextContentSize,
            'isStarred' => (bool)$nextStarred,
            'isDeleted' => (bool)$nextDeleted,
            'deletedAt' => $nextDeletedAt,
            'tags' => $tagsMap[$noteId] ?? [],
            'createdAt' => (string)$existing['created_at'],
            'updatedAt' => $nowStr,
            'updatedAtMs' => $nowMs,
            'contentLoaded' => $hasContent,
        ];
        if ($hasContent) {
            $resultNote['content'] = (string)$in['content'];
        }
        jsonResponse(200, true, '笔记已更新', ['note' => $resultNote]);
    }

    case 'delete_note': {
        $noteId = trim((string)($_GET['id'] ?? ($body['id'] ?? '')));
        if ($noteId === '') jsonResponse(400, false, '缺少笔记 ID');
        $permanent = !empty($_GET['permanent']) || !empty($body['permanent']);
        if ($permanent) {
            $pdo->prepare('DELETE FROM notes WHERE user_id = ? AND id = ?')->execute([$userId, $noteId]);
        } else {
            $pdo->prepare('UPDATE notes SET is_deleted = 1, deleted_at = ?, updated_at = ?, updated_at_ms = ? WHERE user_id = ? AND id = ?')
                ->execute([$nowStr, $nowStr, $nowMs, $userId, $noteId]);
        }
        jsonResponse(200, true, $permanent ? '笔记已彻底删除' : '已移入回收站', ['id' => $noteId, 'permanent' => $permanent]);
    }

    case 'search': {
        $q = trim((string)($_GET['q'] ?? ($body['q'] ?? '')));
        if ($q === '') jsonResponse(200, true, 'ok', ['notes' => [], 'bookmarks' => []]);
        $like = '%' . str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $q) . '%';

        $stmt = $pdo->prepare(
            'SELECT DISTINCT n.id, n.folder_id, n.title, n.summary, n.format, n.word_count, n.content_size,
                    n.is_starred, n.is_deleted, n.deleted_at, n.created_at, n.updated_at, n.updated_at_ms,
                    c.plain_text
             FROM notes n
             LEFT JOIN note_contents c ON c.note_id = n.id
             LEFT JOIN note_tags nt ON nt.note_id = n.id
             LEFT JOIN tags t ON t.id = nt.tag_id
             WHERE n.user_id = ? AND n.is_deleted = 0
               AND (n.title LIKE ? OR c.plain_text LIKE ? OR t.name LIKE ?)
             ORDER BY n.updated_at DESC LIMIT 40'
        );
        $stmt->execute([$userId, $like, $like, $like]);
        $rows = $stmt->fetchAll();
        $ids = array_column($rows, 'id');
        $tagsMap = $ids ? loadTagsMap($pdo, $userId, $ids) : [];
        $hits = [];
        foreach ($rows as $r) {
            $hits[] = [
                'note' => formatNoteMetaRow($r, $tagsMap[(string)$r['id']] ?? []),
                'matchedContentSnippet' => buildSnippet((string)($r['plain_text'] ?? ''), $q),
            ];
        }

        $bStmt = $pdo->prepare(
            'SELECT b.* FROM bookmarks b
             LEFT JOIN bookmark_categories bc ON bc.id = b.category_id AND bc.user_id = b.user_id
             WHERE b.user_id = ? AND (b.title LIKE ? OR b.url LIKE ? OR b.description LIKE ? OR bc.name LIKE ?)
             ORDER BY b.is_pinned DESC, b.order_num ASC LIMIT 20'
        );
        $bStmt->execute([$userId, $like, $like, $like, $like]);
        $bms = array_map(fn($r) => [
            'id' => (string)$r['id'],
            'title' => (string)$r['title'],
            'url' => (string)$r['url'],
            'description' => (string)($r['description'] ?? ''),
            'categoryId' => (string)($r['category_id'] ?? ''),
            'tags' => [],
            'isPinned' => (bool)$r['is_pinned'],
            'order' => (int)$r['order_num'],
            'iconUrl' => $r['icon_url'] ?: null,
            'createdAt' => (string)$r['created_at'],
            'updatedAt' => (string)$r['updated_at'],
            'updatedAtMs' => (int)$r['updated_at_ms'],
        ], $bStmt->fetchAll());

        jsonResponse(200, true, '检索完成', ['notes' => $hits, 'bookmarks' => $bms]);
    }

    case 'duplicate_note': {
        $noteId = trim((string)($_GET['id'] ?? ($body['id'] ?? '')));
        if ($noteId === '') jsonResponse(400, false, '缺少源笔记 ID');
        $stmt = $pdo->prepare(
            'SELECT n.*, c.content, c.plain_text, c.preview_svg, c.content_hash
             FROM notes n LEFT JOIN note_contents c ON c.note_id = n.id
             WHERE n.user_id = ? AND n.id = ?'
        );
        $stmt->execute([$userId, $noteId]);
        $src = $stmt->fetch();
        if (!$src) jsonResponse(404, false, '源笔记不存在');

        $newId = 'note-' . $nowMs . '-' . bin2hex(random_bytes(3));
        $newTitle = ((string)$src['title']) . ' (副本)';
        $tagsMap = loadTagsMap($pdo, $userId, [$noteId]);
        $srcTags = $tagsMap[$noteId] ?? [];

        $pdo->beginTransaction();
        try {
            $pdo->prepare(
                'INSERT INTO notes (id, user_id, folder_id, title, summary, format, word_count, content_size, is_starred, is_deleted, deleted_at, created_at, updated_at, updated_at_ms)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?)'
            )->execute([
                $newId, $userId, $src['folder_id'], $newTitle, $src['summary'], $src['format'],
                (int)$src['word_count'], (int)$src['content_size'], (int)$src['is_starred'], $nowStr, $nowStr, $nowMs
            ]);
            $pdo->prepare(
                'INSERT INTO note_contents (note_id, content, plain_text, preview_svg, content_hash, version, updated_at)
                 VALUES (?, ?, ?, ?, ?, 1, ?)'
            )->execute([$newId, (string)($src['content'] ?? ''), (string)($src['plain_text'] ?? ''), $src['preview_svg'] ?? null, (string)($src['content_hash'] ?? ''), $nowStr]);
            replaceNoteTags($pdo, $userId, $newId, $srcTags, $nowStr);
            $pdo->commit();
        } catch (Throwable $e) {
            $pdo->rollBack();
            jsonResponse(500, false, '复制笔记失败');
        }

        $copy = formatNoteMetaRow(array_merge($src, [
            'id' => $newId, 'title' => $newTitle, 'is_deleted' => 0, 'deleted_at' => null,
            'created_at' => $nowStr, 'updated_at' => $nowStr, 'updated_at_ms' => $nowMs
        ]), $srcTags);
        $copy['content'] = (string)($src['content'] ?? '');
        $copy['contentLoaded'] = true;
        jsonResponse(200, true, '已创建笔记副本', ['note' => $copy]);
    }

    case 'batch_notes': {
        $op = trim((string)($body['operation'] ?? ($body['op'] ?? '')));
        $noteIds = array_values(array_unique(array_filter(array_map('strval', is_array($body['noteIds'] ?? null) ? $body['noteIds'] : []))));
        if (!$noteIds) jsonResponse(200, true, 'ok', ['affectedIds' => []]);
        $ph = implode(',', array_fill(0, count($noteIds), '?'));

        if ($op === 'permanent_delete') {
            $pdo->prepare("DELETE FROM notes WHERE user_id = ? AND id IN ($ph)")->execute(array_merge([$userId], $noteIds));
        } elseif ($op === 'move') {
            $folderId = (string)($body['folderId'] ?? '');
            $pdo->prepare("UPDATE notes SET folder_id = ?, updated_at = ?, updated_at_ms = ? WHERE user_id = ? AND id IN ($ph)")
                ->execute(array_merge([$folderId, $nowStr, $nowMs, $userId], $noteIds));
        } elseif ($op === 'star') {
            $val = !empty($body['isStarred']) ? 1 : 0;
            $pdo->prepare("UPDATE notes SET is_starred = ?, updated_at = ?, updated_at_ms = ? WHERE user_id = ? AND id IN ($ph)")
                ->execute(array_merge([$val, $nowStr, $nowMs, $userId], $noteIds));
        } elseif ($op === 'trash') {
            $pdo->prepare("UPDATE notes SET is_deleted = 1, deleted_at = ?, updated_at = ?, updated_at_ms = ? WHERE user_id = ? AND id IN ($ph)")
                ->execute(array_merge([$nowStr, $nowStr, $nowMs, $userId], $noteIds));
        } elseif ($op === 'restore') {
            $pdo->prepare("UPDATE notes SET is_deleted = 0, deleted_at = NULL, updated_at = ?, updated_at_ms = ? WHERE user_id = ? AND id IN ($ph)")
                ->execute(array_merge([$nowStr, $nowMs, $userId], $noteIds));
        } else {
            jsonResponse(400, false, '不支持的批量操作');
        }
        jsonResponse(200, true, '批量操作已完成', ['affectedIds' => $noteIds, 'updatedAt' => $nowStr, 'updatedAtMs' => $nowMs]);
    }

    case 'empty_trash': {
        $pdo->prepare('DELETE FROM notes WHERE user_id = ? AND is_deleted = 1')->execute([$userId]);
        jsonResponse(200, true, '回收站已清空');
    }

    case 'export': {
        $fStmt = $pdo->prepare('SELECT * FROM folders WHERE user_id = ? ORDER BY order_num ASC');
        $fStmt->execute([$userId]);
        $folders = $fStmt->fetchAll();

        $nStmt = $pdo->prepare(
            'SELECT n.*, c.content, c.preview_svg, c.version AS content_version
             FROM notes n LEFT JOIN note_contents c ON c.note_id = n.id
             WHERE n.user_id = ? ORDER BY n.created_at DESC'
        );
        $nStmt->execute([$userId]);
        $tagsMap = loadTagsMap($pdo, $userId);
        $fullNotes = [];
        foreach ($nStmt->fetchAll() as $r) {
            $item = formatNoteMetaRow($r, $tagsMap[(string)$r['id']] ?? []);
            $item['content'] = (string)($r['content'] ?? '');
            $item['previewSvg'] = $r['preview_svg'] ?: null;
            $item['contentVersion'] = (int)($r['content_version'] ?? 1);
            $item['contentLoaded'] = true;
            $fullNotes[] = $item;
        }

        $bcStmt = $pdo->prepare('SELECT * FROM bookmark_categories WHERE user_id = ? ORDER BY order_num ASC');
        $bcStmt->execute([$userId]);
        $bmStmt = $pdo->prepare('SELECT * FROM bookmarks WHERE user_id = ? ORDER BY order_num ASC');
        $bmStmt->execute([$userId]);

        jsonResponse(200, true, '导出成功', [
            'version' => '4.0-server-only',
            'exportedAt' => gmdate('c'),
            'folders' => $folders,
            'notes' => $fullNotes,
            'bookmarkCategories' => $bcStmt->fetchAll(),
            'bookmarks' => $bmStmt->fetchAll(),
        ]);
    }

    case 'upsert_folder': {
        $items = is_array($body['folders'] ?? null) ? $body['folders'] : (isset($body['folder']) ? [$body['folder']] : [$body]);
        $stmt = $pdo->prepare(
            'INSERT INTO folders (id, user_id, parent_id, name, order_num, is_collapsed, color, is_frequent, frequent_order, created_at, updated_at, updated_at_ms)
             VALUES (?, ?, ?, ?, ?, ?, NULL, 0, 0, ?, ?, ?)
             ON DUPLICATE KEY UPDATE parent_id = VALUES(parent_id), name = VALUES(name), order_num = VALUES(order_num), is_collapsed = VALUES(is_collapsed), updated_at = VALUES(updated_at), updated_at_ms = VALUES(updated_at_ms)'
        );
        foreach ($items as $item) {
            if (!is_array($item)) continue;
            $id = !empty($item['id']) ? trim((string)$item['id']) : ('folder-' . $nowMs . '-' . bin2hex(random_bytes(3)));
            $parentId = !empty($item['parentId']) ? (string)$item['parentId'] : null;
            $name = trim((string)($item['name'] ?? '')) ?: '新建文件夹';
            $order = (int)($item['order'] ?? 0);
            $collapsed = array_key_exists('isOpen', $item) ? ($item['isOpen'] ? 0 : 1) : 0;
            $stmt->execute([$id, $userId, $parentId, $name, $order, $collapsed, $nowStr, $nowStr, $nowMs]);
        }
        jsonResponse(200, true, '文件夹已保存');
    }

    case 'delete_folder': {
        $folderId = trim((string)($_GET['id'] ?? ($body['id'] ?? '')));
        if ($folderId === '') jsonResponse(400, false, '缺少文件夹 ID');
        $fStmt = $pdo->prepare('SELECT id, parent_id FROM folders WHERE user_id = ?');
        $fStmt->execute([$userId]);
        $all = $fStmt->fetchAll();
        $toDelete = [$folderId => true];
        $added = true;
        while ($added) {
            $added = false;
            foreach ($all as $f) {
                if (!empty($f['parent_id']) && isset($toDelete[$f['parent_id']]) && !isset($toDelete[$f['id']])) {
                    $toDelete[$f['id']] = true;
                    $added = true;
                }
            }
        }
        $ids = array_keys($toDelete);
        $ph = implode(',', array_fill(0, count($ids), '?'));
        $pdo->beginTransaction();
        try {
            $pdo->prepare("UPDATE notes SET is_deleted = 1, deleted_at = ?, updated_at = ?, updated_at_ms = ? WHERE user_id = ? AND folder_id IN ($ph) AND is_deleted = 0")
                ->execute(array_merge([$nowStr, $nowStr, $nowMs, $userId], $ids));
            $pdo->prepare("DELETE FROM folders WHERE user_id = ? AND id IN ($ph)")->execute(array_merge([$userId], $ids));
            $pdo->commit();
        } catch (Throwable $e) {
            $pdo->rollBack();
            jsonResponse(500, false, '删除文件夹失败');
        }
        jsonResponse(200, true, '文件夹已删除', ['deletedFolderIds' => $ids]);
    }

    case 'save_frequent_folders': {
        $ids = array_values(array_unique(array_filter(array_map('strval', is_array($body['frequentFolderIds'] ?? null) ? $body['frequentFolderIds'] : []))));
        $pdo->beginTransaction();
        try {
            $pdo->prepare('UPDATE folders SET is_frequent = 0, frequent_order = 0 WHERE user_id = ?')->execute([$userId]);
            $uStmt = $pdo->prepare('UPDATE folders SET is_frequent = 1, frequent_order = ? WHERE user_id = ? AND id = ?');
            foreach ($ids as $idx => $fid) {
                $uStmt->execute([$idx + 1, $userId, $fid]);
            }
            $pdo->commit();
        } catch (Throwable $e) {
            $pdo->rollBack();
            jsonResponse(500, false, '更新常用目录失败');
        }
        jsonResponse(200, true, '常用目录已更新', ['frequentFolderIds' => $ids]);
    }

    case 'upsert_bookmark': {
        $items = is_array($body['bookmarks'] ?? null) ? $body['bookmarks'] : (isset($body['bookmark']) ? [$body['bookmark']] : [$body]);
        $stmt = $pdo->prepare(
            'INSERT INTO bookmarks (id, user_id, category_id, title, url, description, is_pinned, order_num, icon_url, created_at, updated_at, updated_at_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE category_id = VALUES(category_id), title = VALUES(title), url = VALUES(url), description = VALUES(description), is_pinned = VALUES(is_pinned), order_num = VALUES(order_num), icon_url = VALUES(icon_url), updated_at = VALUES(updated_at), updated_at_ms = VALUES(updated_at_ms)'
        );
        foreach ($items as $item) {
            if (!is_array($item)) continue;
            $safeUrl = validateSafeHttpUrl((string)($item['url'] ?? ''));
            if (!$safeUrl) jsonResponse(400, false, '仅支持有效的 http/https 网址');
            $safeIcon = !empty($item['iconUrl']) ? validateSafeHttpUrl((string)$item['iconUrl']) : null;
            $id = !empty($item['id']) ? trim((string)$item['id']) : ('bm-' . $nowMs . '-' . bin2hex(random_bytes(3)));
            $stmt->execute([
                $id, $userId, (string)($item['categoryId'] ?? ''), trim((string)($item['title'] ?? '')) ?: $safeUrl,
                $safeUrl, (string)($item['description'] ?? ''), !empty($item['isPinned']) ? 1 : 0, (int)($item['order'] ?? 0),
                $safeIcon, $nowStr, $nowStr, $nowMs
            ]);
        }
        jsonResponse(200, true, '书签已保存');
    }

    case 'delete_bookmark': {
        $id = trim((string)($_GET['id'] ?? ($body['id'] ?? '')));
        if ($id === '') jsonResponse(400, false, '缺少书签 ID');
        $pdo->prepare('DELETE FROM bookmarks WHERE user_id = ? AND id = ?')->execute([$userId, $id]);
        jsonResponse(200, true, '书签已彻底删除', ['deletedIds' => [$id]]);
    }

    case 'batch_bookmarks': {
        $op = trim((string)($body['operation'] ?? ($body['op'] ?? '')));
        $ids = array_values(array_unique(array_filter(array_map('strval', is_array($body['bookmarkIds'] ?? null) ? $body['bookmarkIds'] : []))));
        if (!$ids) jsonResponse(200, true, 'ok', ['affectedIds' => []]);
        $ph = implode(',', array_fill(0, count($ids), '?'));
        if ($op === 'delete') {
            $pdo->prepare("DELETE FROM bookmarks WHERE user_id = ? AND id IN ($ph)")->execute(array_merge([$userId], $ids));
        } elseif ($op === 'move') {
            $pdo->prepare("UPDATE bookmarks SET category_id = ?, updated_at = ?, updated_at_ms = ? WHERE user_id = ? AND id IN ($ph)")
                ->execute(array_merge([(string)($body['categoryId'] ?? ''), $nowStr, $nowMs, $userId], $ids));
        } elseif ($op === 'pin') {
            $pdo->prepare("UPDATE bookmarks SET is_pinned = ?, updated_at = ?, updated_at_ms = ? WHERE user_id = ? AND id IN ($ph)")
                ->execute(array_merge([!empty($body['isPinned']) ? 1 : 0, $nowStr, $nowMs, $userId], $ids));
        }
        jsonResponse(200, true, '书签批量操作已完成', ['affectedIds' => $ids]);
    }

    case 'reorder_bookmarks': {
        $orders = is_array($body['orders'] ?? null) ? $body['orders'] : [];
        $pdo->beginTransaction();
        try {
            $u1 = $pdo->prepare('UPDATE bookmarks SET order_num = ?, updated_at = ?, updated_at_ms = ? WHERE user_id = ? AND id = ?');
            $u2 = $pdo->prepare('UPDATE bookmarks SET order_num = ?, is_pinned = ?, updated_at = ?, updated_at_ms = ? WHERE user_id = ? AND id = ?');
            foreach ($orders as $o) {
                if (empty($o['id'])) continue;
                if (array_key_exists('isPinned', $o)) {
                    $u2->execute([(int)$o['order'], !empty($o['isPinned']) ? 1 : 0, $nowStr, $nowMs, $userId, (string)$o['id']]);
                } else {
                    $u1->execute([(int)$o['order'], $nowStr, $nowMs, $userId, (string)$o['id']]);
                }
            }
            $pdo->commit();
        } catch (Throwable $e) {
            $pdo->rollBack();
            jsonResponse(500, false, '更新排序失败');
        }
        jsonResponse(200, true, '书签顺序已更新');
    }

    case 'upsert_bookmark_category': {
        $items = is_array($body['categories'] ?? null) ? $body['categories'] : (isset($body['category']) ? [$body['category']] : [$body]);
        $stmt = $pdo->prepare(
            'INSERT INTO bookmark_categories (id, user_id, parent_id, name, order_num, is_collapsed, color, created_at, updated_at, updated_at_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE parent_id = VALUES(parent_id), name = VALUES(name), order_num = VALUES(order_num), is_collapsed = VALUES(is_collapsed), color = VALUES(color), updated_at = VALUES(updated_at), updated_at_ms = VALUES(updated_at_ms)'
        );
        foreach ($items as $item) {
            if (!is_array($item)) continue;
            $id = !empty($item['id']) ? trim((string)$item['id']) : ('bm-cat-' . $nowMs . '-' . bin2hex(random_bytes(3)));
            $stmt->execute([
                $id, $userId, !empty($item['parentId']) ? (string)$item['parentId'] : null,
                trim((string)($item['name'] ?? '')) ?: '新建目录', (int)($item['order'] ?? 0),
                array_key_exists('isOpen', $item) ? ($item['isOpen'] ? 0 : 1) : 0,
                $item['color'] ?? '#2563eb', $nowStr, $nowStr, $nowMs
            ]);
        }
        jsonResponse(200, true, '书签目录已保存');
    }

    case 'delete_bookmark_category': {
        $catId = trim((string)($_GET['id'] ?? ($body['id'] ?? '')));
        if ($catId === '') jsonResponse(400, false, '缺少书签目录 ID');
        $cStmt = $pdo->prepare('SELECT id, parent_id FROM bookmark_categories WHERE user_id = ?');
        $cStmt->execute([$userId]);
        $all = $cStmt->fetchAll();
        $targetParent = null;
        foreach ($all as $c) {
            if ((string)$c['id'] === $catId) { $targetParent = $c['parent_id']; break; }
        }
        $toDelete = [$catId => true];
        $added = true;
        while ($added) {
            $added = false;
            foreach ($all as $c) {
                if (!empty($c['parent_id']) && isset($toDelete[$c['parent_id']]) && !isset($toDelete[$c['id']])) {
                    $toDelete[$c['id']] = true;
                    $added = true;
                }
            }
        }
        $ids = array_keys($toDelete);
        $fallback = ($targetParent && !isset($toDelete[$targetParent])) ? (string)$targetParent : '';
        $ph = implode(',', array_fill(0, count($ids), '?'));
        $pdo->beginTransaction();
        try {
            $pdo->prepare("UPDATE bookmarks SET category_id = ?, updated_at = ?, updated_at_ms = ? WHERE user_id = ? AND category_id IN ($ph)")
                ->execute(array_merge([$fallback, $nowStr, $nowMs, $userId], $ids));
            $pdo->prepare("DELETE FROM bookmark_categories WHERE user_id = ? AND id IN ($ph)")
                ->execute(array_merge([$userId], $ids));
            $pdo->commit();
        } catch (Throwable $e) {
            $pdo->rollBack();
            jsonResponse(500, false, '删除书签目录失败');
        }
        jsonResponse(200, true, '书签目录已删除', ['deletedCategoryIds' => $ids, 'fallbackCategoryId' => $fallback]);
    }

    case 'save_setting': {
        $key = mb_substr(trim((string)($body['key'] ?? '')), 0, 64, 'UTF-8');
        if ($key === '') jsonResponse(400, false, '缺少设置键名');
        $val = (string)($body['value'] ?? '');
        $pdo->prepare(
            'INSERT INTO user_settings (user_id, setting_key, setting_value, updated_at)
             VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_at = VALUES(updated_at)'
        )->execute([$userId, $key, $val, $nowStr]);
        jsonResponse(200, true, '设置已保存', ['key' => $key, 'value' => $val]);
    }

    default:
        jsonResponse(400, false, '不支持的操作指令: ' . $action);
}
