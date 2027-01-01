# OmniLife AI 使用手册

> 面向使用者与本地开发者：环境、配置、启动、使用、测试与排障。英文版：[HELP.en.md](HELP.en.md)｜概览：[README.md](README.md)｜开发约定：[AGENTS.md](AGENTS.md)

## 1. 项目与当前能力

单用户自托管的个人 AI 中枢（第一阶段范围见[技术现状](docs/现状/技术现状.md)），已实现**域一「账号与个人空间」**与**域二「AI 对话中心」**：

- 空库首次启动自动初始化管理员；DB 会话 + HttpOnly Cookie 登录/登出；全局默认拒绝鉴权 + 公开白名单（登录、登出、健康检查）
- 登录失败节流、统一错误响应、Origin / CSRF 校验；Web 登录页 `/login` 与个人空间首页 `/`
- 模型配置写在 `apps/api/.env` 的 `MODEL_BASE_URL` / `MODEL_API_KEY` / `MODEL_NAME`（OpenAI 兼容，三项同配或全空）；Key 只存环境变量，不入库、不回显、不写日志；改后重启 API
- 对话中心：首页悬浮「对话中心」按钮、顶栏按钮与「01 对话中心」卡片打开右侧抽屉（关闭按钮 / Esc / 遮罩，锁背景滚动，焦点圈闭），`/chat` 直达并自动展开；会话创建 / 列表 / 重命名 / 删除，SSE 流式回复（`delta`/`done`/`error`），历史落库，数据按个人空间隔离

本地开发默认用 nucboxg3 上的 PostgreSQL（§3.2）。

## 2. 环境要求

| 组件 | 要求 | 说明 |
| --- | --- | --- |
| Node.js | ≥ 22.9 | API `start` 用 `node --env-file-if-exists`（根 `package.json` `engines`） |
| pnpm | 10 | `packageManager` 为 `pnpm@10.0.0` |
| PostgreSQL | 16+ | 默认库为 nucboxg3 的 PostgreSQL 17.12（§3.2），可自备本机或 Docker 实例 |
| 网络（默认库） | Tailscale 在线 | 能连通 nucboxg3 的 5432 端口 |
| Docker（可选） | — | 自备本地库或根 `Dockerfile` / `docker-compose.yml` 部署（§6） |

## 3. 首次启动（本地）

### 3.1 安装依赖

```bash
pnpm install --frozen-lockfile
```

### 3.2 数据库（默认库）

- nucboxg3 上 PostgreSQL 17.12（Tailscale 内网）；库 `omnilife`、角色 `ai`（超级用户）；已建库并执行初始迁移，管理员 `admin` 与「个人空间」已初始化
- 连接串只写本机 `apps/api/.env` 的 `DATABASE_URL`（不入库，地址与密码以该文件为准）
- 查看库表用 DBX 连接「`wangjunyan-nucboxg3 - PostgreSQL`」（只读；DBX MCP 禁高风险 DDL）
- 启动前确认 Tailscale 在线、能连通 nucboxg3:5432

自备数据库：起 PostgreSQL 16+ 并建库，再把 `DATABASE_URL` 改为实际连接串：

```bash
docker run -d --name omnilife-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16-alpine
docker exec omnilife-pg psql -U postgres -c "CREATE DATABASE omnilife;"
```

### 3.3 准备本地配置

```bash
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env.local
```

- `apps/api/.env`：`DATABASE_URL`（默认库连接串，实际值见本机既有 `.env`）、`APP_ORIGIN`（Web 站点源，如 `http://localhost:3000`）；空库首次启动还需 `ADMIN_USERNAME` / `ADMIN_PASSWORD`（默认库已初始化，改这两项不覆盖已有账号）；可选 `MODEL_BASE_URL` / `MODEL_API_KEY` / `MODEL_NAME`（全空为未配置，任一非空须三项齐全合法否则拒绝启动，只报变量名不回显取值；改后重启 API）；本地 http 设 `COOKIE_SECURE=false`。各字段约束见 §4.1。
- `apps/web/.env.local`：`APP_ORIGIN` 与 API 一致且等于浏览器地址栏的源（协议 + 主机 + 端口；`localhost` 与 `127.0.0.1` 不同源）；`API_INTERNAL_URL` 指向 API（默认 `http://127.0.0.1:3001`）。
- 真实 `.env` / `.env.local` 已被 `.gitignore` 忽略，**不要提交**；字段见 `apps/api/.env.example` 与 `apps/web/.env.example`。

### 3.4 迁移、构建与启动

一键启动（推荐，两终端各一条）：

