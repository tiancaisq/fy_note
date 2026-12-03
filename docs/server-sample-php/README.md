# 枫叶云笔记 v4.0 - PHP + MySQL 自托管服务端部署指南

本目录提供与内置 Node SQLite 服务端完全等价的 **PHP 8 + PDO + MySQL** 单文件后端实现（`api.php`），无第三方 Composer 依赖，支持完整的 8 表规范化分表存储、元数据/正文分离、服务端全文搜索与全量导出。

---

## 1. 方式一：Docker Compose 一键启动（推荐）

在 `docs/server-sample-php/` 目录下执行：

```bash
docker compose up -d
```

服务启动后包含：
- **PHP Web API 服务**：`http://localhost:8000/api.php`
- **MySQL 数据库**：`localhost:3306`（数据库名：`fengye_notes`，账号：`root`，密码：`root`）
- 首次创建容器时会自动执行挂载的 `../init.sql`，完成 **8 张规范化数据表**（`folders`、`notes`、`note_contents`、`tags`、`note_tags`、`bookmark_categories`、`bookmarks`、`user_settings`）建表与演示数据初始化。

常用运维命令：

```bash
# 查看容器状态
docker compose ps

# 查看 PHP 服务实时日志
docker compose logs -f app

# 停止服务
docker compose down

# 停止并清空数据库卷（重新执行 init.sql）
docker compose down -v
```

---

## 2. 方式二：手动部署（3 步完成）

### 第一步：导入 v4.0 数据库脚本

```bash
mysql -u root -p < ../init.sql
```

该脚本会创建 `fengye_notes` 数据库及完整的 8 张关系型数据表和默认演示数据。

### 第二步：配置数据库连接与可选 Token

编辑 `docs/server-sample-php/config.php`（或通过环境变量 `DB_HOST` / `DB_PORT` / `DB_NAME` / `DB_USER` / `DB_PASS` / `CLOUD_API_TOKEN` 注入）：

```php
return [
    'db' => [
        'host'     => '127.0.0.1',
        'port'     => 3306,
        'dbname'   => 'fengye_notes',
        'username' => 'root',
        'password' => 'your_db_password',
        'charset'  => 'utf8mb4',
    ],
    'auth' => [
        'enable_token' => false, // 生产环境建议设为 true 并配置 secret_token
        'secret_token' => '',
    ],
];
```

### 第三步：启动 PHP 服务

本地调试可直接运行内置服务：

```bash
php -S 0.0.0.0:8000
```

健康检查验证：

```bash
curl "http://localhost:8000/api.php?action=health"
```

---

## 3. 前端对接与 Nginx 反向代理参考

v4.0 前端默认通过 `/api/*` 访问后端接口（或通过构建环境变量 `VITE_API_BASE_URL` 指定基础路径）。在生产环境中，建议由 Nginx 托管前端静态产物 `dist/`，并将 `/api/*` 路径重写/代理至 PHP `api.php`：

```nginx
server {
    listen 80;
    server_name notes.yourdomain.com;

    # 1. 前端构建产物 (npm run build 生成的 dist/)
    root /var/www/fengye-notes/dist;
    index index.html;

    location / {
        try_files $uri $uri/ /index.html;
    }

    # 2. PHP 后端 API 接口转发
    location = /api.php {
        root /var/www/fengye-notes/docs/server-sample-php;
        include fastcgi_params;
        fastcgi_pass 127.0.0.1:9000;
        fastcgi_param SCRIPT_FILENAME $document_root/api.php;
    }
}
```

> 提示：若前端直接通过 REST 路径（如 `/api/workspace`、`/api/notes/:id`）请求，可直接部署项目自带的 Node Express 服务（`NODE_ENV=production npm start`），或通过 Nginx 将 `/api/*` 路由至对应服务端；PHP `api.php` 亦完整支持 `?action=...` 调度模式（完整 Action 列表见 [API_SPECIFICATION.md](../API_SPECIFICATION.md)）。
