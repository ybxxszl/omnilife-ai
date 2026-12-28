# OmniLife AI User Guide

> A practical handbook for users and local developers: prerequisites, configuration, startup, daily use, testing and troubleshooting.
> Chinese version: [HELP.md](HELP.md) | Project overview: [README.en.md](README.en.md) | Contributor and AI-agent conventions: [AGENTS.md](AGENTS.md) (Chinese)

## 1. What this is / Current capabilities

OmniLife AI is a single-user, self-hosted personal AI hub (Stage 1 scope: [technical status](docs/现状/技术现状.md), Chinese). Both **domain 1 "Account & Personal Workspace"** and **domain 2 "AI Chat Center"** are implemented:

- Automatic admin bootstrap on an empty database, login / logout and session management (DB session table + HttpOnly cookie)
- Default-deny authentication guard with a public allowlist (login, logout, health)
- Login failure rate limiting, unified error responses, Origin / CSRF checks
- Web login page `/login` and personal workspace home `/`
- Model configuration `/model`: one OpenAI-compatible service per workspace (Base URL, API Key, model name); the API key is stored encrypted with AES-256-GCM, only a mask is shown, and "test connection" is available
- Chat hub `/chat`: create / list / rename / delete conversations, SSE streaming replies (`delta`/`done`/`error`), persisted history, all data scoped to the personal workspace

Local development uses the PostgreSQL instance on nucboxg3 by default (see §3.2).

## 2. Requirements

| Component | Requirement | Notes |
| --- | --- | --- |
| Node.js | >= 22.9 | The API `start` script uses `node --env-file-if-exists` (declared via root `package.json` `engines`) |
| pnpm | 10 | Root `package.json` sets `packageManager` to `pnpm@10.0.0` |
| PostgreSQL | 16+ | The default database is the PostgreSQL 17.12 instance on nucboxg3 (§3.2); a local or Docker 16+ instance also works |
| Network (default DB) | Tailscale online | Reaching the default database requires access to port 5432 on nucboxg3 |
| Docker (optional) | — | Only for running a self-provided local database; no Dockerfile / compose file yet |

## 3. First-time setup (local)

### 3.1 Install dependencies

From the repository root:

```bash
pnpm install --frozen-lockfile
```

### 3.2 Database (default database)

Local development uses the **PostgreSQL instance on nucboxg3** by default — no need to spin up a Docker database:

- PostgreSQL 17.12; database `omnilife`; role `ai` (superuser)
- Reached over the Tailscale network; the database exists, initial migrations have run, and the `admin` user plus "个人空间" workspace are already initialized
- The connection string lives only in your local `apps/api/.env` (`DATABASE_URL`, gitignored); the internal address and password are defined there
- Use the DBX connection "`wangjunyan-nucboxg3 - PostgreSQL`" to inspect tables and data (read-only queries; DBX MCP blocks high-risk DDL)
- Before starting, make sure Tailscale is online and port 5432 on nucboxg3 is reachable

Self-provided database (optional, if not using the default): start PostgreSQL 16+ and create the database, then point `DATABASE_URL` at it.

```bash
docker run -d --name omnilife-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16-alpine
docker exec omnilife-pg psql -U postgres -c "CREATE DATABASE omnilife;"
```

### 3.3 Prepare local configuration

```bash
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env.local
```

- `apps/api/.env`:
  - `DATABASE_URL`: for the default database use `postgresql://ai:<password>@<nucboxg3 tailscale address>:5432/omnilife` (see the existing local `.env` for actual values); for a self-provided database use your own string
  - `APP_ORIGIN`: public origin of the web app, e.g. `http://localhost:3000`
  - `ADMIN_USERNAME`, `ADMIN_PASSWORD`: only needed on **first start with an empty database** (password 8–128 chars, not all whitespace); the default database is already initialized, so changing them does not overwrite existing credentials
  - `MODEL_KEY_ENCRYPTION_KEY`: required master key for encrypting the stored model API key (base64-encoded 32 bytes, generate with `openssl rand -base64 32`); the API refuses to start if missing or invalid; after rotating it, saved API keys can no longer be decrypted — re-enter the key on `/model`
  - For local http development: `COOKIE_SECURE=false` (default `true`)