```bash
pnpm dev:api   # 检查 apps/api/.env → 应用迁移 → 构建并启动 API（默认 3001），就绪后打印健康检查通过
pnpm dev:web   # 检查 apps/web/.env.local → next dev 启动 Web（默认 3000）
```

- 两命令都会先检查 env 文件是否存在、端口是否被占用（占用时报错并提示 lsof）；Ctrl+C 停止。
- `pnpm dev:web` 用 `next dev`（改前端即时生效，首次访问 `/login` 现场编译数秒）；若检测到生产构建产物（`apps/web/.next/BUILD_ID`，来自 `next build` 或 E2E），先清理 `.next` 再启动，避免 dev/build 产物混用报模块缺失（踩坑 #10）。生产式运行用手动步骤。

手动步骤：

```bash
# 1. 应用迁移（读 apps/api/.env；默认库已迁移，无新迁移时提示 No pending migrations）
pnpm --filter @omnilife/api exec prisma migrate deploy

# 2. 构建并启动 API（默认 3001，读 apps/api/.env）
pnpm --filter @omnilife/api build
pnpm --filter @omnilife/api start

# 3. 另开终端：构建并启动 Web（默认 3000，读 apps/web/.env.local）
pnpm --filter @omnilife/web build
pnpm --filter @omnilife/web start
```

- 成功时 API 日志 `OmniLife API 已启动：端口 3001`；空库首次启动还输出 `管理员初始化完成：已创建个人空间与管理员账号`。
- 健康检查：`curl http://127.0.0.1:3001/api/health` → `{"status":"ok"}`。
- 先 `build` 再 `start`；API 无热重载，改代码后需重新构建。
- Web 的 `/api/*` rewrite 目标在构建时固化：改 `API_INTERNAL_URL` 或跑过 E2E 后要重新 `pnpm --filter @omnilife/web build`（§7、§8）。
- 改端口：API 用 `API_PORT`（写 `apps/api/.env` 或命令行）；Web 用 `PORT=3100 pnpm --filter @omnilife/web start` 或 `next start -p 3100`，不要把 `PORT` 写进 `apps/web/.env.local`。
- 前端开发用 `pnpm dev:web` 代替 build + start（自带旧产物清理）；直接 `pnpm --filter @omnilife/web dev` 不清理，之前构建过或跑过 E2E 需先手动删 `apps/web/.next`。
- 停止：终端 Ctrl+C，确认端口释放：`lsof -iTCP:3000 -iTCP:3001 -sTCP:LISTEN -n -P`。

### 3.5 登录与使用

1. 打开 `http://localhost:3000/`，未登录自动跳 `/login?redirect=%2F`。
2. 用 `ADMIN_USERNAME` / `ADMIN_PASSWORD` 登录（默认库当前账号 `admin`，密码为首次初始化时的值）；登录后进入个人空间首页，可点「退出登录」；退出后访问 `/` 回登录页；同一账号允许并发多会话。
3. 首次对话前在 `apps/api/.env` 配好 `MODEL_*` 三项并重启 API；全空时首页与 `/chat` 抽屉提示「模型服务尚未配置」并禁用输入与发送。
4. 对话：点右侧悬浮「对话中心」按钮（或顶栏「对话中心」、首页「01 对话中心」卡片）滑出右侧抽屉（或直接访问 `/chat` 自动展开）；新建会话、发送消息（Enter 发送、Shift+Enter 换行）、看流式回复、停止生成、重命名或删除会话（删除不可恢复）；列表按最近更新排序。生成中关闭抽屉（按钮 / Esc / 遮罩）等同停止生成，已生成非空部分保留，重开抽屉可继续查看。

会话规则：绝对过期 7 天、空闲超时 24 小时，活跃访问按 5 分钟节流滑动续期；Cookie 名 `omnilife_session`，`HttpOnly`、`SameSite=Lax`、`Path=/`，生产 HTTPS 默认带 `Secure`，本地 http 需 `COOKIE_SECURE=false`。

## 4. 配置参考

### 4.1 API 环境变量（`apps/api/.env`）

