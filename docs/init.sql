-- ==============================================================================
-- 枫叶云笔记 (Fengye Cloud Notes) v4.0 - 纯服务端关系型数据库初始化 SQL
-- ==============================================================================
-- 核心架构设计 (元数据与大正文分离，规范化多表存储):
--   1. folders              笔记目录树表（支持多级嵌套、排序及常用目录标记）
--   2. notes                笔记轻量元数据主表（不含 content 大字段，列表查询极速）
--   3. note_contents        笔记正文独立表（1:1 关联 notes.id，按需加载 + 纯文本检索列）
--   4. tags                 独立标签字典表
--   5. note_tags            笔记与标签多对多关联表
--   6. bookmark_categories  网站书签树形目录表
--   7. bookmarks            网站书签表
--   8. user_settings        用户服务端偏好设置表（替代浏览器本地缓存）
--
-- 兼容版本: MySQL 5.7+ / MySQL 8.0+ / MariaDB 10.3+
-- 字符集: utf8mb4 / 排序规则: utf8mb4_unicode_ci
-- ==============================================================================

CREATE DATABASE IF NOT EXISTS `fengye_notes`
  DEFAULT CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE `fengye_notes`;

SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;

-- ------------------------------------------------------------------------------
-- 1. 文件夹目录树表 (folders)
-- ------------------------------------------------------------------------------
DROP TABLE IF EXISTS `folders`;
CREATE TABLE `folders` (
  `id` VARCHAR(64) NOT NULL COMMENT '文件夹唯一ID',
  `user_id` VARCHAR(64) NOT NULL DEFAULT 'default_user' COMMENT '用户标识',
  `parent_id` VARCHAR(64) DEFAULT NULL COMMENT '父级文件夹ID，顶级为NULL',
  `name` VARCHAR(128) NOT NULL DEFAULT '' COMMENT '文件夹名称',
  `order_num` INT NOT NULL DEFAULT 0 COMMENT '同级排序权重(升序)',
  `is_collapsed` TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否折叠(0展开,1折叠)',
  `color` VARCHAR(32) DEFAULT NULL COMMENT '文件夹标识色',
  `is_frequent` TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否固定到常用目录(0否,1是)',
  `frequent_order` INT NOT NULL DEFAULT 0 COMMENT '常用目录排序序号(升序)',
  `created_at` VARCHAR(32) NOT NULL DEFAULT '' COMMENT '创建时间(YYYY-MM-DD HH:mm:ss)',
  `updated_at` VARCHAR(32) NOT NULL DEFAULT '' COMMENT '更新时间(YYYY-MM-DD HH:mm:ss)',
  `updated_at_ms` BIGINT NOT NULL DEFAULT 0 COMMENT '更新时间戳(毫秒)',
  PRIMARY KEY (`id`),
  KEY `idx_folders_user_parent_order` (`user_id`, `parent_id`, `order_num`),
  KEY `idx_folders_user_frequent` (`user_id`, `is_frequent`, `frequent_order`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='笔记文件夹目录树表';

-- ------------------------------------------------------------------------------
-- 2. 笔记元数据主表 (notes) —— 严禁存放大体积正文 content，确保列表查询高性能
-- ------------------------------------------------------------------------------
DROP TABLE IF EXISTS `notes`;
CREATE TABLE `notes` (
  `id` VARCHAR(64) NOT NULL COMMENT '笔记唯一ID',
  `user_id` VARCHAR(64) NOT NULL DEFAULT 'default_user' COMMENT '用户标识',
  `folder_id` VARCHAR(64) NOT NULL DEFAULT '' COMMENT '所属文件夹ID',
  `title` VARCHAR(255) NOT NULL DEFAULT '未命名笔记' COMMENT '笔记标题',
  `summary` VARCHAR(512) NOT NULL DEFAULT '' COMMENT '服务端自动提取的摘要(用于列表/时间线展示)',
  `format` VARCHAR(32) NOT NULL DEFAULT 'markdown' COMMENT '格式(markdown/mindmap/drawio/text)',
  `word_count` INT NOT NULL DEFAULT 0 COMMENT '正文统计字数',
  `content_size` INT NOT NULL DEFAULT 0 COMMENT '正文原始字节大小',
  `is_starred` TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否标星(0否,1是)',
  `is_deleted` TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否在回收站(0正常,1已删)',
  `deleted_at` VARCHAR(32) DEFAULT NULL COMMENT '移入回收站时间',
  `created_at` VARCHAR(32) NOT NULL DEFAULT '' COMMENT '创建时间',
  `updated_at` VARCHAR(32) NOT NULL DEFAULT '' COMMENT '更新时间',
  `updated_at_ms` BIGINT NOT NULL DEFAULT 0 COMMENT '更新时间戳(毫秒)',
  PRIMARY KEY (`id`),
  KEY `idx_notes_user_folder_deleted` (`user_id`, `folder_id`, `is_deleted`),
  KEY `idx_notes_user_starred` (`user_id`, `is_starred`, `is_deleted`),
  KEY `idx_notes_user_format` (`user_id`, `format`, `is_deleted`),
  KEY `idx_notes_user_updated` (`user_id`, `updated_at`),
  KEY `idx_notes_user_created` (`user_id`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='笔记轻量元数据主表(不含正文大字段)';

-- ------------------------------------------------------------------------------
-- 3. 笔记正文独立存储表 (note_contents) —— 1:1 关联 notes.id，打开单篇时按需加载
-- ------------------------------------------------------------------------------
DROP TABLE IF EXISTS `note_contents`;
CREATE TABLE `note_contents` (
  `note_id` VARCHAR(64) NOT NULL COMMENT '关联 notes.id',
  `content` LONGTEXT NOT NULL COMMENT 'Markdown原文 / KityMinder JSON / Draw.io XML',
  `plain_text` LONGTEXT NOT NULL COMMENT '服务端提取的可检索纯文本(用于高效SQL搜索)',
  `preview_svg` MEDIUMTEXT DEFAULT NULL COMMENT '可选缩略图SVG',
  `content_hash` VARCHAR(64) NOT NULL DEFAULT '' COMMENT '正文SHA-256校验哈希',
  `version` INT NOT NULL DEFAULT 1 COMMENT '正文递增版本号',
  `updated_at` VARCHAR(32) NOT NULL DEFAULT '' COMMENT '正文最后修改时间',
  PRIMARY KEY (`note_id`),
  CONSTRAINT `fk_note_contents_note`
    FOREIGN KEY (`note_id`) REFERENCES `notes` (`id`)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='笔记正文与可检索文本独立存储表';

-- ------------------------------------------------------------------------------
-- 4. 标签主表 (tags) 与 笔记-标签关联表 (note_tags)
-- ------------------------------------------------------------------------------
DROP TABLE IF EXISTS `note_tags`;
DROP TABLE IF EXISTS `tags`;

CREATE TABLE `tags` (
  `id` VARCHAR(64) NOT NULL COMMENT '标签唯一ID',
  `user_id` VARCHAR(64) NOT NULL DEFAULT 'default_user' COMMENT '用户标识',
  `name` VARCHAR(64) NOT NULL COMMENT '标签名称',
  `created_at` VARCHAR(32) NOT NULL DEFAULT '' COMMENT '创建时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_tags_user_name` (`user_id`, `name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='笔记标签字典表';

CREATE TABLE `note_tags` (
  `note_id` VARCHAR(64) NOT NULL COMMENT '关联 notes.id',
  `tag_id` VARCHAR(64) NOT NULL COMMENT '关联 tags.id',
  PRIMARY KEY (`note_id`, `tag_id`),
  KEY `idx_note_tags_tag` (`tag_id`, `note_id`),
  CONSTRAINT `fk_note_tags_note`
    FOREIGN KEY (`note_id`) REFERENCES `notes` (`id`)
    ON DELETE CASCADE,
  CONSTRAINT `fk_note_tags_tag`
    FOREIGN KEY (`tag_id`) REFERENCES `tags` (`id`)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='笔记与标签多对多关联表';

-- ------------------------------------------------------------------------------
-- 5. 网站书签目录表 (bookmark_categories) 与 网站书签表 (bookmarks)
-- ------------------------------------------------------------------------------
DROP TABLE IF EXISTS `bookmarks`;
DROP TABLE IF EXISTS `bookmark_categories`;

CREATE TABLE `bookmark_categories` (
  `id` VARCHAR(64) NOT NULL COMMENT '书签目录唯一ID',
  `user_id` VARCHAR(64) NOT NULL DEFAULT 'default_user' COMMENT '用户标识',
  `parent_id` VARCHAR(64) DEFAULT NULL COMMENT '父级目录ID，顶级为NULL',
  `name` VARCHAR(128) NOT NULL DEFAULT '' COMMENT '目录名称',
  `order_num` INT NOT NULL DEFAULT 0 COMMENT '同级排序权重',
  `is_collapsed` TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否折叠(0展开,1折叠)',
  `color` VARCHAR(32) DEFAULT NULL COMMENT '目录标识色',
  `created_at` VARCHAR(32) NOT NULL DEFAULT '' COMMENT '创建时间',
  `updated_at` VARCHAR(32) NOT NULL DEFAULT '' COMMENT '更新时间',
  `updated_at_ms` BIGINT NOT NULL DEFAULT 0 COMMENT '更新时间戳(毫秒)',
  PRIMARY KEY (`id`),
  KEY `idx_bcat_user_parent_order` (`user_id`, `parent_id`, `order_num`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='网站书签树形目录表';

CREATE TABLE `bookmarks` (
  `id` VARCHAR(64) NOT NULL COMMENT '书签唯一ID',
  `user_id` VARCHAR(64) NOT NULL DEFAULT 'default_user' COMMENT '用户标识',
  `category_id` VARCHAR(64) NOT NULL DEFAULT '' COMMENT '所属目录ID，空字符串表示根目录',
  `title` VARCHAR(255) NOT NULL DEFAULT '' COMMENT '网站标题',
  `url` TEXT NOT NULL COMMENT '书签链接',
  `description` TEXT DEFAULT NULL COMMENT '备注说明',
  `is_pinned` TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否置顶(0否,1是)',
  `order_num` INT NOT NULL DEFAULT 0 COMMENT '自定义排序序号(升序)',
  `icon_url` TEXT DEFAULT NULL COMMENT '站点图标地址',
  `created_at` VARCHAR(32) NOT NULL DEFAULT '' COMMENT '创建时间',
  `updated_at` VARCHAR(32) NOT NULL DEFAULT '' COMMENT '更新时间',
  `updated_at_ms` BIGINT NOT NULL DEFAULT 0 COMMENT '更新时间戳(毫秒)',
  PRIMARY KEY (`id`),
  KEY `idx_bm_user_category` (`user_id`, `category_id`),
  KEY `idx_bm_user_pinned_order` (`user_id`, `is_pinned`, `order_num`, `updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='网站书签表';

-- ------------------------------------------------------------------------------
-- 6. 用户服务端偏好设置表 (user_settings)
-- ------------------------------------------------------------------------------
DROP TABLE IF EXISTS `user_settings`;
CREATE TABLE `user_settings` (
  `user_id` VARCHAR(64) NOT NULL DEFAULT 'default_user' COMMENT '用户标识',
  `setting_key` VARCHAR(64) NOT NULL DEFAULT '' COMMENT '配置键名 (如 sidebar_collapsed, bookmark_sort_mode)',
  `setting_value` TEXT DEFAULT NULL COMMENT '配置值',
  `updated_at` VARCHAR(32) NOT NULL DEFAULT '' COMMENT '最后修改时间',
  PRIMARY KEY (`user_id`, `setting_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='用户服务端偏好配置表';

-- ------------------------------------------------------------------------------
-- 6.1 用户账号表 (users) 与 服务端会话表 (user_sessions)
-- ------------------------------------------------------------------------------
DROP TABLE IF EXISTS `user_sessions`;
DROP TABLE IF EXISTS `users`;

CREATE TABLE `users` (
  `id` VARCHAR(64) NOT NULL COMMENT '用户唯一ID',
  `username` VARCHAR(64) NOT NULL COMMENT '登录用户名(唯一)',
  `display_name` VARCHAR(64) NOT NULL DEFAULT '' COMMENT '显示名称',
  `password_hash` VARCHAR(255) NOT NULL COMMENT '加盐 scrypt/password_hash 摘要',
  `role` VARCHAR(16) NOT NULL DEFAULT 'user' COMMENT '角色(admin/user)',
  `created_at` VARCHAR(32) NOT NULL DEFAULT '' COMMENT '创建时间',
  `updated_at` VARCHAR(32) NOT NULL DEFAULT '' COMMENT '更新时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_users_username` (`username`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='用户账号表';

CREATE TABLE `user_sessions` (
  `token_hash` VARCHAR(64) NOT NULL COMMENT '会话令牌SHA-256哈希',
  `user_id` VARCHAR(64) NOT NULL COMMENT '关联 users.id',
  `expires_at_ms` BIGINT NOT NULL COMMENT '过期时间戳(毫秒)',
  `created_at` VARCHAR(32) NOT NULL DEFAULT '' COMMENT '创建时间',
  PRIMARY KEY (`token_hash`),
  KEY `idx_user_sessions_user` (`user_id`),
  KEY `idx_user_sessions_expires` (`expires_at_ms`),
  CONSTRAINT `fk_user_sessions_user`
    FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='服务端登录会话表';

-- ------------------------------------------------------------------------------
-- 7. 初始化演示种子数据 (Seed Data)
-- ------------------------------------------------------------------------------
INSERT INTO `folders` (`id`, `user_id`, `parent_id`, `name`, `order_num`, `is_collapsed`, `color`, `is_frequent`, `frequent_order`, `created_at`, `updated_at`, `updated_at_ms`) VALUES
('folder-concurrency', 'default_user', NULL, '高并发架构设计', 1, 0, '#3b82f6', 0, 0, '2026-03-20 10:00:00', '2026-03-20 10:00:00', 1773972000000),
('folder-mysql', 'default_user', 'folder-concurrency', 'MySQL 深度调优', 1, 0, '#10b981', 1, 1, '2026-03-20 10:05:00', '2026-03-20 10:05:00', 1773972300000),
('folder-redis', 'default_user', 'folder-concurrency', 'Redis 高可用架构', 2, 0, '#f59e0b', 1, 2, '2026-03-20 10:06:00', '2026-03-20 10:06:00', 1773972360000),
('folder-kafka', 'default_user', 'folder-concurrency', 'Kafka 分布式消息队列', 3, 0, '#8b5cf6', 0, 0, '2026-03-20 10:07:00', '2026-03-20 10:07:00', 1773972420000),
('folder-k8s', 'default_user', NULL, '云原生与 Kubernetes', 2, 0, '#06b6d4', 0, 0, '2026-03-21 09:00:00', '2026-03-21 09:00:00', 1774054800000),
('folder-frontend', 'default_user', NULL, '前端现代技术栈', 3, 0, '#ec4899', 0, 0, '2026-03-22 14:00:00', '2026-03-22 14:00:00', 1774159200000);

INSERT INTO `notes` (`id`, `user_id`, `folder_id`, `title`, `summary`, `format`, `word_count`, `content_size`, `is_starred`, `is_deleted`, `deleted_at`, `created_at`, `updated_at`, `updated_at_ms`) VALUES
('note-1', 'default_user', 'folder-mysql', 'MySQL 亿级数据分库分表与读写分离实战方案', '当单表数据量突破 2000 万行，B+ 树深度从 3 层增加到 4 层时，查询延迟显著增加，通过用户维度分片与冷热分库提升吞吐。', 'markdown', 142, 396, 1, 0, NULL, '2026-03-25 14:30:00', '2026-03-25 14:30:00', 1774420200000),
('note-2', 'default_user', 'folder-redis', 'Redis 缓存雪崩、穿透、击穿三大难题终极解决方案', '查询不存在的数据绕过缓存冲击数据库时，可通过布隆过滤器或短周期空对象缓存防护。', 'markdown', 96, 260, 1, 0, NULL, '2026-03-26 11:20:00', '2026-03-26 11:20:00', 1774495200000),
('note-3', 'default_user', 'folder-concurrency', '高并发系统全景架构脑图', '高并发系统架构 · 接入层 · 服务层 · 存储层', 'mindmap', 58, 412, 1, 0, NULL, '2026-03-27 16:45:00', '2026-03-27 16:45:00', 1774601100000);

INSERT INTO `note_contents` (`note_id`, `content`, `plain_text`, `preview_svg`, `content_hash`, `version`, `updated_at`) VALUES
('note-1', '# MySQL 亿级数据分库分表与读写分离实战方案\n\n## 1. 业务背景与性能瓶颈\n当单表数据量突破 2000 万行，B+ 树深度从 3 层增加到 4 层时，查询延迟显著增加...\n\n```sql\n-- 查看索引区分度\nSHOW INDEX FROM orders;\n```\n\n## 2. 分片键选择策略\n- 用户维度分片：以 `user_id` 进行 Hash 取模\n- 时间维度冷热分库：冷数据归档到 ClickHouse', 'MySQL 亿级数据分库分表与读写分离实战方案 业务背景与性能瓶颈 当单表数据量突破 2000 万行 B+ 树深度从 3 层增加到 4 层时 查询延迟显著增加 SHOW INDEX FROM orders 分片键选择策略 用户维度分片 user_id Hash 取模 时间维度冷热分库 ClickHouse', NULL, '', 1, '2026-03-25 14:30:00'),
('note-2', '# Redis 缓存雪崩、穿透、击穿终极解决方案\n\n## 1. 缓存穿透（Cache Penetration）\n查询一个根本不存在的数据，绕过缓存直接冲击数据库。\n- **方案一**: 布隆过滤器（BloomFilter）\n- **方案二**: 缓存空对象 + 设置较短过期时间（如 60s）', 'Redis 缓存雪崩、穿透、击穿终极解决方案 缓存穿透 Cache Penetration 查询一个根本不存在的数据 绕过缓存直接冲击数据库 布隆过滤器 BloomFilter 缓存空对象 60s', NULL, '', 1, '2026-03-26 11:20:00'),
('note-3', '{"root":{"data":{"text":"高并发系统架构","expandState":"expand"},"children":[{"data":{"text":"接入层"},"children":[{"data":{"text":"DNS 轮询与智能解析"}},{"data":{"text":"Nginx / OpenResty 动静分离"}}]},{"data":{"text":"服务层"},"children":[{"data":{"text":"微服务治理 (RPC / gRPC)"}},{"data":{"text":"Sentinel 流量防卫与降级"}}]},{"data":{"text":"存储层"},"children":[{"data":{"text":"Redis 分布式缓存集群"}},{"data":{"text":"MySQL 读写分离与分库分表"}}]}]},"template":"default","theme":"fresh-green"}', '高并发系统架构 接入层 DNS 轮询与智能解析 Nginx OpenResty 动静分离 服务层 微服务治理 RPC gRPC Sentinel 流量防卫与降级 存储层 Redis 分布式缓存集群 MySQL 读写分离与分库分表', NULL, '', 1, '2026-03-27 16:45:00');

INSERT INTO `tags` (`id`, `user_id`, `name`, `created_at`) VALUES
('tag-mysql', 'default_user', 'MySQL', '2026-03-25 14:30:00'),
('tag-high-concurrency', 'default_user', '高并发', '2026-03-25 14:30:00'),
('tag-arch', 'default_user', '架构', '2026-03-25 14:30:00'),
('tag-redis', 'default_user', 'Redis', '2026-03-26 11:20:00'),
('tag-cache', 'default_user', '缓存', '2026-03-26 11:20:00'),
('tag-mindmap', 'default_user', '思维导图', '2026-03-27 16:45:00');

INSERT INTO `note_tags` (`note_id`, `tag_id`) VALUES
('note-1', 'tag-mysql'),
('note-1', 'tag-high-concurrency'),
('note-1', 'tag-arch'),
('note-2', 'tag-redis'),
('note-2', 'tag-cache'),
('note-3', 'tag-mindmap'),
('note-3', 'tag-arch');

INSERT INTO `bookmark_categories` (`id`, `user_id`, `parent_id`, `name`, `order_num`, `is_collapsed`, `color`, `created_at`, `updated_at`, `updated_at_ms`) VALUES
('bcat-dev-docs', 'default_user', NULL, '开发文档', 1, 0, '#2563eb', '2026-03-27 18:00:00', '2026-03-27 18:00:00', 1774605600000),
('bcat-frontend', 'default_user', 'bcat-dev-docs', '前端框架', 1, 0, '#2563eb', '2026-03-27 18:02:00', '2026-03-27 18:02:00', 1774605720000),
('bcat-tools', 'default_user', NULL, '效率工具', 2, 0, '#0d9488', '2026-03-27 18:05:00', '2026-03-27 18:05:00', 1774605900000),
('bcat-community', 'default_user', NULL, '技术社区', 3, 0, '#d97706', '2026-03-27 18:10:00', '2026-03-27 18:10:00', 1774606200000);

INSERT INTO `bookmarks` (`id`, `user_id`, `category_id`, `title`, `url`, `description`, `is_pinned`, `order_num`, `icon_url`, `created_at`, `updated_at`, `updated_at_ms`) VALUES
('bm-vuejs', 'default_user', 'bcat-frontend', 'Vue.js 官方文档', 'https://cn.vuejs.org/', '', 1, 1, NULL, '2026-03-27 18:15:00', '2026-03-27 18:15:00', 1774606500000),
('bm-mdn', 'default_user', 'bcat-dev-docs', 'MDN Web Docs', 'https://developer.mozilla.org/zh-CN/', '', 1, 2, NULL, '2026-03-27 18:16:00', '2026-03-27 18:16:00', 1774606560000),
('bm-github', 'default_user', 'bcat-community', 'GitHub', 'https://github.com/', '', 1, 3, NULL, '2026-03-27 18:17:00', '2026-03-27 18:17:00', 1774606620000);

SET FOREIGN_KEY_CHECKS = 1;
