# 纯服务端 RESTful API 接口规范 (API Specification v4.0)

本文档定义「枫叶云笔记 v4.0」前后端通信的纯服务端 REST API 协议。所有接口同时支持 **REST 路径风格**（内置 Express 服务端 `/api/*`）与 **统一 Query Action 调度风格**（`/api.php?action=xxx` 或 `/api?action=xxx`，兼容 PHP 后端部署）。

---

## 1. 协议约定

- **编码格式**：请求与响应均采用 `application/json; charset=utf-8`，前端请求固定携带 `cache: 'no-store'`。
- **用户隔离（可选）**：支持通过请求头 `X-User-Id`、Query `userId` 或 Body `userId` 指定用户标识（默认 `default_user`）。
- **鉴权保护（可选）**：当服务端设置了环境变量 `CLOUD_API_TOKEN`（或 PHP `config.php` 中开启 `enable_token`）时，请求需携带：
  - `Authorization: Bearer <token>` 或 `X-Api-Key: <token>`
- **统一响应体格式**：

```json
{
  "code": 200,
  "success": true,
  "message": "操作成功说明",
  "data": {},
  "serverTime": 1774606620000
}
```

错误响应会返回对应 HTTP 状态码（如 `400`、`401`、`404`、`500`）且 `success: false`。

---

## 2. 接口总览

| 模块 | REST 端点 | PHP Action 映射 | 说明 |
| :--- | :--- | :--- | :--- |
| 健康检查 | `GET /api/health` (`GET /api/ping`) | `GET ?action=health` | 服务状态与数据量统计 |
| 工作区初始化 | `GET /api/workspace` | `GET ?action=workspace` | 拉取目录、笔记轻量元数据（**不含正文**）、标签、书签与偏好设置 |
| 笔记列表 | `GET /api/notes` | `GET ?action=list_notes` | 按目录/标星/回收站/格式/标签筛选笔记元数据 |
| 笔记详情 | `GET /api/notes/:id` | `GET ?action=get_note&id=xxx` | **按需加载**单篇完整正文（`JOIN note_contents`） |
| 创建笔记 | `POST /api/notes` | `POST ?action=create_note` | 事务写入 `notes` + `note_contents` + `tags`/`note_tags` |
| 更新笔记 | `PUT / PATCH /api/notes/:id` | `PUT ?action=update_note&id=xxx` | 更新元数据与/或正文（支持仅改元数据不传 `content`） |
| 复制笔记 | `POST /api/notes/:id/duplicate` | `POST ?action=duplicate_note&id=xxx` | 服务端直接复制元数据、正文与标签 |
| 删除笔记 | `DELETE /api/notes/:id` | `DELETE ?action=delete_note&id=xxx` | 默认移入回收站；带 `?permanent=1` 彻底删除并级联清理 |
| 批量操作笔记 | `POST /api/notes/batch` | `POST ?action=batch_notes` | 批量移动、标星、移入回收站、还原、彻底删除 |
| 清空回收站 | `POST /api/trash/empty` | `POST ?action=empty_trash` | 彻底清空当前用户回收站内全部笔记 |
| 全文检索 | `GET /api/search?q=xxx` | `GET ?action=search&q=xxx` | 服务端 SQL 检索笔记标题/正文/标签与书签，返回上下文片段 |
| 全量备份导出 | `GET /api/export` | `GET ?action=export` | 服务端组装完整 JSON 备份（含所有笔记正文） |
| 保存文件夹 | `POST / PUT /api/folders` | `POST ?action=upsert_folder` | 新增或批量更新文件夹名称、层级、排序、折叠状态 |
| 删除文件夹 | `DELETE /api/folders/:id` | `DELETE ?action=delete_folder&id=xxx` | 递归删除文件夹及子目录，其下笔记安全移入回收站 |
| 常用目录 | `PUT / POST /api/frequent-folders` | `POST ?action=save_frequent_folders` | 保存置顶常用目录 ID 列表及顺序 |
| 保存书签 | `POST / PUT /api/bookmarks` | `POST ?action=upsert_bookmark` | 新增或批量更新书签（强制校验 `http/https` 协议） |
| 删除书签 | `DELETE /api/bookmarks/:id` | `DELETE ?action=delete_bookmark&id=xxx` | 彻底删除指定书签 |
| 批量操作书签 | `POST /api/bookmarks/batch` | `POST ?action=batch_bookmarks` | 批量移动分类、置顶/取消置顶、删除 |
| 书签排序 | `POST /api/bookmarks/reorder` | `POST ?action=reorder_bookmarks` | 批量保存书签自定义排序序号 |
| 保存书签目录 | `POST / PUT /api/bookmark-categories` | `POST ?action=upsert_bookmark_category` | 新增或批量更新书签分类树 |
| 删除书签目录 | `DELETE /api/bookmark-categories/:id` | `DELETE ?action=delete_bookmark_category&id=xxx` | 删除分类及其子分类，其下书签安全迁移至父级或根目录 |
| 保存偏好设置 | `PUT / POST /api/settings` | `POST ?action=save_setting` | 写入 `user_settings`（如侧边栏折叠、书签排序方式） |
| 抓取站点图标 | `GET /api/bookmark-favicon?url=xxx` | `GET ?action=fetch_favicon&url=xxx` | SSRF 防护解析目标网页 `<title>` 与最佳 Favicon URL |