| 变量 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- |
| `DATABASE_URL` | 是 | — | PostgreSQL 连接串（`postgresql://...`）；默认库见 §3.2 |
| `APP_ORIGIN` | 是 | — | Web 站点源，仅 `http(s)://host[:port]`，不含路径、查询或 hash |
| `MODEL_BASE_URL` | 三项同配 | 空 | OpenAI 兼容 Base URL：`http(s)://` 绝对地址，可带路径前缀（如 `/v1`），无查询 / hash / 凭据，≤2048 字符 |
| `MODEL_API_KEY` | 三项同配 | 空 | API Key：1–512 字符，无空白与控制字符；只存环境变量，不入库、不回显、不写日志 |
| `MODEL_NAME` | 三项同配 | 空 | 上游模型名：1–128 字符，无控制字符 |
| `ADMIN_USERNAME` | 空库首次启动 | — | 初始管理员用户名（1–64 字符，去首尾空白非空，无控制字符） |
| `ADMIN_PASSWORD` | 空库首次启动 | — | 初始管理员密码（8–128 字符，非全空白）；初始化后修改不生效 |
| `API_PORT` | 否 | `3001` | API 监听端口（正整数） |
| `COOKIE_SECURE` | 否 | `true` | `true` / `false`；会话 Cookie 是否带 `Secure`，仅本地 http 设 `false` |
| `TRUST_PROXY` | 否 | `false` | `true` / `false`；`true` 时取 `X-Forwarded-For` 最右项作为来源 IP（仅单层可信代理） |
| `LOGIN_RATE_LIMIT_MAX` | 否 | `10` | 登录失败节流窗口内最大失败次数 |
| `LOGIN_RATE_LIMIT_WINDOW_SEC` | 否 | `900` | 节流窗口秒数 |

### 4.2 Web 环境变量（`apps/web/.env.local`）

| 变量 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- |
| `APP_ORIGIN` | 是（运行期） | — | 与 API 的 `APP_ORIGIN` 相同；用于登录回跳校验，缺失或不一致时回跳一律回退 `/` |
| `API_INTERNAL_URL` | 否 | `http://127.0.0.1:3001` | 服务端请求与 `/api/*` rewrite 的 API 地址；rewrite 随构建固化，改动需重新 build |

`PORT` 由启动命令或进程环境变量设置（默认 3000），不放进 `.env.local`。

### 4.3 加载优先级与提示

- 命令行或进程显式传入的环境变量优先于 `.env` 同名项。
- API 用 `--env-file-if-exists=.env`：无 `.env` 时输出 `.env not found. Continuing without it.`，随后按原规则报缺失变量并退出（退出码 1）。
- Prisma 迁移读取 `apps/api/.env`；导入 `@prisma/client` 的进程也会自动加载该文件（见[踩坑台账](docs/台账/踩坑台账.md) #7）。

## 5. 接口与错误约定

公开接口（无需登录）：`POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/health`、`GET /api/health/deep`；其余默认要求登录。

| 方法与路径 | 鉴权 | 说明 |
| --- | --- | --- |
| `POST /api/auth/login` | 公开 | 体 `{ username, password }`；200 并 `Set-Cookie` 写入会话 |
| `POST /api/auth/logout` | 公开（幂等） | 204 并清 Cookie，重复调用仍 204 |
| `GET /api/auth/me` | 需登录 | 返回 `{ user, workspace }` |
| `GET /api/workspace/summary` | 需登录（占位） | 返回 `{ workspace }`，仅路由级鉴权验证 |
| `GET /api/health` | 公开 | 返回 `{ "status": "ok" }` |
| `GET /api/health/deep` | 公开 | 深度健康检查：数据库 `SELECT 1`（2 秒超时）；健康 200 返回 `{ status: "ok", checks: { database: { status: "ok", latencyMs } }, time }`，异常或超时 503 且 `status` 为 `error` |
| `GET /api/chat/status` | 需登录 | 返回 `{ modelConfigured: boolean }`（仅表示配置是否齐全，不含 Base URL / 模型名 / Key） |
| `GET /api/conversations` | 需登录 | 返回 `{ conversations }`，按 `updatedAt` 降序，仅当前空间 |
| `POST /api/conversations` | 需登录 | 体 `{ title? }`（1–100 字符，缺省「新会话」）；201 返回 `{ conversation }` |
| `GET /api/conversations/:id` | 需登录 | 返回 `{ conversation, messages }`（消息升序）；不存在或非本空间 404 |
| `PATCH /api/conversations/:id` | 需登录 | 体 `{ title }`；返回 `{ conversation }` |
| `DELETE /api/conversations/:id` | 需登录 | 204，硬删除并级联删消息；不存在或非本空间 404 |
| `POST /api/conversations/:id/messages` | 需登录 | 体 `{ content }`（1–8000 字符）；成功返回 `text/event-stream`，事件 `delta`（`{ text }`）、`done`（`{ message, conversation }`）、`error`（`{ code, message }`）；建流前错误为普通 JSON |

所有响应带 `X-Request-Id` 头：入站值合法（8–64 位字母、数字与 `._-`）则沿用，否则生成 UUID。服务端错误日志为单行 JSON（`time`、`level`、`event`、`requestId`、`message` 及方法、路径、状态、错误码、错误类型），不写请求体、查询串、Cookie、消息正文与密钥；排查时按响应头中的请求 ID 搜索日志。

