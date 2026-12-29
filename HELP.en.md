# OmniLife AI User Guide

> A practical handbook for users and local developers: prerequisites, configuration, startup, daily use, testing and troubleshooting.
> Chinese version: [HELP.md](HELP.md) | Project overview: [README.en.md](README.en.md) | Contributor and AI-agent conventions: [AGENTS.md](AGENTS.md) (Chinese)

## 1. What this is / Current capabilities

OmniLife AI is a single-user, self-hosted personal AI hub (Stage 1 scope: [technical status](docs/现状/技术现状.md), Chinese). Both **domain 1 "Account & Personal Workspace"** and **domain 2 "AI Chat Center"** are implemented:

- Automatic admin bootstrap on an empty database, login / logout and session management (DB session table + HttpOnly cookie)
- Default-deny authentication guard with a public allowlist (login, logout, health)
- Login failure rate limiting, unified error responses, Origin / CSRF checks
- Web login page `/login` and personal workspace home `/`
- Model service configuration: set `MODEL_BASE_URL` / `MODEL_API_KEY` / `MODEL_NAME` in `apps/api/.env` (OpenAI-compatible); configure all three together or leave all three empty for "not configured"; the API key lives only in the environment — never stored in the database, echoed, or logged; restart the API after changing them
- Chat hub: the floating "对话中心" button on the right side of the page, the button in the top bar and the "01 对话中心" card on the home page open a right-side drawer (close via the close button / Esc / backdrop; background scroll is locked and keyboard focus stays inside); `/chat` remains a direct entry that opens the same drawer automatically; create / list / rename / delete conversations, SSE streaming replies (`delta`/`done`/`error`), persisted history, all data scoped to the personal workspace

Local development uses the PostgreSQL instance on nucboxg3 by default (see §3.2).

## 2. Requirements

| Component | Requirement | Notes |
| --- | --- | --- |
| Node.js | >= 22.9 | The API `start` script uses `node --env-file-if-exists` (declared via root `package.json` `engines`) |
| pnpm | 10 | Root `package.json` sets `packageManager` to `pnpm@10.0.0` |
| PostgreSQL | 16+ | The default database is the PostgreSQL 17.12 instance on nucboxg3 (§3.2); a local or Docker 16+ instance also works |
| Network (default DB) | Tailscale online | Reaching the default database requires access to port 5432 on nucboxg3 |
| Docker (optional) | — | Only for a self-provided local database or for self-hosted deployment via the root `Dockerfile` / `docker-compose.yml` (§6) |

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
  - `MODEL_BASE_URL`, `MODEL_API_KEY`, `MODEL_NAME`: optional, model service configuration (OpenAI-compatible). All three empty means "not configured" (the API still starts; sending a message returns `MODEL_NOT_CONFIGURED`); if any one is non-empty, all three must be present and valid or the API refuses to start (the error names the variable only and never echoes values). `MODEL_BASE_URL` is an `http(s)` absolute URL and may include a path prefix such as `/v1`; `MODEL_API_KEY` is 1–512 chars with no whitespace; `MODEL_NAME` is 1–128 chars; restart the API after changing them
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
5. Before chatting for the first time, set `MODEL_BASE_URL`, `MODEL_API_KEY` and `MODEL_NAME` in `apps/api/.env` and restart the API; with all three empty, the home page and the `/chat` drawer show "模型服务尚未配置" and disable the input and send button.
6. To chat, click the floating "对话中心" button on the right side of the page (or "对话中心" in the top bar, or the "01 对话中心" card) to slide out the chat drawer from the right (or visit `/chat` directly, which opens the same drawer): create conversations, send messages (Enter sends, Shift+Enter inserts a newline), watch streamed replies, stop generation, rename or delete conversations (deletion is permanent); conversations are ordered by most recent update. Closing the drawer while generating (close button / Esc / backdrop) acts as "stop generation": the non-empty generated part is kept and shown again when you reopen the drawer.

Session rules: absolute expiry 7 days, idle timeout 24 hours, sliding renewal throttled to one DB write per 5 minutes of activity; cookie name `omnilife_session` with `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` by default for production HTTPS (set `COOKIE_SECURE=false` for local http).

