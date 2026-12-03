# 枫叶云笔记 (Fengye Cloud Notes) v4.0 - 项目文档

「枫叶云笔记」是一款基于 **Vue 3 + TypeScript + Tailwind CSS + Express + 关系型 SQL 数据库** 构建的纯服务端个人知识管理与文档创作平台。

系统采用 **v4.0 纯服务端分表架构**（彻底取消浏览器 `IndexedDB` / `localStorage` 本地数据缓存），整合了 **Markdown 富文本笔记**、**KityMinder 思维导图**、**Draw.io 专业图表**、**网站书签管理** 与 **文件时间线** 五大核心模块，支持多级目录树管理、服务端实时全文检索、新浏览器标签页独立沉浸式编辑以及 Node SQLite / PHP + MySQL 双后端部署方案。

---

## 📚 文档目录

- [1. 项目概述与特性](./README.md)
- [2. 系统架构与数据流设计](./ARCHITECTURE.md)
- [3. 服务端数据库表结构设计文档](./DATABASE_SCHEMA.md)
- [4. 纯服务端 RESTful API 接口规范](./API_SPECIFICATION.md)
- [5. 核心功能与操作指南](./FEATURES.md)
- [6. 本地开发与生产部署指南](./DEVELOPMENT_GUIDE.md)
- [7. MySQL 数据库初始化脚本 (`init.sql`)](./init.sql)
- [8. PHP + MySQL 自托管服务端部署指南](./server-sample-php/README.md)

---

## 🚀 v4.0 核心亮点

1. **纯服务端规范化分表架构（零浏览器本地缓存）**
   - 所有业务数据统一持久化在服务端关系型数据库（内置 Node 原生 SQLite，或一键部署自托管 PHP + MySQL）；
   - **元数据与正文分离**：`notes` 主表仅保存标题、摘要、字数、目录、标星、回收站等轻量字段，大体积正文独立存放在 `note_contents` 表中，工作区加载与列表切换不传输正文大字段；
   - 打开单篇笔记时按需懒加载正文，修改标题/移动目录/标星/改标签时仅更新元数据表，不触碰正文表；
   - 全文检索由服务端 SQL 直接查询标题、标签与 `note_contents.plain_text`，返回精准高亮摘要片段。

2. **三合一专业创作引擎 + 独立浏览器标签页编辑**
   - **Markdown 笔记**：实时分屏预览、代码高亮、表格、数学公式与文档内查找替换；
   - **KityMinder 思维导图**：支持多套主题/布局模板、节点右侧展开/折叠控制、大纲视图双向同步、画布缩略图、节点双向链接、XMind / FreeMind / Markdown 导入导出；
   - **Draw.io 图表**：支持流程图、架构图、ER 图、UML、网络拓扑等专业模板及 SVG / PNG / XML 导入导出；
   - **独立沉浸式编辑体验**：点击或新建笔记直接在新浏览器标签页中打开（`?noteId=...` / `?newNote=...`），编辑界面隐藏工作区导航与冗余顶底栏，专注内容创作；编辑保存后通过 `BroadcastChannel` 自动通知主工作区列表静默刷新。

3. **高效目录与导航布局**
   - 支持无限层级文件夹嵌套、同级/跨级拖拽排序，以及「常用目录」一键置顶与拖拽排序；
   - 左侧导航栏采用分区固定布局：顶部新建/导入与常用目录固定，中间目录树在限定高度内独立滚动，底部「时间线 / 网站书签 / 我的标星 / 我的回收站」常驻底部。

4. **网站书签管理与时间线**
   - 支持树形书签分类、置顶、多模式排序、拖拽排序、批量操作，以及服务端 SSRF 防护的站点 Favicon / 标题自动抓取；
   - 支持按时间倒序回溯全部文档变更的时间线视图。

---

## 🛠️ 技术栈总览

| 层级 | 核心技术 |
| :--- | :--- |
| **前端框架** | Vue 3 (`<script setup>` Composition API) + TypeScript |
| **构建工具** | Vite 6 + ESBuild + TSX |
| **样式方案** | Tailwind CSS v4 + Lucide Vue Next (`lucide-vue-next`) |
| **文档引擎** | Marked (Markdown)、Kity + KityMinder Core (脑图)、Draw.io 嵌入引擎、JSZip (XMind 解析) |
| **默认服务端** | Express 4 + Node.js 内置 `node:sqlite` (WAL 模式 + 外键级联) |
| **自托管后端** | PHP 8 + PDO + MySQL 5.7+/8.0+ / MariaDB（提供 Docker Compose 一键部署） |

---

## ⚡ 快速启动

```bash
# 1. 安装依赖
npm install

# 2. 启动全栈开发服务（Express API + Vite 前端，默认端口 3000）
npm run dev

# 3. TypeScript 类型检查
npm run lint

# 4. 构建生产产物（前端 dist/ + 服务端 dist/server.cjs）
npm run build

# 5. 生产环境运行
NODE_ENV=production npm start
```