错误响应统一 `{ "code": "...", "message": "..." }`：

| HTTP | code | 场景 |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | 参数缺失、非法、超长，非法 JSON，载荷过大等（框架层 400/413/415/431 统一归 400） |
| 400 | `MODEL_NOT_CONFIGURED` | 未配置模型服务（发消息时；`MODEL_*` 三项全空） |
| 401 | `INVALID_CREDENTIALS` | 账号或密码错误（不区分账号是否存在） |
| 401 | `UNAUTHENTICATED` | 未登录，或会话无效、过期、已登出 |
| 403 | `FORBIDDEN_ORIGIN` | 状态变更请求的 `Origin` 与 `APP_ORIGIN` 不一致 |
| 404 | `NOT_FOUND` | 未知路由，或会话不存在 / 不属于当前空间 |
| 405 | `METHOD_NOT_ALLOWED` | 路径存在但方法不允许（如对 `/api/auth/login` 发 GET） |
| 409 | `GENERATION_IN_PROGRESS` | 同一会话已有进行中的生成；不同会话可并行 |
| 429 | `TOO_MANY_ATTEMPTS` | 同一来源登录失败超限，附 `Retry-After`（秒） |
| 500 | `INTERNAL_ERROR` | 未预期异常 |

流式回复：用户消息校验通过即落库；assistant 消息在流结束后一次性落库；上游失败、超时（连接 / 首包 30 秒、流空闲 60 秒）或客户端中止时，已生成非空部分保存为 assistant 消息，失败以 `error` 事件返回 `UPSTREAM_ERROR`（不含 API Key 与上游原始响应体）；同一会话同时只允许一个生成（数据库级 `Conversation.generatingAt`，30 秒心跳续期、超 120 秒未续期可回收，多实例共享数据库时同样互斥）；生成期间会话被并发删除时以 `error` 事件 `NOT_FOUND` 收尾。

安全相关行为：

- 登录节流按来源 IP 计数（默认 15 分钟窗口、10 次上限）：窗口自该来源首次登录尝试（预占名额）起算，无并发时即首次失败时刻；窗口内第 1–10 次失败 401，达上限后直接 429 并附 `Retry-After`（不再校验账密）；成功登录清零；不区分账号是否存在；状态存数据库表 `LoginThrottle`（D-039），多实例共享数据库时计数互通，过期行在后续登录请求中顺带清理。
- 状态变更请求（`POST/PUT/PATCH/DELETE`）若携带 `Origin`，规范化后必须与 `APP_ORIGIN` 完全一致，否则 403；缺失 `Origin`（非浏览器请求）放行。
- 密码用 argon2id 哈希存储；会话令牌只出现在 Cookie 中，DB 仅存其 SHA-256 哈希；日志与响应不输出密码、令牌或完整 Cookie。
- 模型 API Key 只从 `apps/api/.env` 读取并保存在进程内存：不写数据库，不出现在接口响应、页面或日志；`GET /api/chat/status` 只返回 `modelConfigured` 布尔值。

## 6. 部署提示（自托管）

### 6.1 Docker Compose（推荐）

根目录提供多阶段 `Dockerfile`（`api` / `web` 目标）、`docker-compose.yml`（PostgreSQL 16 + API + Web）与 `.env.example`（D-040）：

```bash
cp .env.example .env   # 填 ADMIN_PASSWORD（必填，8–128 字符）、POSTGRES_PASSWORD，按需填 APP_ORIGIN 与 MODEL_*
docker compose up -d --build
```

- API 容器启动先 `prisma migrate deploy` 再启动；Web 容器仅通过 `API_INTERNAL_URL=http://api:3001` 访问 API（rewrite 目标构建期固化，服务端页面请求运行期同值注入；踩坑台账 #21）；仅 Web 映射到宿主机（`WEB_PORT`，默认 3000），API 不对外暴露；API 容器健康检查每 15 秒请求容器内 `http://127.0.0.1:3001/api/health/deep`（数据库探测，503 视为不健康）。
- `COOKIE_SECURE` 在 compose 中默认 `false` 以适配本地 http；**生产 HTTPS 必须设为 `true`**，并把 `APP_ORIGIN` 设为公网 https 源（如 `https://life.example.com`）。
- 数据持久化在命名卷 `omnilife-pgdata`；升级后重跑 `docker compose up -d --build`，API 启动自动应用新迁移。
- 登录节流需真实客户端 IP 时，在单层可信反代后设 `TRUST_PROXY=true`（取 `X-Forwarded-For` 最右项）；默认 `false` 仅取直连 IP（经 Web rewrite 时来源为 Web 服务地址，节流为全局计数，单用户场景可接受）。
- 备份与恢复见 §6.3。

