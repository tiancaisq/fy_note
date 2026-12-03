# 本地开发与生产部署指南 (Development & Deployment Guide v4.0)

本文档说明「枫叶云笔记 v4.0」的本地开发环境搭建、环境变量说明、生产构建以及 Node SQLite / PHP + MySQL 两种部署方式。

---

## 1. 环境要求

- **Node.js**：推荐 `v22.14+`（使用 Node 内置原生 `node:sqlite` 模块，无需编译第三方原生 SQLite 绑定）
- **包管理器**：`npm`（或 `bun` / `pnpm`）
- **自托管 MySQL 方案（可选）**：PHP `8.0+`（启用 `pdo_mysql`、`mbstring`）+ MySQL `5.7+` / `8.0+` 或 Docker Compose

---

## 2. 本地开发启动

### 2.1 安装依赖

```bash
npm install
```

### 2.2 配置环境变量（可选）

项目提供 `.env.example` 模板，所有服务端配置均为可选，开箱即用：

```bash
cp .env.example .env
```

常用变量说明：
- `DB_PATH`：自定义 SQLite 数据库文件路径，默认 `./data/fengye_notes.db`；
- `CLOUD_API_TOKEN`：可选服务端 API 访问令牌，配置后所有 `/api/*` 请求需携带 `Authorization: Bearer <token>` 或 `X-Api-Key: <token>`；
- `VITE_API_BASE_URL`：可选前端请求后端 API 的基础路径，默认 `/api`。

> 注意：`data/*.db`、`data/*.db-wal`、`data/*.db-shm` 及 `.env` 均已加入 `.gitignore`，切勿将生产数据库文件或敏感密钥提交至代码仓库。

### 2.3 启动开发服务器

```bash
npm run dev
```

执行 `tsx server.ts` 启动一体化开发服务（端口 `3000`）：
- Express 挂载全部 `/api/*` REST 接口与 SQLite 数据库；
- 开发模式下挂载 Vite 中间件提供前端页面与实时编译；
- 首次启动会自动在 `./data/fengye_notes.db` 初始化 8 张规范化表并写入示例数据。

---

## 3. 代码校验与生产构建

```bash
# 1. TypeScript 全量类型检查
npm run lint

# 2. 生产构建（输出前端静态资源 dist/ 与服务端打包产物 dist/server.cjs）
npm run build

# 3. 清理构建产物
npm run clean
```

---

## 4. 生产环境部署方案

### 方案 A：Node.js + SQLite 一体化部署（最简推荐）

构建完成后，直接以生产模式运行 Express 服务即可同时提供前端页面与全部 API：

```bash
npm install
npm run build
NODE_ENV=production npm start
```

- 默认监听 `0.0.0.0:3000`；
- 可配合 `systemd`、`pm2` 或 Nginx 反向代理暴露至 `80/443` 端口；
- 定期备份 `./data/fengye_notes.db`（或调用 `/api/export` 导出全量 JSON）即可完成数据灾备。

### 方案 B：前端静态托管 + PHP & MySQL 后端部署

适合已有 LAMP / LNMP 或 Docker MySQL 基础设施的场景：

1. 执行 `npm run build` 得到前端静态目录 `dist/`；
2. 按照 [docs/server-sample-php/README.md](./server-sample-php/README.md) 通过 Docker Compose 或手动方式启动 PHP + MySQL 服务端并导入 `docs/init.sql`；
3. 使用 Nginx 托管 `dist/` 并将接口转发至 PHP 后端。

---

## 5. 开发规范与注意事项

1. **禁止引入浏览器业务缓存**：本分支（`feat/server-only`）坚持纯服务端架构，新增业务数据或用户偏好请统一通过 `server/database.ts` 与 `docs/server-sample-php/api.php` 持久化，切勿回退至 `IndexedDB` 或 `localStorage`。
2. **双后端同步维护**：若新增或调整表字段、API 接口，请同步更新以下 4 处以保持 Node SQLite 与 PHP MySQL 协议 100% 一致：
   - `server/database.ts` + `server.ts`
   - `docs/init.sql` + `docs/server-sample-php/api.php`
3. **保持元数据与正文分离**：列表接口（`/api/workspace`、`/api/notes`）禁止返回 `note_contents.content` 大字段；单篇正文仅在 `/api/notes/:id` 按需读取。
4. **安全基线**：
   - 所有 SQL 查询必须使用参数化预处理语句；
   - 书签 URL 必须经过 `http/https` 协议校验，禁止 `javascript:` / `data:` 协议；
   - 前端文本高亮与渲染禁止直接拼接未转义 HTML，优先使用安全分段组件与 Vue 文本插值。
