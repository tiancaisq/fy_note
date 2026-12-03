# 系统架构与数据流设计 (Architecture Guide)

本文档阐述「枫叶云笔记 v4.0」的纯服务端前后端架构、模块目录职责、URL 路由模式、多标签页跨页通信机制以及元数据/正文分离的数据流设计。

---

## 1. 总体架构拓扑

v4.0 彻底移除了浏览器本地存储（`IndexedDB` / `localStorage`），以服务端关系型数据库作为唯一可信数据源（Single Source of Truth）。

```text
+-----------------------------------------------------------------------+
|                        浏览器端 (Vue 3 SPA)                            |
|                                                                       |
|  ┌─────────────────────────────────┐  ┌─────────────────────────────┐ |
|  │ 主工作区标签页 (WorkspaceApp)    │  │ 独立笔记标签页               │ |
|  │ - Header (服务端全文搜索/刷新)    │  │ (StandaloneNotePage)        │ |
|  │ - Sidebar (常用目录/滚动目录树/   │  │ ?noteId=xxx                 │ |
|  │            底部固定导航)          │  │ ?newNote=markdown|mindmap|  │ |
|  │ - NoteList / Timeline / Bookmarks│  │          drawio&folderId=   │ |
|  │ - 仅持有轻量笔记元数据，不含正文   │  │ - 按需加载单篇完整正文       │ |
|  └────────────────┬────────────────┘  │ - 沉浸式编辑 (无顶/底冗余栏) │ |
|                   │                   └──────────────┬──────────────┘ |
|                   │   BroadcastChannel               │                |
|                   │   ('fengye-notes-events')        │                |
|                   │<──────────── 保存/创建事件通知 ────┘                |
|                   │                                                   |
|                   └───────────────┬──────────────────┘                |
|                                   ▼                                   |
|                      src/utils/serverApi.ts                           |
|                  (统一 REST Fetch 客户端, no-store)                     |
+--------------------------------───┼───────────────────────────────────+
                                    │ HTTP / JSON (/api/* 或 /api.php)
                                    ▼
+-----------------------------------------------------------------------+
|                       服务端层 (任选其一部署)                           |
|                                                                       |
|  方案 A（默认内置）: server.ts (Express) + server/database.ts (SQLite) |
|  方案 B（自托管）  : docs/server-sample-php/api.php (PHP PDO + MySQL)  |
|                                                                       |
|  ┌──────────────────────────────────────────────────────────────────┐ |
|  │                8 张规范化关系型数据表 (WAL / InnoDB)              │ |
|  │  folders | notes | note_contents | tags | note_tags              │ |
|  │  bookmark_categories | bookmarks | user_settings                 │ |
|  └──────────────────────────────────────────────────────────────────┘ |
+-----------------------------------------------------------------------+
```

---

## 2. 项目目录结构

```text
.
├── server.ts                          # Express 全栈入口：REST API、Favicon 抓取、Vite 中间件 / 静态托管
├── server/
│   └── database.ts                    # Node SQLite (node:sqlite) 8 表建表、事务读写、纯文本提取、全文搜索与摘要截取
├── data/
│   └── fengye_notes.db                # 运行时自动生成的 SQLite 数据库文件（已加入 .gitignore）
├── docs/
│   ├── init.sql                       # MySQL / MariaDB 8 表初始化 SQL 脚本与种子数据
│   ├── server-sample-php/             # 自托管 PHP + MySQL 服务端（含 api.php / Dockerfile / docker-compose.yml）
│   └── *.md                           # 系统文档（架构、数据库、API、功能、开发部署）
├── src/
│   ├── main.ts                        # Vue 3 应用挂载入口
│   ├── App.vue                        # 顶层路由分发器：按 URL 参数切换 WorkspaceApp 或 StandaloneNotePage
│   ├── types.ts                       # TypeScript 核心领域模型定义
│   ├── composables/
│   │   └── useNotes.ts                # 主工作区全局响应式状态与服务端 API 编排（含跨标签页同步监听）
│   ├── utils/
│   │   ├── serverApi.ts               # 服务端 REST API 客户端（cache: 'no-store'）
│   │   ├── folderSort.ts              # 文件夹树排序工具
│   │   ├── bookmarkHelpers.ts         # 书签 URL 校验、域名提取、Favicon 解析与排序辅助
│   │   ├── drawioTemplates.ts         # Draw.io 专业图表模板库
│   │   ├── kityminder.ts              # KityMinder 引擎加载与初始化封装
│   │   ├── kityminderBiLinkModule.ts  # 脑图节点双向链接自定义扩展模块
│   │   ├── markdownMindmap.ts         # Markdown 与脑图结构互转
│   │   ├── xmind.ts                   # .xmind 文件解包导入与导出
│   │   └── freemind.ts                # .mm (FreeMind) 格式转换
│   └── components/
│       ├── WorkspaceApp.vue           # 主工作区页面（Header + Sidebar + 列表/时间线/书签 + 弹窗）
│       ├── StandaloneNotePage.vue     # 独立浏览器标签页笔记容器（按需拉取/新建/自动防抖保存/广播通知）
│       ├── Header.vue                 # 顶部导航栏：Logo、服务端全文检索下拉（安全分段高亮）、刷新与备份菜单
│       ├── Sidebar.vue                # 左侧导航栏：新建/导入、常用目录、独立滚动目录树、底部固定分类导航
│       ├── FolderTreeItem.vue         # 递归文件夹树节点（支持拖拽排序与右键菜单）
│       ├── NoteList.vue               # 笔记列表视图（卡片/列表、筛选、排序、批量操作、拖拽移目录）
│       ├── TimelineView.vue           # 文件时间线视图
│       ├── BookmarksView.vue          # 网站书签管理视图（左侧树形分类 + 右侧拖拽排序列表）
│       ├── NoteEditor.vue             # Markdown 笔记编辑器（无顶部/底部冗余栏，纯编辑与预览）
│       ├── MindMapEditor.vue          # KityMinder 思维导图编辑器（右侧展开折叠图标、大纲、缩略图、双链）
│       ├── DrawioEditor.vue           # Draw.io 专业图表编辑器（全屏沉浸式画布）
│       └── *Modal.vue                 # 新建目录、导入、移动、重命名、书签、确认、编辑器快捷键指南等弹窗
```