### 6.2 手动部署（不使用容器）

- 生产用 HTTPS，保持 `COOKIE_SECURE=true`（默认），`APP_ORIGIN` 填公网 https 源。
- 登录节流状态存 `LoginThrottle` 表（D-039），多实例共享同一数据库时计数互通；过期行在后续登录请求中顺带清理。
- 模型配置写在 `apps/api/.env`（三项同配或全空），改后重启 API；升级或迁移时连同 env 文件妥善保存（Key 不入库）。
- 从域二旧版本升级（D-031）：旧模型配置页只显示 API Key 掩码、无法回看明文，升级前向模型服务商重新获取（或确认）API Key；把 Base URL、模型名与 Key 写入 `MODEL_BASE_URL` / `MODEL_NAME` / `MODEL_API_KEY` 并确认无误，备份数据库后再 `prisma migrate deploy`；该迁移删除旧 `ModelConfig` 表且**不可回滚**（降级需自行重建旧表并重填配置），历史会话与消息保留。
- 升级代码后：`pnpm install --frozen-lockfile` → `pnpm --filter @omnilife/api exec prisma migrate deploy` → 重新构建并重启 API 与 Web。
- 备份与恢复见 §6.3。

### 6.3 备份与恢复

数据在哪里：

- **PostgreSQL 是运行时唯一事实源**：会话与消息、记忆（条目/文档/每日日记/知识库/用户画像）、助手与人格、技能、工具授权、MCP 服务配置、定时任务与执行记录、站内收件箱、任务运行记录、登录节流与账号都在数据库。
- **配置文件不在数据库内**：手动部署为 `apps/api/.env`（`DATABASE_URL`、`MODEL_*`、`ADMIN_*` 等）与 `apps/web/.env.local`；Docker Compose 部署为根目录 `.env`（`POSTGRES_PASSWORD`、`ADMIN_PASSWORD`、`MODEL_*` 等）。它们含模型 API Key 与数据库密码，需单独保存（权限 600、不进 git）；恢复数据库不会恢复 `.env`，`ADMIN_PASSWORD` 也不会覆盖库中已有账号。
- **应用内导出是内容级备份，不是整库备份**：记忆管理抽屉「导入导出」/`GET /api/memory/export` 导出记忆文档、每日日记、知识库页面、用户画像（可按[记忆系统设计](docs/设计/记忆系统设计.md)的导入接口恢复）；对话抽屉/`GET /api/conversations/export` 导出会话与消息（只读，无导入接口）。技能、工具授权、MCP 服务、定时任务、站内收件箱、任务运行记录、助手账号等**不在**这两份导出内，完整备份必须做数据库转储。
- 当前没有独立文件存储（技能附件只存相对路径清单），无需额外备份上传目录。

#### 备份（PostgreSQL 逻辑备份）

`pg_dump` 客户端版本应与服务端相同或更高（本项目服务端为 PostgreSQL 16+）。Docker Compose 部署直接用容器内客户端：

```bash
# 备份含个人数据与密码哈希，先建受限目录（权限 700）
mkdir -p backups && chmod 700 backups
docker compose exec -T db pg_dump -U omnilife -d omnilife -Fc > backups/omnilife-$(date +%F-%H%M).dump
# 校验归档可读（能列出目录即文件完整）
docker compose exec -T db pg_restore -l < backups/omnilife-$(date +%F-%H%M).dump | head
```

手动部署（本机或远程数据库，需本机安装 PostgreSQL 16+ 客户端）：

```bash
export DATABASE_URL='postgresql://user:password@host:5432/omnilife'   # 若含 Prisma 专用 ?schema=... 参数，先去掉查询串或改用 PG* 环境变量
mkdir -p backups && chmod 700 backups
pg_dump "$DATABASE_URL" -Fc -f backups/omnilife-$(date +%F-%H%M).dump
pg_restore -l backups/omnilife-$(date +%F-%H%M).dump | head
```

- 转储只含结构与数据，不含数据库角色与密码；恢复到新环境时使用新 `.env` 的 `POSTGRES_PASSWORD` 即可（恢复命令加 `--no-owner --no-privileges`）。
- 备份文件含全部记忆内容与账号密码哈希（argon2id），按敏感数据保管：加密或限制访问、异地保留至少一份、不提交 git。
- 建议每次升级/迁移前手动备份一次，并在日常使用中定期自动备份（如 cron / systemd timer 定时执行上面的 `pg_dump`，保留最近 N 份）；项目**没有内置定时备份、WAL 归档或时间点恢复（PITR）**，RPO 等于最近一次备份时间，需要更低 RPO 请自行启用 PostgreSQL 物理备份/WAL 归档。

