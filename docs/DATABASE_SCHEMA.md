# 服务端数据库结构设计文档 (Database Schema v4.0)

本设计采用 **8 张规范化关系型数据表**，同时提供 **Node.js SQLite**（`server/database.ts`，自动初始化）与 **MySQL / MariaDB**（`docs/init.sql`）两套完全一致的表结构定义。

---

## 1. 设计原则

1. **元数据与大体积正文严格分离**：`notes` 表严禁存放 `content` 字段，保证目录切换、列表渲染、时间线、标星与回收站查询仅扫描轻量记录；正文单独存放在 `note_contents` 表中，与 `notes` 呈 `1:1` 主外键级联关系。
2. **可检索纯文本冗余列**：`note_contents.plain_text` 由服务端在写入正文时自动提取（兼容 Markdown、KityMinder JSON、Draw.io XML），避免在 SQL 中对原始 JSON/XML 标签做低效或误匹配的模糊搜索。
3. **规范化标签管理**：通过 `tags` 与 `note_tags` 实现标准多对多关联，支持按标签高效过滤、统计与去重，替代旧版 JSON 字符串字段。
4. **多用户数据隔离预留**：所有顶层业务表均包含 `user_id`（默认 `'default_user'`）及对应联合索引，支持通过请求头 `X-User-Id` 直接扩展为多租户服务。
5. **级联一致性**：`note_contents` 与 `note_tags` 均设置 `ON DELETE CASCADE` 外键，彻底删除笔记时自动清理正文与标签关联，无孤儿数据。

---

## 2. 实体关系图 (ER 概览)

```text
folders (1) ────────< (N) notes (1) ──────── (1) note_contents
  ▲                         │
  └─ parent_id (自关联)     └────< note_tags >──── tags

bookmark_categories (1) ────< (N) bookmarks
  ▲
  └─ parent_id (自关联)

user_settings (按 user_id + setting_key 联合主键独立存储)
```

---

## 3. 数据表详细设计

### 3.1 `folders` —— 文件夹目录树表

支持无限层级嵌套、同级排序、折叠状态记忆及「常用目录」置顶排序。

| 字段名 | MySQL 类型 | SQLite 类型 | 约束 / 默认值 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `VARCHAR(64)` | `TEXT` | `PRIMARY KEY` | 文件夹唯一 ID |
| `user_id` | `VARCHAR(64)` | `TEXT` | `NOT NULL DEFAULT 'default_user'` | 所属用户标识 |
| `parent_id` | `VARCHAR(64)` | `TEXT` | `DEFAULT NULL` | 父级文件夹 ID，根目录为 `NULL` |
| `name` | `VARCHAR(128)` | `TEXT` | `NOT NULL DEFAULT ''` | 文件夹名称 |
| `order_num` | `INT` | `INTEGER` | `NOT NULL DEFAULT 0` | 同级目录排序权重（升序） |
| `is_collapsed` | `TINYINT(1)` | `INTEGER` | `NOT NULL DEFAULT 0` | 折叠状态：`0` 展开，`1` 折叠 |
| `color` | `VARCHAR(32)` | `TEXT` | `DEFAULT NULL` | 文件夹标识色（如 `#3b82f6`） |
| `is_frequent` | `TINYINT(1)` | `INTEGER` | `NOT NULL DEFAULT 0` | 是否固定至「常用目录」：`0` 否，`1` 是 |
| `frequent_order` | `INT` | `INTEGER` | `NOT NULL DEFAULT 0` | 常用目录排序序号（升序） |
| `created_at` | `VARCHAR(32)` | `TEXT` | `NOT NULL DEFAULT ''` | 创建时间 (`YYYY-MM-DD HH:mm:ss`) |
| `updated_at` | `VARCHAR(32)` | `TEXT` | `NOT NULL DEFAULT ''` | 最后更新时间 |
| `updated_at_ms` | `BIGINT` | `INTEGER` | `NOT NULL DEFAULT 0` | 更新毫秒时间戳 |

- **索引**：
  - `idx_folders_user_parent_order (user_id, parent_id, order_num)`
  - `idx_folders_user_frequent (user_id, is_frequent, frequent_order)`

---

### 3.2 `notes` —— 笔记轻量元数据主表（不含正文）

用于工作区初始化、目录列表、标星列表、回收站、时间线等所有列表类高频查询。