## 4. Configuration reference

### 4.1 API environment variables (`apps/api/.env`)

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DATABASE_URL` | Yes | — | PostgreSQL connection string (`postgresql://...`); the default local database is described in §3.2 |
| `APP_ORIGIN` | Yes | — | Public origin of the web app, `http(s)://host[:port]` only, no path, query or hash |
| `MODEL_BASE_URL` | All three together | Empty (not configured) | OpenAI-compatible base URL: `http(s)://` absolute URL, may include a path prefix (e.g. `/v1`), no query / hash / credentials, ≤2048 chars |
| `MODEL_API_KEY` | All three together | Empty (not configured) | Model service API key: 1–512 chars, no inner whitespace or control chars; environment only — never stored in the DB, echoed, or logged |
| `MODEL_NAME` | All three together | Empty (not configured) | Upstream model name: 1–128 chars, no control chars |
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
| `GET /api/chat/status` | Required | Returns `{ modelConfigured: boolean }` (whether the model service config is complete; never the base URL, model name or key) |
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
| 400 | `MODEL_NOT_CONFIGURED` | Model service is not configured (when sending a message; all `MODEL_*` variables are empty) |
| 401 | `INVALID_CREDENTIALS` | Wrong username or password (does not reveal whether the account exists) |
| 401 | `UNAUTHENTICATED` | Not signed in, or session invalid, expired or logged out |
| 403 | `FORBIDDEN_ORIGIN` | `Origin` of a state-changing request differs from `APP_ORIGIN` |
| 404 | `NOT_FOUND` | Unknown route, or conversation missing / not owned by the current workspace |
| 405 | `METHOD_NOT_ALLOWED` | Route exists but the method is not allowed (e.g. GET on `/api/auth/login`) |
| 409 | `GENERATION_IN_PROGRESS` | A generation is already running for this conversation; different conversations can run in parallel |
| 429 | `TOO_MANY_ATTEMPTS` | Too many failed logins from the same source; includes `Retry-After` (seconds) |
| 500 | `INTERNAL_ERROR` | Unexpected failure |

Streaming reply rules: the user message is persisted once validated; the assistant message is persisted in one write when the stream ends; on upstream failure, timeout (30 s to connect / first byte, 60 s idle) or client abort, any non-empty generated text is saved as the assistant message, and failures are reported as an `error` event with `UPSTREAM_ERROR` (never echoing the API key or raw upstream bodies); only one generation may run per conversation at a time (the lock is the DB column `Conversation.generatingAt`, renewed by a 30 s heartbeat, reclaimable after 120 s without renewal, and shared across instances using the same database); if the conversation is deleted mid-generation, the stream ends with an `error` event `NOT_FOUND`.

Security behaviour:

- Failed logins are counted per source IP (default window 15 minutes, max 10): the window starts at the first login attempt from that source (slot reservation; without concurrency this is the first failure); failures 1–10 return 401, later requests in the window return 429 with `Retry-After` without checking credentials; a successful login clears the counter; accounts are counted uniformly (no account enumeration); state lives in the `LoginThrottle` table (D-039), shared across instances using the same database, and expired rows are pruned on later login requests.
- State-changing requests (`POST/PUT/PATCH/DELETE`) that carry an `Origin` header must match `APP_ORIGIN` after normalization, otherwise 403; requests without `Origin` (non-browser clients) are allowed.
- Passwords are stored as argon2id hashes; the session token only lives in the cookie and the database stores just its SHA-256 hash; logs and responses never include passwords, tokens or full cookies.
- The model API key is read only from `apps/api/.env` and kept in process memory: never written to the database, never included in API responses, pages or logs; `GET /api/chat/status` returns only the `modelConfigured` boolean.

## 6. Deployment notes (self-hosted)

### 6.1 Docker Compose (recommended)

The repository root ships a multi-stage `Dockerfile` (`api` / `web` targets), `docker-compose.yml` (PostgreSQL 16 + API + web) and `.env.example` (D-040):

