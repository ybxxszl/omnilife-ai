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

公开接口（无需登录）：`POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/health`；其余默认要求登录。

| 方法与路径 | 鉴权 | 说明 |
| --- | --- | --- |
| `POST /api/auth/login` | 公开 | 体 `{ username, password }`；200 并 `Set-Cookie` 写入会话 |
| `POST /api/auth/logout` | 公开（幂等） | 204 并清 Cookie，重复调用仍 204 |
| `GET /api/auth/me` | 需登录 | 返回 `{ user, workspace }` |
| `GET /api/workspace/summary` | 需登录（占位） | 返回 `{ workspace }`，仅路由级鉴权验证 |
| `GET /api/health` | 公开 | 返回 `{ "status": "ok" }` |
| `GET /api/chat/status` | 需登录 | 返回 `{ modelConfigured: boolean }`（仅表示配置是否齐全，不含 Base URL / 模型名 / Key） |
| `GET /api/conversations` | 需登录 | 返回 `{ conversations }`，按 `updatedAt` 降序，仅当前空间 |
| `POST /api/conversations` | 需登录 | 体 `{ title? }`（1–100 字符，缺省「新会话」）；201 返回 `{ conversation }` |
| `GET /api/conversations/:id` | 需登录 | 返回 `{ conversation, messages }`（消息升序）；不存在或非本空间 404 |
| `PATCH /api/conversations/:id` | 需登录 | 体 `{ title }`；返回 `{ conversation }` |
| `DELETE /api/conversations/:id` | 需登录 | 204，硬删除并级联删消息；不存在或非本空间 404 |
| `POST /api/conversations/:id/messages` | 需登录 | 体 `{ content }`（1–8000 字符）；成功返回 `text/event-stream`，事件 `delta`（`{ text }`）、`done`（`{ message, conversation }`）、`error`（`{ code, message }`）；建流前错误为普通 JSON |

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

- API 容器启动先 `prisma migrate deploy` 再启动；Web 容器仅通过 `API_INTERNAL_URL=http://api:3001` 访问 API（rewrite 目标构建期固化，服务端页面请求运行期同值注入；踩坑台账 #21）；仅 Web 映射到宿主机（`WEB_PORT`，默认 3000），API 不对外暴露。
- `COOKIE_SECURE` 在 compose 中默认 `false` 以适配本地 http；**生产 HTTPS 必须设为 `true`**，并把 `APP_ORIGIN` 设为公网 https 源（如 `https://life.example.com`）。
- 数据持久化在命名卷 `omnilife-pgdata`；升级后重跑 `docker compose up -d --build`，API 启动自动应用新迁移。
- 登录节流需真实客户端 IP 时，在单层可信反代后设 `TRUST_PROXY=true`（取 `X-Forwarded-For` 最右项）；默认 `false` 仅取直连 IP（经 Web rewrite 时来源为 Web 服务地址，节流为全局计数，单用户场景可接受）。

### 6.2 手动部署（不使用容器）

- 生产用 HTTPS，保持 `COOKIE_SECURE=true`（默认），`APP_ORIGIN` 填公网 https 源。
- 登录节流状态存 `LoginThrottle` 表（D-039），多实例共享同一数据库时计数互通；过期行在后续登录请求中顺带清理。
- 模型配置写在 `apps/api/.env`（三项同配或全空），改后重启 API；升级或迁移时连同 env 文件妥善保存（Key 不入库）。
- 从域二旧版本升级（D-031）：旧模型配置页只显示 API Key 掩码、无法回看明文，升级前向模型服务商重新获取（或确认）API Key；把 Base URL、模型名与 Key 写入 `MODEL_BASE_URL` / `MODEL_NAME` / `MODEL_API_KEY` 并确认无误，备份数据库后再 `prisma migrate deploy`；该迁移删除旧 `ModelConfig` 表且**不可回滚**（降级需自行重建旧表并重填配置），历史会话与消息保留。
- 升级代码后：`pnpm install --frozen-lockfile` → `pnpm --filter @omnilife/api exec prisma migrate deploy` → 重新构建并重启 API 与 Web。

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