| 字段名 | MySQL 类型 | SQLite 类型 | 约束 / 默认值 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `VARCHAR(64)` | `TEXT` | `PRIMARY KEY` | 笔记唯一 ID |
| `user_id` | `VARCHAR(64)` | `TEXT` | `NOT NULL DEFAULT 'default_user'` | 所属用户标识 |
| `folder_id` | `VARCHAR(64)` | `TEXT` | `NOT NULL DEFAULT ''` | 所属文件夹 ID |
| `title` | `VARCHAR(255)` | `TEXT` | `NOT NULL DEFAULT '未命名笔记'` | 笔记标题 |
| `summary` | `VARCHAR(512)` | `TEXT` | `NOT NULL DEFAULT ''` | 服务端自动提取的摘要（≤180 字） |
| `format` | `VARCHAR(32)` | `TEXT` | `NOT NULL DEFAULT 'markdown'` | 文档格式：`markdown` / `mindmap` / `drawio` / `text` |
| `word_count` | `INT` | `INTEGER` | `NOT NULL DEFAULT 0` | 服务端统计的中英文字数 |
| `content_size` | `INT` | `INTEGER` | `NOT NULL DEFAULT 0` | 正文 UTF-8 原始字节大小 |
| `is_starred` | `TINYINT(1)` | `INTEGER` | `NOT NULL DEFAULT 0` | 是否标星：`0` 否，`1` 是 |
| `is_deleted` | `TINYINT(1)` | `INTEGER` | `NOT NULL DEFAULT 0` | 回收站软删除标记：`0` 正常，`1` 已删除 |
| `deleted_at` | `VARCHAR(32)` | `TEXT` | `DEFAULT NULL` | 移入回收站时间 |
| `created_at` | `VARCHAR(32)` | `TEXT` | `NOT NULL DEFAULT ''` | 创建时间 |
| `updated_at` | `VARCHAR(32)` | `TEXT` | `NOT NULL DEFAULT ''` | 最后更新时间 |
| `updated_at_ms` | `BIGINT` | `INTEGER` | `NOT NULL DEFAULT 0` | 更新毫秒时间戳 |

- **索引**：
  - `idx_notes_user_folder_deleted (user_id, folder_id, is_deleted)`
  - `idx_notes_user_starred (user_id, is_starred, is_deleted)`
  - `idx_notes_user_format (user_id, format, is_deleted)`
  - `idx_notes_user_updated (user_id, updated_at)`
  - `idx_notes_user_created (user_id, created_at)`

---

### 3.3 `note_contents` —— 笔记正文独立存储表

与 `notes` 表呈 `1:1` 关系，仅在打开单篇笔记、保存正文、复制笔记、全文搜索或全量导出时访问。

| 字段名 | MySQL 类型 | SQLite 类型 | 约束 / 默认值 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `note_id` | `VARCHAR(64)` | `TEXT` | `PRIMARY KEY`, FK -> `notes(id) ON DELETE CASCADE` | 关联笔记 ID |
| `content` | `LONGTEXT` | `TEXT` | `NOT NULL DEFAULT ''` | Markdown 原文 / KityMinder JSON / Draw.io XML |
| `plain_text` | `LONGTEXT` | `TEXT` | `NOT NULL DEFAULT ''` | 服务端提取的可检索纯文本 |
| `preview_svg` | `MEDIUMTEXT` | `TEXT` | `DEFAULT NULL` | 可选缩略图 SVG |
| `content_hash` | `VARCHAR(64)` | `TEXT` | `NOT NULL DEFAULT ''` | 正文内容 SHA-256 校验哈希 |
| `version` | `INT` | `INTEGER` | `NOT NULL DEFAULT 1` | 正文修改递增版本号 |
| `updated_at` | `VARCHAR(32)` | `TEXT` | `NOT NULL DEFAULT ''` | 正文最后更新时间 |

---

### 3.4 `tags` —— 笔记标签字典表

| 字段名 | MySQL 类型 | SQLite 类型 | 约束 / 默认值 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `VARCHAR(64)` | `TEXT` | `PRIMARY KEY` | 标签唯一 ID |
| `user_id` | `VARCHAR(64)` | `TEXT` | `NOT NULL DEFAULT 'default_user'` | 所属用户标识 |
| `name` | `VARCHAR(64)` | `TEXT` | `NOT NULL` | 标签名称 |
| `created_at` | `VARCHAR(32)` | `TEXT` | `NOT NULL DEFAULT ''` | 创建时间 |

- **唯一约束**：`uk_tags_user_name (user_id, name)`

---

### 3.5 `note_tags` —— 笔记-标签多对多关联表

| 字段名 | MySQL 类型 | SQLite 类型 | 约束 / 默认值 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `note_id` | `VARCHAR(64)` | `TEXT` | `PRIMARY KEY (note_id, tag_id)`, FK -> `notes(id) ON DELETE CASCADE` | 笔记 ID |
| `tag_id` | `VARCHAR(64)` | `TEXT` | `PRIMARY KEY (note_id, tag_id)`, FK -> `tags(id) ON DELETE CASCADE` | 标签 ID |

- **索引**：`idx_note_tags_tag (tag_id, note_id)`

---

### 3.6 `bookmark_categories` —— 网站书签树形目录表