#### 恢复（覆盖操作，不可撤销）

恢复前先确认备份文件完整并核对目标库；多实例共享同一数据库时先停所有 API 实例，避免写入。Docker Compose 部署：

```bash
# 1. 停止写入（API 启动时会自动执行迁移，先停掉）
docker compose stop api web
# 2. 重建空库并恢复（会清空当前数据；确认备份文件后再执行）
docker compose exec -T db psql -U omnilife -d postgres -c "DROP DATABASE IF EXISTS omnilife;" -c "CREATE DATABASE omnilife;"
docker compose exec -T db pg_restore -U omnilife -d omnilife --no-owner --no-privileges < backups/omnilife-YYYY-MM-DD-HHMM.dump
# 3. 启动（API 启动时自动补齐可能的后续迁移）
docker compose up -d api web
```

全新环境（无数据卷或刚建卷）恢复：先 `docker compose up -d db`（首次初始化会按 `POSTGRES_DB` 建库 `omnilife`），再执行第 2、3 步；若已有旧数据卷，按上面先停 API/Web 并重建空库。

手动部署：

```bash
# 停 API 与 Web；在目标实例新建空库并让 DATABASE_URL 指向它
pg_restore --no-owner --no-privileges -d "$DATABASE_URL" backups/omnilife-YYYY-MM-DD-HHMM.dump
pnpm --filter @omnilife/api exec prisma migrate deploy   # 无待应用迁移时输出 No pending migrations
pnpm --filter @omnilife/api build && pnpm --filter @omnilife/api start
pnpm --filter @omnilife/web build && pnpm --filter @omnilife/web start
```

恢复后核对：

- `curl http://127.0.0.1:3001/api/health` 返回 `{"status":"ok"}`；`curl http://127.0.0.1:3001/api/health/deep` 返回 200 且 `checks.database.status` 为 `ok`（503 表示数据库不可用）；用原账号密码登录（账号随库恢复，`ADMIN_PASSWORD` 不重置已有账号）。
- 抽查会话列表与历史消息、记忆管理抽屉（记忆条目/文档/每日日记/知识库/用户画像）、平台管理（助手/技能/工具授权/MCP 服务/定时任务）与站内收件箱。
- 可选 SQL 核对：`SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL;` 与 `SELECT count(*) FROM information_schema.tables WHERE table_schema='public';`。
- 定期在临时库或临时容器演练恢复（恢复后登录、读写一条测试会话再删除），确认备份文件真的可用；2027-01-01 已在临时 PostgreSQL 16 容器完成 `pg_dump -Fc` → `pg_restore` 演练（22 张表、15 条迁移、数据行一致）。

回滚与升级：

- 任何 `prisma migrate deploy`（含 `docker compose up -d --build` 触发的 API 启动迁移）前先备份；部分迁移不可回滚（如 D-031 删除旧 `ModelConfig` 表），回滚只能恢复备份。
- 恢复旧备份后启动新代码会自动应用后续迁移；跨版本降级需同时回退代码并恢复对应备份，不要让旧代码连新 schema 的库。

## 7. 测试与质量检查

- 快速门禁（无需数据库）：`node scripts/gate.mjs --quick`（文档检查、类型检查、单元测试）；全量门禁（需 PostgreSQL 测试库）：`node scripts/gate.mjs`。
- 单独运行：`pnpm --filter @omnilife/api test:unit`、`test:integration`、`pnpm --filter @omnilife/web test:unit`、`test:e2e`（自动构建并启动真实 API / Web 到随机端口）。
- 用例规模：API 单元 92（17 文件）、Web 单元 13（3 文件）、集成 29（`auth` 12 + `chat` 11 + `startup` 6）、E2E 1 套（J-001 登录与代理下 Origin 校验、J-002 环境变量模型配置、J-003/J-004 对话抽屉与流式回复）、浏览器级 E2E 1 套（`apps/web/test/browser-e2e.mjs`，真实 Chrome + CDP）。
- 测试库默认 `TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test`。集成测试会**重建 schema**，不要指向默认库 `omnilife`；可另建库后显式传入。
- E2E 注意：`test:e2e` 以随机 API 端口重新构建 Web（覆盖 `apps/web/.next`）；跑完后恢复正常启动前先 `pnpm --filter @omnilife/web build`（踩坑 #9）。
- 类型检查 `pnpm typecheck`；静态检查已接入 ESLint flat config（`pnpm -r lint`，D-033），是快速门禁的真实阶段。
- 共享包：根命令（`pnpm build` / `typecheck` / `test:unit`）与各包脚本都会先构建 `@omnilife/shared`（`packages/shared`）；直接运行包级命令无需手动预构建。
- 门禁报告写入 `.ai-eng/reports/`（已忽略）；Git 钩子（可选）：`node scripts/install-hooks.mjs` 安装 pre-commit（Markdown 新增审批）与 pre-push（快速门禁）。