---

## 3. 核心接口详细说明

### 3.1 工作区初始化：`GET /api/workspace`
一次请求拉取主工作区渲染所需的全部轻量数据，**`notes` 数组中绝不包含 `content` 字段**。

**响应示例**：
```json
{
  "code": 200,
  "success": true,
  "message": "工作区数据加载成功",
  "data": {
    "folders": [
      {
        "id": "folder-mysql",
        "name": "MySQL 深度调优",
        "parentId": "folder-concurrency",
        "order": 1,
        "isOpen": true,
        "color": "#10b981",
        "isFrequent": true,
        "frequentOrder": 1
      }
    ],
    "frequentFolderIds": ["folder-mysql", "folder-redis"],
    "notes": [
      {
        "id": "note-1",
        "title": "MySQL 亿级数据分库分表与读写分离实战方案",
        "summary": "当单表数据量突破 2000 万行...",
        "folderId": "folder-mysql",
        "format": "markdown",
        "type": "markdown",
        "wordCount": 142,
        "contentSize": 396,
        "isStarred": true,
        "isDeleted": false,
        "tags": ["MySQL", "高并发", "架构"],
        "createdAt": "2026-03-25 14:30:00",
        "updatedAt": "2026-03-25 14:30:00",
        "updatedAtMs": 1774420200000,
        "contentLoaded": false
      }
    ],
    "tags": ["MySQL", "Redis", "架构", "高并发"],
    "bookmarkCategories": [],
    "bookmarks": [],
    "settings": {
      "sidebar_collapsed": "0",
      "bookmark_sort_mode": "custom"
    },
    "serverTime": 1774606620000
  }
}
```

---

### 3.2 按需获取单篇笔记详情：`GET /api/notes/:id`
仅在用户打开独立笔记标签页时调用，联查 `notes`、`note_contents`、`note_tags` 返回完整正文。

**响应示例**：
```json
{
  "code": 200,
  "success": true,
  "data": {
    "note": {
      "id": "note-1",
      "title": "MySQL 亿级数据分库分表与读写分离实战方案",
      "summary": "当单表数据量突破 2000 万行...",
      "content": "# MySQL 亿级数据分库分表与读写分离实战方案\n...",
      "folderId": "folder-mysql",
      "format": "markdown",
      "type": "markdown",
      "wordCount": 142,
      "contentSize": 396,
      "contentVersion": 3,
      "contentHash": "a1b2c3...",
      "isStarred": true,
      "isDeleted": false,
      "tags": ["MySQL", "高并发", "架构"],
      "contentLoaded": true
    }
  }
}
```

---

### 3.3 创建与更新笔记：`POST /api/notes` / `PUT /api/notes/:id`

- **创建 (`POST /api/notes`) 请求体**：
  ```json
  {
    "title": "无标题笔记",
    "content": "# 新笔记内容",
    "folderId": "folder-mysql",
    "format": "markdown",
    "tags": ["技术"],
    "isStarred": false
  }
  ```
- **局部更新 (`PUT /api/notes/:id`) 请求体**：所有字段均为可选。
  - 若请求体**不含 `content`**：服务端仅更新 `notes` 元数据或 `note_tags`，不读写 `note_contents` 表；
  - 若请求体**包含 `content`**：服务端在事务内更新 `note_contents`（同时重算 `plain_text`、`content_hash`、递增 `version`），并同步刷新 `notes.summary`、`word_count`、`content_size`。

---

### 3.4 批量操作笔记：`POST /api/notes/batch`

```json
{
  "operation": "move",
  "noteIds": ["note-1", "note-2"],
  "folderId": "folder-k8s"
}
```

支持的 `operation` 值：`move`（需 `folderId`）、`star`（需 `isStarred`）、`trash`、`restore`、`permanent_delete`。

---

### 3.5 服务端全文检索：`GET /api/search?q=<keyword>`

由服务端对 `notes.title`、`note_contents.plain_text`、`tags.name` 以及 `bookmarks`（标题/URL/备注/分类名）执行 SQL 联合检索。

- 正文命中时，服务端自动调用 `buildSnippet(plainText, q, beforeRadius=18, afterRadius=72)` 截取前文紧凑、关键字靠前的匹配摘要 `matchedContentSnippet`，前端结合安全分段组件进行高亮展示。

**响应示例**：
```json
{
  "code": 200,
  "success": true,
  "data": {
    "notes": [
      {
        "note": {
          "id": "note-mindmap-roadmap",
          "title": "2025 产品技术路线与功能演进脑图",
          "folderId": "folder-projects",
          "format": "mindmap",
          "contentLoaded": false
        },
        "matchedContentSnippet": "…图 云端与离线 IndexedDB 本地持久化 REST/WebSocket 云同步…"
      }
    ],
    "bookmarks": []
  }
}
```

---

### 3.6 站点图标抓取：`GET /api/bookmark-favicon?url=<encodedUrl>`

服务端校验 `http/https` 协议并经 DNS 解析拦截内网/回环 IP（防止 SSRF 攻击），流式读取目标页面 `<head>` 前 128KB 提取 `<title>` 与高分辨率 Favicon URL，解析失败时降级返回 `<origin>/favicon.ico`。