```bash
cp .env.example .env   # fill ADMIN_PASSWORD (required, 8-128 chars), POSTGRES_PASSWORD, and APP_ORIGIN / MODEL_* as needed
docker compose up -d --build
```

- The API container runs `prisma migrate deploy` before starting; the web container reaches the API via `API_INTERNAL_URL=http://api:3001` (the rewrite target is baked at image build time, and the same value is injected at runtime for server-side page requests; pitfall #21). Only the web service is published to the host (`WEB_PORT`, default 3000); the API is not exposed.
- `COOKIE_SECURE` defaults to `false` in compose so local http works; **production HTTPS deployments must set it to `true`** and set `APP_ORIGIN` to the public https origin (e.g. `https://life.example.com`).
- Data persists in the named volume `omnilife-pgdata`; after upgrading the code, rerun `docker compose up -d --build` — the API applies new migrations on startup.
- Behind a single trusted reverse proxy, set `TRUST_PROXY=true` to use the rightmost `X-Forwarded-For` entry as the rate-limit source; the default `TRUST_PROXY=false` uses the direct peer IP (through the web rewrite its source is the web server, making the rate limit global across clients — acceptable for a single-user setup).

### 6.2 Manual deployment (without containers)

- Use HTTPS in production, keep `COOKIE_SECURE=true` (default), and set `APP_ORIGIN` to the public https origin.
- Login throttle state lives in the `LoginThrottle` table (D-039), so counters are shared across instances using the same database; expired rows are pruned on later login requests.
- Model service configuration lives in `apps/api/.env` (all three together or all empty); restart the API after changing it, and keep the env file safe during upgrades or migrations (the key is never stored in the database).
- Upgrading from the earlier domain-2 version (model config moved to env vars, D-031): the old model-config page only shows a masked API key and cannot reveal the plaintext, so obtain (or confirm) the API key again from your model provider before upgrading; put the base URL, model name and key into `MODEL_BASE_URL` / `MODEL_NAME` / `MODEL_API_KEY` in `apps/api/.env` and verify them, back up the database, then run `prisma migrate deploy`; the migration drops the old `ModelConfig` table and **cannot be rolled back** (downgrading requires recreating the table and re-entering the config), while conversations and messages are kept.
- To upgrade: `pnpm install --frozen-lockfile` → `pnpm --filter @omnilife/api exec prisma migrate deploy` → rebuild and restart API and web.

## 7. Testing and quality gates

- Quick gate (no database needed): `node scripts/gate.mjs --quick` (doc checks, typecheck, unit tests)
- Full gate (needs the PostgreSQL test database): `node scripts/gate.mjs`
- Individual commands:
  - `pnpm --filter @omnilife/api test:unit`
  - `pnpm --filter @omnilife/api test:integration`
  - `pnpm --filter @omnilife/web test:unit`
  - `pnpm --filter @omnilife/web test:e2e` (builds both apps and starts real API / web servers on random ports)
- Current suite size: API unit 92 (17 files), Web unit 13 (3 files), integration 29 (`auth` 12 + `chat` 11 + `startup` 6), one E2E suite (login journey J-001 plus Origin checks through the proxy, J-002 env-based model config, and J-003/J-004 chat drawer with streaming replies), and one browser-level E2E suite (`apps/web/test/browser-e2e.mjs`, real Chrome + CDP).
- Test database: defaults to `TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test`. Integration tests **recreate the schema**, so never point `TEST_DATABASE_URL` at the default `omnilife` database. Create a separate database locally or on the default instance and pass it via `TEST_DATABASE_URL=...`.
- E2E note: `test:e2e` rebuilds the web app against a random API port and overwrites `apps/web/.next`; before starting the app normally again, run `pnpm --filter @omnilife/web build` (see pitfall #9 in the [pitfall ledger](docs/台账/踩坑台账.md)).
- Typecheck: `pnpm typecheck`; static analysis is wired in with ESLint flat config (`pnpm -r lint`, D-033) and runs as a real quick-gate stage.
- Shared package: root commands (`pnpm build` / `pnpm typecheck` / `pnpm test:unit`) and each package script build `@omnilife/shared` (`packages/shared`) first; no manual pre-build is needed when running package-level commands.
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
| 429 after several failed logins | Login rate limit reached; wait the number of seconds given in `Retry-After` for the window to expire, or delete the source row from the `LoginThrottle` table |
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
| Startup fails with `MODEL_* 缺失` or `MODEL_BASE_URL/MODEL_API_KEY/MODEL_NAME 格式非法` | Either leave all three empty (not configured) or set all three with valid formats, then restart the API (errors name the variable only and never echo values) |
| Chat shows "模型服务尚未配置" (`MODEL_NOT_CONFIGURED`) or the input is disabled | All three of `MODEL_BASE_URL` / `MODEL_API_KEY` / `MODEL_NAME` in `apps/api/.env` are empty; fill them in and restart the API |
| The old model-config page returns 404 | Model config now lives in API environment variables (D-031); the old page, endpoints and table were removed — set `MODEL_*` in `apps/api/.env` and restart the API |
| Chat returns "模型服务返回错误（HTTP 401/404）" or "无法连接模型服务" | Check `MODEL_BASE_URL` (usually ending in `/v1`), `MODEL_API_KEY` and `MODEL_NAME` in `apps/api/.env`, then restart the API; the server only reports the HTTP status or a generic reason, never the key or raw upstream body |
| Sending in the same conversation returns 409 `GENERATION_IN_PROGRESS` | A reply is still streaming for that conversation; wait or click "停止生成" before sending again, or use another conversation in parallel |

## 9. Repository layout

| Path | Contents |
| --- | --- |
| `packages/shared` | `@omnilife/shared` shared package: the single SSE parser used by both API and web |
| `apps/api` | NestJS + Prisma API: auth, sessions, DB-backed login throttle (`LoginThrottle`), Origin / auth guards, startup bootstrap, env-based model config (D-031), conversations & messages, DB-backed generation lock and SSE streaming, migrations |
| `apps/web` | Next.js frontend: `/login`, `/` (with the right-side chat drawer), `/chat` (chat hub direct entry opening the same drawer), and the same-origin `/api/*` rewrite to the API |
| `Dockerfile` / `docker-compose.yml` / `.env.example` | Self-hosted deployment stack (API / web / PostgreSQL 16) and environment template (§6) |
| `docs/交付` | Requirement and delivery batch records (REQ / BUG / CR) |
| `docs/现状` | [Technical status](docs/现状/技术现状.md), [journey map](docs/现状/旅程地图.md) |
| `docs/规则` | [Delivery process](docs/规则/需求交付流程规范.md), [review checklist](docs/规则/审查清单.md) |
| `docs/台账` | [Decision ledger](docs/台账/决策台账.md), [glossary](docs/台账/术语表.md), [pitfall ledger](docs/台账/踩坑台账.md) |
| `scripts` | Gate `gate.mjs`, doc / approval / trace / pitfall check scripts, Git hooks |

## 10. Related documents

- [README (Chinese)](README.md) | [English README](README.en.md) | [中文使用手册](HELP.md)
- [Technical status](docs/现状/技术现状.md)
- [Decision ledger](docs/台账/决策台账.md) (D-020 local config files, D-021 default database, D-022 ~ D-032 AI chat center, D-033 ~ D-036 quality gaps, D-037 ~ D-040 architecture hardening; D-001/D-022/D-024/D-029/D-030 are superseded)
- [Pitfall ledger](docs/台账/踩坑台账.md)
- [Account & personal workspace requirement and design (REQ-20261227-account-workspace)](docs/交付/REQ-20261227-account-workspace.md)
- [AI chat center requirement and design (REQ-20261228-chat-hub)](docs/交付/REQ-20261228-chat-hub.md)
- [Local startup configuration externalization (CR-20261228-env-config)](docs/交付/CR-20261228-env-config.md)
- [Model config via environment variables and chat drawer (CR-20261228-model-env-drawer)](docs/交付/CR-20261228-model-env-drawer.md)
- [Architecture hardening (CR-20261229-arch-hardening)](docs/交付/CR-20261229-arch-hardening.md)
- [AGENTS.md](AGENTS.md) (development and AI-agent conventions, Chinese)