## 8. 常见问题

| 现象 | 原因与处理 |
| --- | --- |
| 启动或迁移报 `Can't reach database server at ...:5432` | 默认库不可达：确认 Tailscale 在线、nucboxg3 的 PostgreSQL 运行、5432 可达；用 DBX 测试连接并核对 `DATABASE_URL` 主机与端口 |
| 启动报 `DATABASE_URL 缺失或格式非法` | `apps/api/.env` 未创建或不在包目录；用 `pnpm --filter @omnilife/api start` 启动（工作目录 `apps/api`），核对连接串格式 |
| 输出 `.env not found. Continuing without it.` | `--env-file-if-exists` 未找到 `.env` 的正常提示；若随后报缺失变量，创建并填写 `apps/api/.env` |
| 登录一直 401 | 核对用户名与密码；默认库已初始化，改 `ADMIN_USERNAME` / `ADMIN_PASSWORD` 不覆盖已有账号 |
| 登录或操作返回 403 `FORBIDDEN_ORIGIN` | 浏览器源（协议 + 主机 + 端口）与 `APP_ORIGIN` 不一致；`localhost` 与 `127.0.0.1` 不同源；代理部署按实际外部源配置 |
| 连续登录失败后 429 | 已触发登录节流，按 `Retry-After` 等待窗口过期；也可清空数据库 `LoginThrottle` 表对应来源行 |
| 登录成功但首页又跳回登录页 | 本地 http 未设 `COOKIE_SECURE=false`；或 `API_INTERNAL_URL` 错误、API 未启动；或构建后改过地址未重新 build |
| 经 Web 登录 500，日志 `Failed to proxy http://127.0.0.1:<随机端口>/api/auth/login ECONNREFUSED` | 刚跑过 E2E，Web 构建产物被临时测试端口覆盖；`pnpm --filter @omnilife/web build` 后重启 Web（踩坑 #9） |
| `pnpm dev:web` 后页面报 `Cannot find module './xxx.js'`（`webpack-runtime.js` 栈） | 之前 `next build` 或 E2E 留下生产产物；停进程后重跑 `pnpm dev:web`（自动清理），或删 `apps/web/.next` 再重启（踩坑 #10） |
| 登录后总回到 `/` 而非原目标路径 | `APP_ORIGIN` 缺失或不一致导致 `redirect` 校验拒绝；回跳只接受站内相对路径（`//`、绝对 URL、反斜杠或控制字符被拒） |
| 修改 `API_INTERNAL_URL` 不生效 | rewrite 目标在 `next build` 时固化，需重新 `pnpm --filter @omnilife/web build` |
| 端口被占用 | API 设 `API_PORT`，Web 用 `PORT=3100` 或 `next start -p 3100`；用 `lsof -iTCP:3000 -iTCP:3001 -sTCP:LISTEN -n -P` 检查 |
| `node: bad option: --env-file-if-exists` | Node 低于 22.9，升级 Node |
| `pnpm install` 提示 Prisma 引擎缺失或构建脚本被忽略 | pnpm 10 默认忽略构建脚本，根 `package.json` 的 `pnpm.onlyBuiltDependencies` 已放行；仍缺时重跑安装或 `pnpm --filter @omnilife/api exec prisma generate`（踩坑 #4） |
| Prisma 升级后安装失败或被本机安全软件拦截 | Prisma 固定 6.12.0；升级前评估 dotenv 相关依赖（踩坑 #6） |
| 集成测试“缺环境变量”用例本地失败 | 本机有 `apps/api/.env` 时 Prisma Client 导入会自动加载；仓库已适配（踩坑 #7），新增类似用例需显式传空串 |
| 启动报 `MODEL_* 缺失` 或 `MODEL_BASE_URL/MODEL_API_KEY/MODEL_NAME 格式非法` | 三项要么全空，要么齐全合法；补全或修正后重启 API（只报变量名，不回显取值） |
| 对话提示「模型服务尚未配置」（`MODEL_NOT_CONFIGURED`）或输入被禁用 | `MODEL_*` 三项全空；填好后重启 API |
| 访问旧模型配置页返回 404 | 模型配置已改为 API 环境变量（D-031），旧页面、接口与数据表已移除；改在 `apps/api/.env` 配置 `MODEL_*` 并重启 |
| 对话返回「模型服务返回错误（HTTP 401/404）」或「无法连接模型服务」 | 核对 `MODEL_BASE_URL`（通常以 `/v1` 结尾）、`MODEL_API_KEY`、`MODEL_NAME`，改后重启；服务端只报状态或通用原因，不回显 Key 与上游响应体 |
| 同一会话发消息返回 409 `GENERATION_IN_PROGRESS` | 上一条回复仍在生成；等待或点「停止生成」后再发，或换会话并行 |
| `pg_dump` / `pg_restore` 报版本不匹配或找不到命令 | 用与服务端同版本或更高的 PostgreSQL 客户端；Docker 部署改用 `docker compose exec -T db pg_dump ...` / `pg_restore ...`（容器内为 PostgreSQL 16） |
| `pg_dump` 报连接参数非法（如 `schema` 无效） | `DATABASE_URL` 含 Prisma 专用查询参数，先去掉查询串或改用 `PGHOST`/`PGPORT`/`PGUSER`/`PGPASSWORD`/`PGDATABASE` |
| 恢复后数据为空或登录 401 | 确认恢复到了 API 实际使用的库（`DATABASE_URL` 指向的库）、恢复命令带 `--no-owner --no-privileges` 且未在恢复中途报错；`ADMIN_PASSWORD` 不会覆盖库中已有账号，需用备份时的账号密码登录 |
| 接口返回 5xx 或需要排查某次请求 | 记下响应头 `X-Request-Id`，在 API 日志（stdout/stderr 的单行 JSON）中按该 `requestId` 搜索 `event: "http.error"` 记录；日志只含方法、路径（不含查询串）、状态、错误码与错误类型，不含请求体、Cookie、消息正文与密钥 |
| 判断数据库是否可用或容器为何不健康 | `curl http://127.0.0.1:3001/api/health/deep`：200 且 `checks.database.status` 为 `ok` 表示数据库可用，503 表示数据库不可达或 2 秒超时；`/api/health` 只表示进程存活；Docker Compose 的 API 容器健康检查使用深度接口 |