- `apps/web/.env.local`:
  - `APP_ORIGIN` must exactly match the API value and the origin in the browser address bar (scheme + host + port; `localhost` and `127.0.0.1` are different origins)
  - `API_INTERNAL_URL` points to the API (default `http://127.0.0.1:3001`)
- Real `.env` / `.env.local` files are gitignored — **never commit them**. Field documentation lives in [apps/api/.env.example](apps/api/.env.example) and [apps/web/.env.example](apps/web/.env.example).

### 3.4 Migrate, build and start

One-command start (recommended; one command per side, in two terminals):

```bash
pnpm dev:api   # check apps/api/.env -> apply migrations -> build and start the API (default 3001), prints health-check OK
pnpm dev:web   # check apps/web/.env.local -> start the web app with next dev (default 3000)
```

- Both commands first check that the env file exists and the port is free (if occupied they exit with an lsof hint); Ctrl+C stops the process.
- `pnpm dev:web` uses `next dev` (hot reload; the first visit to `/login` compiles for a few seconds); if it detects a production build marker (`apps/web/.next/BUILD_ID`, left by `next build` or E2E), it clears `.next` before starting so dev and build artifacts do not mix (pitfall #10). For a production-style `next build && next start`, use the manual steps below.

Manual steps:

```bash
# 1. Apply database migrations (reads apps/api/.env; the default database is migrated, a no-op prints "No pending migrations")
pnpm --filter @omnilife/api exec prisma migrate deploy

# 2. Build and start the API (default port 3001, reads apps/api/.env)
pnpm --filter @omnilife/api build
pnpm --filter @omnilife/api start

# 3. In another terminal: build and start the web app (default port 3000, reads apps/web/.env.local)
pnpm --filter @omnilife/web build
pnpm --filter @omnilife/web start
```

- On success the API logs `OmniLife API 已启动：端口 3001` (API started on port 3001). The first start on an empty database also logs `管理员初始化完成：已创建个人空间与管理员账号`.
- Health check:

  ```bash
  curl http://127.0.0.1:3001/api/health   # {"status":"ok"}
  ```

- Build before start; the API has no hot reload, so rebuild after code changes.
- The web app's `/api/*` rewrite target is fixed at build time: after changing `API_INTERNAL_URL`, run `pnpm --filter @omnilife/web build` again before starting. Rebuild the web app after running E2E tests as well (see §7, §8).
- Changing ports: set `API_PORT` for the API (in `apps/api/.env` or via the command line); for the web app use `PORT=3100 pnpm --filter @omnilife/web start` or `next start -p 3100` — do not put `PORT` into `apps/web/.env.local`.
- For frontend development use `pnpm dev:web` instead of building and starting the web app (it clears stale build output automatically); running `pnpm --filter @omnilife/web dev` directly skips that guard, so delete `apps/web/.next` first if you previously built or ran E2E.
- To stop: Ctrl+C in each terminal and confirm the ports are released with `lsof -iTCP:3000 -iTCP:3001 -sTCP:LISTEN -n -P`.

### 3.5 Sign in and use

1. Open `http://localhost:3000/`; unauthenticated visits redirect to `/login?redirect=%2F`.
2. Sign in with `ADMIN_USERNAME` and `ADMIN_PASSWORD` (the default database currently has user `admin`; its password is the `ADMIN_PASSWORD` used during the initial bootstrap).
3. After signing in you land on the personal workspace home showing your username and "个人空间"; use "退出登录" (log out) to sign out.
4. After logout, visiting `/` again returns to the login page; multiple concurrent sessions for the same account are allowed.
5. Before chatting for the first time, open `/model` and save a model configuration (Base URL, API Key and model name of any OpenAI-compatible service); "测试连接" (test connection) verifies reachability. After saving, only a mask such as `••••1234` is shown; leave the key field empty to keep the existing key.
6. Open `/chat` to use the chat hub: create conversations, send messages (Enter sends, Shift+Enter inserts a newline), watch streamed replies, stop generation, rename or delete conversations (deletion is permanent); conversations are ordered by most recent update.

Session rules: absolute expiry 7 days, idle timeout 24 hours, sliding renewal throttled to one DB write per 5 minutes of activity; cookie name `omnilife_session` with `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` by default for production HTTPS (set `COOKIE_SECURE=false` for local http).

## 4. Configuration reference

### 4.1 API environment variables (`apps/api/.env`)

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DATABASE_URL` | Yes | — | PostgreSQL connection string (`postgresql://...`); the default local database is described in §3.2 |
| `APP_ORIGIN` | Yes | — | Public origin of the web app, `http(s)://host[:port]` only, no path, query or hash |
| `MODEL_KEY_ENCRYPTION_KEY` | Yes | — | AES-256-GCM master key for stored model API keys: base64-encoded 32 bytes (`openssl rand -base64 32`); missing or invalid values abort startup without echoing the value |
| `ADMIN_USERNAME` | First start on empty DB | — | Initial admin username (1–64 chars, non-empty after trim, no control chars) |
| `ADMIN_PASSWORD` | First start on empty DB | — | Initial admin password (8–128 chars, not all whitespace); changing it later has no effect |
| `API_PORT` | No | `3001` | API listen port (positive integer) |
| `COOKIE_SECURE` | No | `true` | `true` / `false`; whether the session cookie carries `Secure`; set `false` only for local http development |
| `TRUST_PROXY` | No | `false` | `true` / `false`; when `true`, uses the rightmost `X-Forwarded-For` entry as client IP (single trusted proxy only) |
| `LOGIN_RATE_LIMIT_MAX` | No | `10` | Maximum failed logins per rate-limit window |
| `LOGIN_RATE_LIMIT_WINDOW_SEC` | No | `900` | Rate-limit window length in seconds |

### 4.2 Web environment variables (`apps/web/.env.local`)

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `APP_ORIGIN` | Yes (runtime) | — | Same value as the API's `APP_ORIGIN`; used to validate post-login redirect targets; missing or mismatched values make redirects fall back to `/` |
| `API_INTERNAL_URL` | No | `http://127.0.0.1:3001` | API address for server-side requests and the `/api/*` rewrite; the rewrite is fixed at build time, so rebuild after changes |

`PORT` is set by the start command or process environment (default 3000) and should not be placed in `.env.local`.

### 4.3 Precedence and notes

- Environment variables passed explicitly on the command line or process take precedence over same-named entries in `.env`.
- The API starts with `--env-file-if-exists=.env`: when no `.env` exists it prints `.env not found. Continuing without it.` and then fails with the usual missing-variable error and exit code 1.
- `prisma migrate deploy` reads `apps/api/.env`; any process that imports `@prisma/client` also loads that file automatically (keep this in mind when tracing configuration sources; see pitfall #7 in the [pitfall ledger](docs/台账/踩坑台账.md), Chinese).

## 5. API and error conventions (current version)

Public endpoints (no login required): `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/health`; all other endpoints require authentication.

| Method and path | Auth | Description |
| --- | --- | --- |
| `POST /api/auth/login` | Public | Body `{ username, password }`; 200 on success and sets the session cookie |
| `POST /api/auth/logout` | Public (idempotent) | 204 and clears the cookie; repeated calls also return 204 |
| `GET /api/auth/me` | Required | Returns `{ user, workspace }` |
| `GET /api/workspace/summary` | Required (placeholder) | Returns `{ workspace }`; only for route-level auth verification, carries no business logic |
| `GET /api/health` | Public | Returns `{ "status": "ok" }` |
| `GET /api/model-config` | Required | Returns `{ config: null }` or `{ config: { baseUrl, model, apiKeyMasked, updatedAt } }` (never the plaintext key) |
| `PUT /api/model-config` | Required | Body `{ baseUrl, apiKey?, model }`; omitting `apiKey` keeps the stored key when a config exists; omitting it on first save returns 400 |
| `DELETE /api/model-config` | Required | 204, idempotent; removes only the config, conversations and messages remain |
| `POST /api/model-config/test` | Required | Sends a minimal non-streaming request with the saved config; returns `{ ok: true, latencyMs }` or `{ ok: false, message }` |
| `GET /api/conversations` | Required | Returns `{ conversations }` ordered by `updatedAt` desc, current workspace only |
| `POST /api/conversations` | Required | Body `{ title? }` (1–100 chars, default "新会话"); 201 with `{ conversation }` |
| `GET /api/conversations/:id` | Required | Returns `{ conversation, messages }` (messages ascending); 404 if missing or owned by another workspace |
| `PATCH /api/conversations/:id` | Required | Body `{ title }`; returns `{ conversation }` |
| `DELETE /api/conversations/:id` | Required | 204, hard delete with cascaded messages; 404 if missing or owned by another workspace |
| `POST /api/conversations/:id/messages` | Required | Body `{ content }` (1–8000 chars); on success returns `text/event-stream` with `delta` (`{ text }`), `done` (`{ message, conversation }`) and `error` (`{ code, message }`) events; pre-stream failures use the normal JSON error body |

Errors share the shape `{ "code": "...", "message": "..." }`:

| HTTP | code | When |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | Missing/invalid/oversized fields, malformed JSON, payload too large, etc. (framework-level 400/413/415/431 are normalized to 400 `VALIDATION_ERROR`) |
| 400 | `MODEL_NOT_CONFIGURED` | No model config saved yet (when sending a message or testing the connection) |
| 400 | `MODEL_CONFIG_UNREADABLE` | The stored API key cannot be decrypted (usually after rotating `MODEL_KEY_ENCRYPTION_KEY`); re-enter the key |
| 401 | `INVALID_CREDENTIALS` | Wrong username or password (does not reveal whether the account exists) |
| 401 | `UNAUTHENTICATED` | Not signed in, or session invalid, expired or logged out |
| 403 | `FORBIDDEN_ORIGIN` | `Origin` of a state-changing request differs from `APP_ORIGIN` |
| 404 | `NOT_FOUND` | Unknown route, or conversation missing / not owned by the current workspace |
| 405 | `METHOD_NOT_ALLOWED` | Route exists but the method is not allowed (e.g. GET on `/api/auth/login`) |
| 409 | `GENERATION_IN_PROGRESS` | A generation is already running for this conversation; different conversations can run in parallel |
| 429 | `TOO_MANY_ATTEMPTS` | Too many failed logins from the same source; includes `Retry-After` (seconds) |
| 500 | `INTERNAL_ERROR` | Unexpected failure |

Streaming reply rules: the user message is persisted once validated; the assistant message is persisted in one write when the stream ends; on upstream failure, timeout (30 s to connect / first byte, 60 s idle) or client abort, any non-empty generated text is saved as the assistant message, and failures are reported as an `error` event with `UPSTREAM_ERROR` (never echoing the API key or raw upstream bodies); only one generation may run per conversation at a time.

Security behaviour:

- Failed logins are counted per source IP (default window 15 minutes, max 10): the window starts at the first login attempt from that source (slot reservation; without concurrency this is the first failure); failures 1–10 return 401, later requests in the window return 429 with `Retry-After` without checking credentials; a successful login clears the counter; accounts are counted uniformly (no account enumeration); counters live in single-instance memory and reset on restart.
- State-changing requests (`POST/PUT/PATCH/DELETE`) that carry an `Origin` header must match `APP_ORIGIN` after normalization, otherwise 403; requests without `Origin` (non-browser clients) are allowed.
- Passwords are stored as argon2id hashes; the session token only lives in the cookie and the database stores just its SHA-256 hash; logs and responses never include passwords, tokens or full cookies.
- The model API key is encrypted with `MODEL_KEY_ENCRYPTION_KEY` using AES-256-GCM (random IV per entry, ciphertext prefixed with `v1:`); APIs and pages only ever return a mask, and the plaintext is decrypted in memory only when calling the upstream service — never logged.

## 6. Deployment notes (self-hosted)

The repository does not ship a Dockerfile or compose file yet (planned for a deployment batch); deploy manually following these rules:

- Use HTTPS in production, keep `COOKIE_SECURE=true` (default), and set `APP_ORIGIN` to the public https origin (e.g. `https://life.example.com`).
- Behind a single trusted reverse proxy you may set `TRUST_PROXY=true` to use the rightmost `X-Forwarded-For` entry for rate-limiting; with the default `TRUST_PROXY=false` only the direct peer IP is used (through the web rewrite its source is the web server, making the rate limit global across clients — acceptable for a single-user setup).
- Login rate limiting is in-process memory; it resets on restart and is independent per instance. The current design targets a single instance.
- Keep `MODEL_KEY_ENCRYPTION_KEY` backed up together with the database and stable over time: rotating it makes previously saved model API keys undecryptable and they must be re-entered on `/model` (the UI reports `MODEL_CONFIG_UNREADABLE`).
- To upgrade: `pnpm install --frozen-lockfile` → `pnpm --filter @omnilife/api exec prisma migrate deploy` → rebuild and restart API and web.

## 7. Testing and quality gates

- Quick gate (no database needed): `node scripts/gate.mjs --quick` (doc checks, typecheck, unit tests)
- Full gate (needs the PostgreSQL test database): `node scripts/gate.mjs`
- Individual commands:
  - `pnpm --filter @omnilife/api test:unit`
  - `pnpm --filter @omnilife/api test:integration`
  - `pnpm --filter @omnilife/web test:unit`
  - `pnpm --filter @omnilife/web test:e2e` (builds both apps and starts real API / web servers on random ports)
- Current suite size: API unit 88 (17 files), Web unit 7 (2 files), integration 24 (`auth` 10 + `chat` 9 + `startup` 5), and one E2E suite (login journey J-001 plus Origin checks through the proxy, J-002 model config, and J-003 streaming chat with page rendering).
- Test database: defaults to `TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test`. Integration tests **recreate the schema**, so never point `TEST_DATABASE_URL` at the default `omnilife` database. Create a separate database locally or on the default instance and pass it via `TEST_DATABASE_URL=...`.
- E2E note: `test:e2e` rebuilds the web app against a random API port and overwrites `apps/web/.next`; before starting the app normally again, run `pnpm --filter @omnilife/web build` (see pitfall #9 in the [pitfall ledger](docs/台账/踩坑台账.md)).
- Typecheck: `pnpm typecheck`; lint is not wired up yet (gate reports it as an explicit SKIP).
- Gate reports are written to `.ai-eng/reports/` (gitignored).
- Optional Git hooks: `node scripts/install-hooks.mjs` installs pre-commit (Markdown addition approval) and pre-push (quick gate).

## 8. Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| Startup or migration fails with `Can't reach database server at ...:5432` | The default database is unreachable: check that Tailscale is online, the PostgreSQL instance on nucboxg3 is running, and port 5432 is reachable; test the DBX connection "wangjunyan-nucboxg3 - PostgreSQL" and verify the host/port in `DATABASE_URL` in `apps/api/.env` |
| Startup fails with `DATABASE_URL 缺失或格式非法` | `apps/api/.env` is missing or not in the package directory; start via `pnpm --filter @omnilife/api start` (working directory is `apps/api`) and verify the connection-string format |
| Output `.env not found. Continuing without it.` | Normal hint from `--env-file-if-exists` when no `.env` exists; if a missing-variable error follows, create and fill `apps/api/.env` |
| Login always returns 401 | Check username and password; the default database is already initialized, so changing `ADMIN_USERNAME` / `ADMIN_PASSWORD` does not overwrite existing credentials |
| 403 `FORBIDDEN_ORIGIN` on login or actions | The origin in the browser (scheme + host + port) differs from `APP_ORIGIN`; `localhost` and `127.0.0.1` are different origins; behind a proxy configure the actual external origin |
| 429 after several failed logins | Login rate limit reached; wait the number of seconds given in `Retry-After`; restarting the API resets the in-memory counter |
| Login succeeds but the home page bounces back to login | For local http, `COOKIE_SECURE=false` is missing; or `API_INTERNAL_URL` is wrong, the API is down, or the address changed after the last build |
| Login through the web app returns 500 and logs `Failed to proxy http://127.0.0.1:<random port>/api/auth/login ECONNREFUSED` | An E2E run just overwrote the web build with a temporary test port; run `pnpm --filter @omnilife/web build` and restart the web app (pitfall #9 in the [pitfall ledger](docs/台账/踩坑台账.md)) |
| After `pnpm dev:web`, a page throws `Cannot find module './xxx.js'` (stack through `webpack-runtime.js`) | A previous `next build` or E2E left production artifacts in `.next` and dev started on the mixed output; stop the process and rerun `pnpm dev:web` (it clears stale output automatically), or delete `apps/web/.next` manually and restart (pitfall #10 in the [pitfall ledger](docs/台账/踩坑台账.md)) |
| After login you always land on `/` instead of the requested page | `APP_ORIGIN` is missing or mismatched so the `redirect` check rejects the target; only same-site relative paths are accepted (`//`, absolute URLs, backslashes and control characters are rejected) |
| Changing `API_INTERNAL_URL` has no effect | The rewrite target is fixed at `next build` time; rebuild with `pnpm --filter @omnilife/web build` |
| Port already in use | Set `API_PORT` for the API; use `PORT=3100` or `next start -p 3100` for the web app; inspect with `lsof -iTCP:3000 -iTCP:3001 -sTCP:LISTEN -n -P` |
| `node: bad option: --env-file-if-exists` | Node is older than 22.9; upgrade Node |
| `pnpm install` warns about missing Prisma engines or ignored build scripts | pnpm 10 ignores dependency build scripts by default; the repo allowlists them via `pnpm.onlyBuiltDependencies` in the root `package.json`. If engines are still missing, reinstall or run `pnpm --filter @omnilife/api exec prisma generate` (pitfall #4 in the [pitfall ledger](docs/台账/踩坑台账.md)) |
| Prisma upgrade breaks install or gets blocked by local security software | Prisma is pinned to 6.12.0; evaluate dotenv-related dependencies before upgrading (pitfall #6 in the [pitfall ledger](docs/台账/踩坑台账.md)) |
| The "missing environment variable" integration test fails locally | When `apps/api/.env` exists, Prisma Client loads it automatically on import; the repo adapts to this (pitfall #7 in the [pitfall ledger](docs/台账/踩坑台账.md)). Pass explicit empty strings in similar new tests |
| Startup fails with `MODEL_KEY_ENCRYPTION_KEY 缺失` or `必须为 base64 编码的 32 字节密钥` | Generate a key with `openssl rand -base64 32` and put it in `apps/api/.env`; the API refuses to start when it is missing or malformed |
| Test connection or sending returns `模型配置无法解密` (`MODEL_CONFIG_UNREADABLE`) | `MODEL_KEY_ENCRYPTION_KEY` was rotated so old ciphertext cannot be decrypted; open `/model` and save the API key again |
| Chat returns "模型服务返回错误（HTTP 401/404）" or "无法连接模型服务" | Check the Base URL (usually ending in `/v1`), API key and model name on `/model`, and use "测试连接" first; the server only reports the HTTP status or a generic reason, never the key or raw upstream body |
| Sending in the same conversation returns 409 `GENERATION_IN_PROGRESS` | A reply is still streaming for that conversation; wait or click "停止生成" before sending again, or use another conversation in parallel |

## 9. Repository layout

| Path | Contents |
| --- | --- |
| `apps/api` | NestJS + Prisma API: auth, sessions, rate limiting, Origin / auth guards, startup bootstrap, model config (key encryption), conversations & messages, SSE streaming, migrations |
| `apps/web` | Next.js frontend: `/login`, `/`, `/chat` (chat hub), `/model` (model config), and the same-origin `/api/*` rewrite to the API |
| `docs/交付` | Requirement and delivery batch records (REQ / BUG / CR) |
| `docs/现状` | [Technical status](docs/现状/技术现状.md), [journey map](docs/现状/旅程地图.md) |
| `docs/规则` | [Delivery process](docs/规则/需求交付流程规范.md), [review checklist](docs/规则/审查清单.md) |
| `docs/台账` | [Decision ledger](docs/台账/决策台账.md), [glossary](docs/台账/术语表.md), [pitfall ledger](docs/台账/踩坑台账.md) |
| `scripts` | Gate `gate.mjs`, doc / approval / trace / pitfall check scripts, Git hooks |

## 10. Related documents

- [README (Chinese)](README.md) | [English README](README.en.md) | [中文使用手册](HELP.md)
- [Technical status](docs/现状/技术现状.md)
- [Decision ledger](docs/台账/决策台账.md) (D-020 local config files, D-021 default database, D-022 ~ D-030 AI chat center)
- [Pitfall ledger](docs/台账/踩坑台账.md)
- [Account & personal workspace requirement and design (REQ-20261227-account-workspace)](docs/交付/REQ-20261227-account-workspace.md)
- [AI chat center requirement and design (REQ-20261228-chat-hub)](docs/交付/REQ-20261228-chat-hub.md)
- [Local startup configuration externalization (CR-20261228-env-config)](docs/交付/CR-20261228-env-config.md)
- [AGENTS.md](AGENTS.md) (development and AI-agent conventions, Chinese)