| 字段名 | MySQL 类型 | SQLite 类型 | 约束 / 默认值 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `VARCHAR(64)` | `TEXT` | `PRIMARY KEY` | 书签目录唯一 ID |
| `user_id` | `VARCHAR(64)` | `TEXT` | `NOT NULL DEFAULT 'default_user'` | 所属用户标识 |
| `parent_id` | `VARCHAR(64)` | `TEXT` | `DEFAULT NULL` | 父级书签目录 ID，顶级为 `NULL` |
| `name` | `VARCHAR(128)` | `TEXT` | `NOT NULL DEFAULT ''` | 目录名称 |
| `order_num` | `INT` | `INTEGER` | `NOT NULL DEFAULT 0` | 同级排序权重 |
| `is_collapsed` | `TINYINT(1)` | `INTEGER` | `NOT NULL DEFAULT 0` | 折叠状态：`0` 展开，`1` 折叠 |
| `color` | `VARCHAR(32)` | `TEXT` | `DEFAULT NULL` | 目录标识色 |
| `created_at` | `VARCHAR(32)` | `TEXT` | `NOT NULL DEFAULT ''` | 创建时间 |
| `updated_at` | `VARCHAR(32)` | `TEXT` | `NOT NULL DEFAULT ''` | 最后更新时间 |
| `updated_at_ms` | `BIGINT` | `INTEGER` | `NOT NULL DEFAULT 0` | 更新毫秒时间戳 |

- **索引**：`idx_bcat_user_parent_order (user_id, parent_id, order_num)`

---

### 3.7 `bookmarks` —— 网站书签表

| 字段名 | MySQL 类型 | SQLite 类型 | 约束 / 默认值 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `VARCHAR(64)` | `TEXT` | `PRIMARY KEY` | 书签唯一 ID |
| `user_id` | `VARCHAR(64)` | `TEXT` | `NOT NULL DEFAULT 'default_user'` | 所属用户标识 |
| `category_id` | `VARCHAR(64)` | `TEXT` | `NOT NULL DEFAULT ''` | 所属书签目录 ID，空字符串表示根目录 |
| `title` | `VARCHAR(255)` | `TEXT` | `NOT NULL DEFAULT ''` | 网站标题 |
| `url` | `TEXT` | `TEXT` | `NOT NULL DEFAULT ''` | 书签链接（仅允许 `http://` / `https://`） |
| `description` | `TEXT` | `TEXT` | `DEFAULT ''` | 备注说明 |
| `is_pinned` | `TINYINT(1)` | `INTEGER` | `NOT NULL DEFAULT 0` | 是否置顶：`0` 否，`1` 是 |
| `order_num` | `INT` | `INTEGER` | `NOT NULL DEFAULT 0` | 自定义排序序号（升序） |
| `icon_url` | `TEXT` | `TEXT` | `DEFAULT NULL` | 站点图标 URL |
| `created_at` | `VARCHAR(32)` | `TEXT` | `NOT NULL DEFAULT ''` | 创建时间 |
| `updated_at` | `VARCHAR(32)` | `TEXT` | `NOT NULL DEFAULT ''` | 最后更新时间 |
| `updated_at_ms` | `BIGINT` | `INTEGER` | `NOT NULL DEFAULT 0` | 更新毫秒时间戳 |

- **索引**：
  - `idx_bm_user_category (user_id, category_id)`
  - `idx_bm_user_pinned_order (user_id, is_pinned, order_num, updated_at)`

---

### 3.8 `user_settings` —— 用户服务端偏好配置表

用于持久化 UI 偏好（替代原先的 `localStorage`），例如左侧导航栏折叠状态 `sidebar_collapsed`、书签排序模式 `bookmark_sort_mode` 等。

| 字段名 | MySQL 类型 | SQLite 类型 | 约束 / 默认值 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `user_id` | `VARCHAR(64)` | `TEXT` | `PRIMARY KEY (user_id, setting_key)` | 用户标识 |
| `setting_key` | `VARCHAR(64)` | `TEXT` | `PRIMARY KEY (user_id, setting_key)` | 配置键名 |
| `setting_value` | `TEXT` | `TEXT` | `DEFAULT NULL` | 配置值 |
| `updated_at` | `VARCHAR(32)` | `TEXT` | `NOT NULL DEFAULT ''` | 最后更新时间 |

---

## 4. 初始化与运维

- **Node SQLite 模式**：首次启动 `npm run dev` 或 `npm start` 时，`server/database.ts` 会自动开启 WAL 模式与外键约束、创建上述 8 张表及全部索引，并在空库时写入默认演示数据；数据库路径默认位于 `./data/fengye_notes.db`（可通过环境变量 `DB_PATH` 自定义）。
- **MySQL / MariaDB 模式**：直接导入 [docs/init.sql](./init.sql) 即可一键建库建表并导入初始演示数据。