## 9. 目录速览

| 路径 | 内容 |
| --- | --- |
| `packages/shared` | `@omnilife/shared`：唯一一份 SSE 解析器（API 与 Web 共用） |
| `apps/api` | NestJS + Prisma API：认证、会话、DB 级登录节流（`LoginThrottle`）、Origin / 鉴权守卫、启动初始化、环境变量模型配置（D-031）、会话与消息、DB 级生成锁与 SSE、迁移 |
| `apps/web` | Next.js 前端：`/login`、`/`（右侧对话抽屉）、`/chat`（直达并自动展开）、`/api/*` 同源 rewrite |
| `Dockerfile` / `docker-compose.yml` / `.env.example` | 自托管编排（API / Web / PostgreSQL 16）与环境模板（§6） |
| `docs/交付` | 需求与交付批次记录（REQ / BUG / CR） |
| `docs/现状` | [技术现状](docs/现状/技术现状.md)、[旅程地图](docs/现状/旅程地图.md) |
| `docs/规则` | [需求交付流程规范](docs/规则/需求交付流程规范.md)、[审查清单](docs/规则/审查清单.md) |
| `docs/台账` | [决策台账](docs/台账/决策台账.md)、[术语表](docs/台账/术语表.md)、[踩坑台账](docs/台账/踩坑台账.md) |
| `scripts` | 门禁 `gate.mjs`、文档 / 审批 / 追溯 / 踩坑检查脚本、Git 钩子 |

## 10. 相关文档

- [README](README.md)｜[English README](README.en.md)｜[English Help](HELP.en.md)｜[AGENTS.md](AGENTS.md)
- [技术现状](docs/现状/技术现状.md)｜[踩坑台账](docs/台账/踩坑台账.md)｜[决策台账](docs/台账/决策台账.md)（D-020 本地配置、D-021 默认库、D-022~D-032 对话中心、D-033~D-036 质量缺口、D-037~D-040 架构加固；D-001/D-022/D-024/D-029/D-030 已替代）
- 需求与设计：[REQ-20261227-account-workspace](docs/交付/REQ-20261227-account-workspace.md)、[REQ-20261228-chat-hub](docs/交付/REQ-20261228-chat-hub.md)
- 变更记录：[CR-20261228-env-config](docs/交付/CR-20261228-env-config.md)、[CR-20261228-model-env-drawer](docs/交付/CR-20261228-model-env-drawer.md)、[CR-20261229-arch-hardening](docs/交付/CR-20261229-arch-hardening.md)、[CR-20261229-docs-condense](docs/交付/CR-20261229-docs-condense.md)