---

## 3. URL 路由模式与跨标签页协同

应用不再使用应用内多标签页栏，而是直接利用浏览器原生多标签页管理每篇文档：

1. **主工作区模式（默认）**：
   - 访问根路径 `/` 渲染 `WorkspaceApp.vue`。
   - 启动时请求 `GET /api/workspace`，一次性拉取目录树、常用目录、笔记轻量元数据列表（无 `content`）、标签列表、书签分类、书签和服务端偏好设置。
2. **打开已有笔记模式**：
   - URL 为 `/?noteId=<id>`（兼容 `?note=<id>` 和 `#note-<id>`），`App.vue` 仅渲染 `StandaloneNotePage.vue`。
   - 组件挂载后调用 `GET /api/notes/:id` 单独拉取该笔记正文，并根据 `format` 挂载 `NoteEditor`、`MindMapEditor` 或 `DrawioEditor`。
3. **新建笔记模式**：
   - URL 为 `/?newNote=markdown|mindmap|drawio&folderId=<folderId>`。
   - `StandaloneNotePage.vue` 在新标签页内调用 `POST /api/notes` 创建记录，随后通过 `history.replaceState` 将地址栏无缝替换为 `/?noteId=<newId>`，避免刷新页面时重复创建。
4. **多标签页实时协同**：
   - 独立笔记页在创建、保存（800ms 防抖保存 + `pagehide`/`beforeunload` `keepalive` 兜底保存）后，会向 `BroadcastChannel('fengye-notes-events')` 广播事件（`note-created` / `note-updated` / `note-deleted`）；
   - 主工作区监听该通道以及页面 `visibilitychange` 事件，自动向服务端静默刷新元数据列表，确保标题、摘要、字数、更新时间即时一致。

---

## 4. 核心数据流与性能设计

### 4.1 元数据与正文分离流转
- **列表浏览**：仅查询 `notes` 表（及 `note_tags`），彻底规避单次接口传输数 MB 正文/脑图 JSON/Draw.io XML 的带宽和内存瓶颈。
- **元数据操作**：重命名、移动目录、标星、移入回收站、批量操作均只更新 `notes` 表，无需读取或回传 `note_contents`。
- **正文保存**：保存正文时服务端在单个事务内同时完成：
  1. 写入 `note_contents.content`、递增 `version`、计算 SHA-256 `content_hash`；
  2. 按格式提取纯文本（Markdown 去除语法符号、脑图递归提取节点文本与备注、Draw.io 解析 `value="..."` 属性）写入 `note_contents.plain_text`；
  3. 自动生成 180 字以内摘要 `notes.summary`、统计字数 `notes.word_count` 及字节大小 `notes.content_size`。

### 4.2 服务端全文检索与高亮链路
1. 用户在 `Header.vue` 搜索框输入关键词，前端防抖 220ms 后请求 `GET /api/search?q=<keyword>`（旧请求通过 `AbortController` 自动取消）；
2. 服务端执行 SQL `LIKE` 联合匹配 `notes.title`、`note_contents.plain_text`、`tags.name` 以及 `bookmarks`；
3. 对命中正文的笔记，服务端调用 `buildSnippet(plainText, q, beforeRadius=18, afterRadius=72)` 截取前文紧凑、关键字靠前的上下文片段；
4. 前端 `Header.vue` 通过 `getHighlightParts` 对文本做纯文本安全分段（不使用 `v-html`，无 XSS 风险及 HTML 实体破坏问题），以最多两行包裹展示高亮 `<mark>`。

### 4.3 快捷键边界设计
- 应用级全局快捷键已全部移除，避免与浏览器原生快捷键或输入法冲突；
- 仅保留各笔记编辑器组件内部聚焦时生效的编辑快捷键（可在顶部「快捷键」弹窗中查阅）。
