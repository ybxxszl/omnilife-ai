# OmniLife AI User Guide

> For users and local developers: prerequisites, configuration, startup, daily use, testing and troubleshooting. Chinese: [HELP.md](HELP.md) | Overview: [README.en.md](README.en.md) | Agent conventions: [AGENTS.md](AGENTS.md) (Chinese)

## 1. What this is / Current capabilities

A single-user, self-hosted personal AI hub (Stage 1 scope: [technical status](docs/现状/技术现状.md), Chinese). Both **domain 1 "Account & Personal Workspace"** and **domain 2 "AI Chat Center"** are implemented:

- Admin bootstrap on an empty DB; DB sessions + HttpOnly cookie login/logout; default-deny auth guard with public allowlist (login, logout, health)
- Login failure rate limiting, unified error responses, Origin / CSRF checks; web `/login` and workspace home `/`
- Model config in `apps/api/.env`: `MODEL_BASE_URL` / `MODEL_API_KEY` / `MODEL_NAME` (OpenAI-compatible; all three or all empty); key lives only in env — never stored in the DB, echoed or logged; restart the API after changes
- Chat hub: floating "对话中心" button, top-bar button and "01 对话中心" card open the right-side drawer (close button / Esc / backdrop; background scroll locked, focus trapped); `/chat` opens the same drawer directly; create / list / rename / delete conversations, SSE replies (`delta`/`done`/`error`), persisted history, data scoped to the workspace

Local development uses PostgreSQL on nucboxg3 by default (§3.2).

## 2. Requirements

| Component | Requirement | Notes |
| --- | --- | --- |
| Node.js | >= 22.9 | API `start` uses `node --env-file-if-exists` (root `engines`) |
| pnpm | 10 | `packageManager` is `pnpm@10.0.0` |
| PostgreSQL | 16+ | Default DB is PostgreSQL 17.12 on nucboxg3 (§3.2); a local or Docker 16+ instance also works |
| Network (default DB) | Tailscale online | Must reach port 5432 on nucboxg3 |
| Docker (optional) | — | Self-provided DB or root `Dockerfile` / `docker-compose.yml` deployment (§6) |

## 3. First-time setup (local)

### 3.1 Install dependencies

```bash
pnpm install --frozen-lockfile
```

### 3.2 Database (default database)

- PostgreSQL 17.12 on nucboxg3 (Tailscale); database `omnilife`, role `ai` (superuser); DB created, migrations applied, `admin` user and "个人空间" initialized
- Connection string lives only in `apps/api/.env` (`DATABASE_URL`, gitignored; address and password defined there)
- Inspect tables via DBX "`wangjunyan-nucboxg3 - PostgreSQL`" (read-only; DBX MCP blocks high-risk DDL)
- Before starting, ensure Tailscale is online and nucboxg3:5432 is reachable

Self-provided DB: start PostgreSQL 16+, create the DB, then point `DATABASE_URL` at it:

```bash
docker run -d --name omnilife-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16-alpine
docker exec omnilife-pg psql -U postgres -c "CREATE DATABASE omnilife;"
```

### 3.3 Prepare local configuration

```bash
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env.local
```

- `apps/api/.env`: `DATABASE_URL` (default DB connection string, actual value in your existing `.env`), `APP_ORIGIN` (web origin, e.g. `http://localhost:3000`); first start on an empty DB also needs `ADMIN_USERNAME` / `ADMIN_PASSWORD` (the default DB is initialized; changing them does not overwrite existing credentials); optional `MODEL_BASE_URL` / `MODEL_API_KEY` / `MODEL_NAME` (all empty = not configured; if any is non-empty all three must be valid or startup fails, errors name the variable only); set `COOKIE_SECURE=false` for local http. Field constraints in §4.1.
- `apps/web/.env.local`: `APP_ORIGIN` matches the API and the browser origin (scheme + host + port; `localhost` and `127.0.0.1` differ); `API_INTERNAL_URL` points to the API (default `http://127.0.0.1:3001`).
- Real `.env` / `.env.local` files are gitignored — **never commit them**; field docs in `apps/api/.env.example` and `apps/web/.env.example`.

### 3.4 Migrate, build and start

One-command start (recommended; one command per terminal):

```bash
pnpm dev:api   # check apps/api/.env -> apply migrations -> build and start API (default 3001), prints health-check OK
pnpm dev:web   # check apps/web/.env.local -> start web with next dev (default 3000)
```

- Both commands check the env file exists and the port is free (otherwise exit with an lsof hint); Ctrl+C stops.
- `pnpm dev:web` uses `next dev` (hot reload; first visit to `/login` compiles for a few seconds); if a production build marker exists (`apps/web/.next/BUILD_ID`, from `next build` or E2E), it clears `.next` first so dev/build artifacts do not mix (pitfall #10). Use the manual steps for a production-style run.

Manual steps:

```bash
# 1. Apply migrations (reads apps/api/.env; default DB is migrated, a no-op prints "No pending migrations")
pnpm --filter @omnilife/api exec prisma migrate deploy

# 2. Build and start the API (default 3001, reads apps/api/.env)
pnpm --filter @omnilife/api build
pnpm --filter @omnilife/api start

# 3. Another terminal: build and start the web app (default 3000, reads apps/web/.env.local)
pnpm --filter @omnilife/web build
pnpm --filter @omnilife/web start
```

- On success the API logs `OmniLife API 已启动：端口 3001`; a first start on an empty DB also logs `管理员初始化完成：已创建个人空间与管理员账号`.
- Health check: `curl http://127.0.0.1:3001/api/health` → `{"status":"ok"}`.
- Build before start; the API has no hot reload, rebuild after code changes.
- The web `/api/*` rewrite target is fixed at build time: rebuild with `pnpm --filter @omnilife/web build` after changing `API_INTERNAL_URL` or running E2E (§7, §8).
- Ports: `API_PORT` for the API (in `apps/api/.env` or CLI); web `PORT=3100 pnpm --filter @omnilife/web start` or `next start -p 3100` — do not put `PORT` in `apps/web/.env.local`.
- For frontend development use `pnpm dev:web` instead of build + start (clears stale output); `pnpm --filter @omnilife/web dev` skips that guard, so delete `apps/web/.next` first if you built or ran E2E before.
- Stop: Ctrl+C in each terminal; confirm ports are released: `lsof -iTCP:3000 -iTCP:3001 -sTCP:LISTEN -n -P`.

### 3.5 Sign in and use

1. Open `http://localhost:3000/`; unauthenticated visits redirect to `/login?redirect=%2F`.
2. Sign in with `ADMIN_USERNAME` / `ADMIN_PASSWORD` (default DB user `admin`, password set at initial bootstrap); you land on the workspace home with "退出登录"; after logout `/` returns to login; multiple concurrent sessions per account are allowed.
3. Before chatting, set `MODEL_*` in `apps/api/.env` and restart the API; with all three empty the home page and `/chat` drawer show "模型服务尚未配置" and disable input and send.
4. Chat: click the floating "对话中心" button (or top-bar "对话中心", or the "01 对话中心" card) to slide out the right-side drawer (or visit `/chat` directly); create conversations, send messages (Enter sends, Shift+Enter newline), watch streamed replies, stop generation, rename or delete (permanent); list ordered by most recent update. Closing the drawer while generating (button / Esc / backdrop) acts as stop generation: non-empty generated text is kept and shown when reopening.

Session rules: absolute expiry 7 days, idle timeout 24 hours, sliding renewal throttled to one DB write per 5 minutes of activity; cookie `omnilife_session`, `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` by default for production HTTPS (set `COOKIE_SECURE=false` for local http).

## 4. Configuration reference

### 4.1 API environment variables (`apps/api/.env`)

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DATABASE_URL` | Yes | — | PostgreSQL connection string (`postgresql://...`); default DB in §3.2 |
| `APP_ORIGIN` | Yes | — | Web origin, `http(s)://host[:port]` only, no path, query or hash |
| `MODEL_BASE_URL` | All three together | Empty | OpenAI-compatible base URL: `http(s)://` absolute, may include a path prefix (e.g. `/v1`), no query / hash / credentials, ≤2048 chars |
| `MODEL_API_KEY` | All three together | Empty | API key: 1–512 chars, no whitespace or control chars; env only — never stored, echoed or logged |
| `MODEL_NAME` | All three together | Empty | Upstream model name: 1–128 chars, no control chars |
| `ADMIN_USERNAME` | First start on empty DB | — | Initial admin username (1–64 chars, non-empty after trim, no control chars) |
| `ADMIN_PASSWORD` | First start on empty DB | — | Initial admin password (8–128 chars, not all whitespace); changing later has no effect |
| `API_PORT` | No | `3001` | API listen port (positive integer) |
| `COOKIE_SECURE` | No | `true` | `true` / `false`; whether the session cookie carries `Secure`; `false` only for local http |
| `TRUST_PROXY` | No | `false` | `true` / `false`; when `true`, uses the rightmost `X-Forwarded-For` entry as client IP (single trusted proxy only) |
| `LOGIN_RATE_LIMIT_MAX` | No | `10` | Max failed logins per rate-limit window |
| `LOGIN_RATE_LIMIT_WINDOW_SEC` | No | `900` | Rate-limit window in seconds |

### 4.2 Web environment variables (`apps/web/.env.local`)

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `APP_ORIGIN` | Yes (runtime) | — | Same as the API's `APP_ORIGIN`; validates post-login redirects; missing or mismatched values fall back to `/` |
| `API_INTERNAL_URL` | No | `http://127.0.0.1:3001` | API address for server-side requests and the `/api/*` rewrite; fixed at build time, rebuild after changes |

`PORT` is set by the start command or process env (default 3000); do not put it in `.env.local`.

### 4.3 Precedence and notes

- Explicit env vars on the command line or process override same-named `.env` entries.
- The API uses `--env-file-if-exists=.env`: without `.env` it prints `.env not found. Continuing without it.` then fails with the missing-variable error (exit code 1).
- `prisma migrate deploy` reads `apps/api/.env`; any process importing `@prisma/client` also loads it automatically (see pitfall #7 in the [pitfall ledger](docs/台账/踩坑台账.md)).

## 5. API and error conventions

Public endpoints (no login): `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/health`, `GET /api/health/deep`; all others require login.

| Method and path | Auth | Description |
| --- | --- | --- |
| `POST /api/auth/login` | Public | Body `{ username, password }`; 200 and sets the session cookie |
| `POST /api/auth/logout` | Public (idempotent) | 204 and clears the cookie; repeated calls also 204 |
| `GET /api/auth/me` | Required | Returns `{ user, workspace }` |
| `GET /api/workspace/summary` | Required (placeholder) | Returns `{ workspace }`; route-level auth verification only |
| `GET /api/health` | Public | Returns `{ "status": "ok" }` |
| `GET /api/health/deep` | Public | Deep health check: database `SELECT 1` (2s timeout); 200 `{ status: "ok", checks: { database: { status: "ok", latencyMs } }, time }` when healthy, 503 with `status: "error"` on failure or timeout |
| `GET /api/chat/status` | Required | Returns `{ modelConfigured: boolean }` (config completeness only; never base URL, model name or key) |
| `GET /api/conversations` | Required | Returns `{ conversations }` ordered by `updatedAt` desc, current workspace only |
| `POST /api/conversations` | Required | Body `{ title? }` (1–100 chars, default "新会话"); 201 with `{ conversation }` |
| `GET /api/conversations/:id` | Required | Returns `{ conversation, messages }` (ascending); 404 if missing or other workspace |
| `PATCH /api/conversations/:id` | Required | Body `{ title }`; returns `{ conversation }` |
| `DELETE /api/conversations/:id` | Required | 204, hard delete with cascaded messages; 404 if missing or other workspace |
| `POST /api/conversations/:id/messages` | Required | Body `{ content }` (1–8000 chars); returns `text/event-stream` with `delta` (`{ text }`), `done` (`{ message, conversation }`), `error` (`{ code, message }`); pre-stream failures use the normal JSON error body |

Every response carries an `X-Request-Id` header: a valid inbound value (8–64 chars of letters, digits and `._-`) is reused, otherwise a UUID is generated. Server error logs are single-line JSON (`time`, `level`, `event`, `requestId`, `message`, plus method, path, status, error code and error type) and never contain request bodies, query strings, cookies, message content or keys; search the API logs by the request ID from the response header when troubleshooting.

Errors share the shape `{ "code": "...", "message": "..." }`:

| HTTP | code | When |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | Missing/invalid/oversized fields, malformed JSON, payload too large, etc. (framework 400/413/415/431 normalized to 400) |
| 400 | `MODEL_NOT_CONFIGURED` | Model service not configured (sending a message; all `MODEL_*` empty) |
| 401 | `INVALID_CREDENTIALS` | Wrong username or password (does not reveal whether the account exists) |
| 401 | `UNAUTHENTICATED` | Not signed in, or session invalid, expired or logged out |
| 403 | `FORBIDDEN_ORIGIN` | `Origin` of a state-changing request differs from `APP_ORIGIN` |
| 404 | `NOT_FOUND` | Unknown route, or conversation missing / not owned by the current workspace |
| 405 | `METHOD_NOT_ALLOWED` | Route exists but method not allowed (e.g. GET on `/api/auth/login`) |
| 409 | `GENERATION_IN_PROGRESS` | A generation is already running for this conversation; other conversations run in parallel |
| 429 | `TOO_MANY_ATTEMPTS` | Too many failed logins from the same source; includes `Retry-After` (seconds) |
| 500 | `INTERNAL_ERROR` | Unexpected failure |

Streaming replies: the user message is persisted once validated; the assistant message is persisted in one write when the stream ends; on upstream failure, timeout (30 s connect / first byte, 60 s idle) or client abort, non-empty generated text is saved as the assistant message, and failures are reported as an `error` event with `UPSTREAM_ERROR` (never the key or raw upstream bodies); only one generation per conversation at a time (DB column `Conversation.generatingAt`, renewed by a 30 s heartbeat, reclaimable after 120 s without renewal, shared across instances on the same DB); if the conversation is deleted mid-generation, the stream ends with `error` `NOT_FOUND`.

Security behaviour:

- Failed logins counted per source IP (default window 15 minutes, max 10): the window starts at the first login attempt from that source (slot reservation; without concurrency this is the first failure); failures 1–10 return 401, later requests in the window return 429 with `Retry-After` without checking credentials; a successful login clears the counter; accounts counted uniformly (no enumeration); state lives in the `LoginThrottle` table (D-039), shared across instances on the same DB, expired rows pruned on later login requests.
- State-changing requests (`POST/PUT/PATCH/DELETE`) carrying `Origin` must match `APP_ORIGIN` after normalization, otherwise 403; requests without `Origin` (non-browser) are allowed.
- Passwords stored as argon2id hashes; the session token lives only in the cookie and the DB stores just its SHA-256 hash; logs and responses never include passwords, tokens or full cookies.
- The model API key is read only from `apps/api/.env` and kept in process memory: never written to the DB, never in responses, pages or logs; `GET /api/chat/status` returns only the `modelConfigured` boolean.

## 6. Deployment notes (self-hosted)

### 6.1 Docker Compose (recommended)

The root ships a multi-stage `Dockerfile` (`api` / `web` targets), `docker-compose.yml` (PostgreSQL 16 + API + web) and `.env.example` (D-040):

```bash
cp .env.example .env   # fill ADMIN_PASSWORD (required, 8-128 chars), POSTGRES_PASSWORD; APP_ORIGIN and MODEL_* as needed
docker compose up -d --build
```

- The API container runs `prisma migrate deploy` before starting; the web container reaches the API only via `API_INTERNAL_URL=http://api:3001` (rewrite target baked at image build time, same value injected at runtime for server-side page requests; pitfall #21). Only web is published to the host (`WEB_PORT`, default 3000); the API is not exposed. The API container healthcheck calls `http://127.0.0.1:3001/api/health/deep` inside the container every 15s (database probe; 503 means unhealthy).
- `COOKIE_SECURE` defaults to `false` in compose for local http; **production HTTPS must set it to `true`** and point `APP_ORIGIN` at the public https origin (e.g. `https://life.example.com`).
- Data persists in the named volume `omnilife-pgdata`; after upgrading rerun `docker compose up -d --build` — the API applies new migrations on startup.
- For real client IPs in rate limiting behind a single trusted reverse proxy, set `TRUST_PROXY=true` (rightmost `X-Forwarded-For`); default `false` uses the direct peer IP (through the web rewrite its source is the web server, making the limit global — acceptable for a single-user setup).
- See §6.3 for backup and restore.

### 6.2 Manual deployment (without containers)

- Use HTTPS in production, keep `COOKIE_SECURE=true` (default), set `APP_ORIGIN` to the public https origin.
- Login throttle state lives in the `LoginThrottle` table (D-039), shared across instances on the same DB; expired rows pruned on later login requests.
- Model config lives in `apps/api/.env` (all three or all empty); restart the API after changes; keep the env file safe during upgrades or migrations (key never stored in the DB).
- Upgrading from the earlier domain-2 version (D-031): the old model-config page only shows a masked API key, so obtain (or confirm) the key from your provider first; put base URL, model name and key into `MODEL_BASE_URL` / `MODEL_NAME` / `MODEL_API_KEY`, back up the database, then run `prisma migrate deploy`; the migration drops the old `ModelConfig` table and **cannot be rolled back** (downgrading requires recreating the table and re-entering config), while conversations and messages are kept.
- To upgrade: `pnpm install --frozen-lockfile` → `pnpm --filter @omnilife/api exec prisma migrate deploy` → rebuild and restart API and web.
- See §6.3 for backup and restore.

### 6.3 Backup and restore

Where the data lives:

- **PostgreSQL is the single source of truth at runtime**: conversations and messages, memory (entries / documents / daily notes / knowledge pages / user profile), assistants and personas, skills, tool policies, MCP server configs, scheduled tasks and runs, inbox items, job runs, login throttles and accounts all live in the database.
- **Config files are not in the database**: manual deployment keeps `apps/api/.env` (`DATABASE_URL`, `MODEL_*`, `ADMIN_*`, etc.) and `apps/web/.env.local`; Docker Compose uses the root `.env` (`POSTGRES_PASSWORD`, `ADMIN_PASSWORD`, `MODEL_*`, etc.). They contain the model API key and DB password — store them separately (mode 600, never commit); restoring the DB does not restore `.env`, and `ADMIN_PASSWORD` does not overwrite existing accounts in the DB.
- **In-app export is content-level, not a full backup**: the memory console's Import/Export tab / `GET /api/memory/export` exports memory documents, daily notes, knowledge pages and the user profile (restorable via the memory import API in [memory system design](docs/设计/记忆系统设计.md)); the chat drawer / `GET /api/conversations/export` exports conversations and messages (read-only, no import endpoint). Skills, tool policies, MCP servers, scheduled tasks, inbox items, job runs and assistant accounts are **not** in these two exports — a full backup requires a database dump.
- There is no separate file storage (skill attachments only store relative path lists), so no upload directory needs backing up.

#### Backup (PostgreSQL logical dump)

Use a `pg_dump` client matching or newer than the server (PostgreSQL 16+ here). With Docker Compose, use the client inside the container:

```bash
# Dumps contain personal data and password hashes; create a restricted directory first (mode 700)
mkdir -p backups && chmod 700 backups
docker compose exec -T db pg_dump -U omnilife -d omnilife -Fc > backups/omnilife-$(date +%F-%H%M).dump
# Verify the archive is readable (listing the TOC proves the file is complete)
docker compose exec -T db pg_restore -l < backups/omnilife-$(date +%F-%H%M).dump | head
```

Manual deployment (local or remote DB; requires a PostgreSQL 16+ client on the host):

```bash
export DATABASE_URL='postgresql://user:password@host:5432/omnilife'   # if it contains Prisma-only ?schema=..., drop the query string or use PG* env vars
mkdir -p backups && chmod 700 backups
pg_dump "$DATABASE_URL" -Fc -f backups/omnilife-$(date +%F-%H%M).dump
pg_restore -l backups/omnilife-$(date +%F-%H%M).dump | head
```

- The dump contains schema and data only, not DB roles or passwords; restoring into a new environment uses the new `.env` `POSTGRES_PASSWORD` (pass `--no-owner --no-privileges` when restoring).
- Backup files contain all memory content and password hashes (argon2id) — treat them as sensitive: encrypt or restrict access, keep an off-site copy, never commit them to git.
- Back up manually before every upgrade/migration, and schedule regular backups for daily use (e.g. cron / systemd timer running the `pg_dump` above, keeping the last N copies). The project has **no built-in scheduled backup, WAL archiving or point-in-time recovery (PITR)**; RPO equals the time of the latest backup — enable PostgreSQL physical backup / WAL archiving yourself if you need a lower RPO.

#### Restore (destructive and irreversible)

Confirm the backup file is intact and the target database is correct first; with multiple API instances sharing one database, stop all of them to avoid writes. Docker Compose:

```bash
# 1. Stop writers (the API runs migrations on startup, so stop it first)
docker compose stop api web
# 2. Recreate an empty DB and restore (this wipes current data; double-check the backup file first)
docker compose exec -T db psql -U omnilife -d postgres -c "DROP DATABASE IF EXISTS omnilife;" -c "CREATE DATABASE omnilife;"
docker compose exec -T db pg_restore -U omnilife -d omnilife --no-owner --no-privileges < backups/omnilife-YYYY-MM-DD-HHMM.dump
# 3. Start (the API applies any later migrations on startup)
docker compose up -d api web
```

Fresh environment (no data volume yet): run `docker compose up -d db` first (first init creates `omnilife` per `POSTGRES_DB`), then steps 2 and 3; with an existing volume, stop API/web and recreate the empty DB as above.

Manual deployment:

```bash
# Stop API and web; create an empty DB on the target instance and point DATABASE_URL at it
pg_restore --no-owner --no-privileges -d "$DATABASE_URL" backups/omnilife-YYYY-MM-DD-HHMM.dump
pnpm --filter @omnilife/api exec prisma migrate deploy   # prints "No pending migrations" when up to date
pnpm --filter @omnilife/api build && pnpm --filter @omnilife/api start
pnpm --filter @omnilife/web build && pnpm --filter @omnilife/web start
```

After restoring:

- `curl http://127.0.0.1:3001/api/health` returns `{"status":"ok"}`; `curl http://127.0.0.1:3001/api/health/deep` returns 200 with `checks.database.status` `ok` (503 means the database is unavailable); sign in with the original credentials (accounts come back with the DB; `ADMIN_PASSWORD` does not reset them).
- Spot-check the conversation list and history, the memory console (entries / documents / daily notes / knowledge pages / profile), platform management (assistants / skills / tool policies / MCP servers / scheduled tasks) and the inbox.
- Optional SQL checks: `SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL;` and `SELECT count(*) FROM information_schema.tables WHERE table_schema='public';`.
- Periodically rehearse a restore on a scratch DB or container (sign in, create and delete a test conversation) to prove the backup works; on 2027-01-01 a `pg_dump -Fc` → `pg_restore` drill was run on a temporary PostgreSQL 16 container (22 tables, 15 migrations, data rows intact).

Rollback and upgrades:

- Back up before any `prisma migrate deploy` (including the API startup migration triggered by `docker compose up -d --build`); some migrations are irreversible (e.g. D-031 drops the old `ModelConfig` table), so rolling back means restoring a backup.
- Restoring an older backup and starting newer code applies later migrations automatically; downgrading across versions requires rolling back the code and restoring the matching backup together — never point old code at a newer schema.

## 7. Testing and quality gates

- Quick gate (no DB): `node scripts/gate.mjs --quick` (doc checks, typecheck, unit tests); full gate (needs the PostgreSQL test DB): `node scripts/gate.mjs`.
- Individual: `pnpm --filter @omnilife/api test:unit`, `test:integration`, `pnpm --filter @omnilife/web test:unit`, `test:e2e` (builds both apps and starts real API / web on random ports).
- Suite size: API unit 92 (17 files), Web unit 13 (3 files), integration 29 (`auth` 12 + `chat` 11 + `startup` 6), one E2E suite (J-001 login plus Origin checks through the proxy, J-002 env-based model config, J-003/J-004 chat drawer with streaming), one browser-level E2E suite (`apps/web/test/browser-e2e.mjs`, real Chrome + CDP).
- Test DB defaults to `TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test`. Integration tests **recreate the schema** — never point it at the default `omnilife` DB; create a separate DB and pass it via `TEST_DATABASE_URL=...`.
- E2E note: `test:e2e` rebuilds the web app against a random API port and overwrites `apps/web/.next`; before starting normally again run `pnpm --filter @omnilife/web build` (pitfall #9).
- Typecheck: `pnpm typecheck`; static analysis is wired in with ESLint flat config (`pnpm -r lint`, D-033) and is a real quick-gate stage.
- Shared package: root commands (`pnpm build` / `typecheck` / `test:unit`) and each package script build `@omnilife/shared` (`packages/shared`) first; no manual pre-build needed for package-level commands.
- Gate reports go to `.ai-eng/reports/` (gitignored); optional Git hooks: `node scripts/install-hooks.mjs` installs pre-commit (Markdown addition approval) and pre-push (quick gate).

## 8. Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| Startup or migration fails with `Can't reach database server at ...:5432` | Default DB unreachable: check Tailscale online, the PostgreSQL instance on nucboxg3 running, port 5432 reachable; test the DBX connection and verify host/port in `DATABASE_URL` |
| Startup fails with `DATABASE_URL 缺失或格式非法` | `apps/api/.env` missing or not in the package dir; start via `pnpm --filter @omnilife/api start` (cwd `apps/api`) and verify the format |
| Output `.env not found. Continuing without it.` | Normal hint from `--env-file-if-exists`; if a missing-variable error follows, create and fill `apps/api/.env` |
| Login always 401 | Check username and password; the default DB is initialized, changing `ADMIN_USERNAME` / `ADMIN_PASSWORD` does not overwrite existing credentials |
| 403 `FORBIDDEN_ORIGIN` on login or actions | Browser origin (scheme + host + port) differs from `APP_ORIGIN`; `localhost` and `127.0.0.1` differ; behind a proxy configure the actual external origin |
| 429 after several failed logins | Rate limit reached; wait `Retry-After` seconds for the window to expire, or delete the source row from `LoginThrottle` |
| Login succeeds but home bounces back to login | Local http missing `COOKIE_SECURE=false`; or wrong `API_INTERNAL_URL`, API down, or address changed after the last build |
| Login via web returns 500, log `Failed to proxy http://127.0.0.1:<random port>/api/auth/login ECONNREFUSED` | An E2E run overwrote the web build with a temporary port; run `pnpm --filter @omnilife/web build` and restart web (pitfall #9) |
| After `pnpm dev:web`, page throws `Cannot find module './xxx.js'` (stack through `webpack-runtime.js`) | Previous `next build` or E2E left production artifacts; stop and rerun `pnpm dev:web` (clears automatically), or delete `apps/web/.next` and restart (pitfall #10) |
| Always land on `/` instead of the requested page after login | `APP_ORIGIN` missing or mismatched so the `redirect` check rejects the target; only same-site relative paths accepted (`//`, absolute URLs, backslashes and control chars rejected) |
| Changing `API_INTERNAL_URL` has no effect | Rewrite target fixed at `next build`; rebuild with `pnpm --filter @omnilife/web build` |
| Port already in use | Set `API_PORT` for the API; `PORT=3100` or `next start -p 3100` for web; inspect with `lsof -iTCP:3000 -iTCP:3001 -sTCP:LISTEN -n -P` |
| `node: bad option: --env-file-if-exists` | Node older than 22.9; upgrade Node |
| `pnpm install` warns about missing Prisma engines or ignored build scripts | pnpm 10 ignores build scripts by default; `pnpm.onlyBuiltDependencies` allowlists them; if still missing, reinstall or run `pnpm --filter @omnilife/api exec prisma generate` (pitfall #4) |
| Prisma upgrade breaks install or gets blocked by local security software | Prisma pinned to 6.12.0; evaluate dotenv-related dependencies before upgrading (pitfall #6) |
| The "missing environment variable" integration test fails locally | With `apps/api/.env` present, Prisma Client loads it on import; the repo adapts (pitfall #7); pass explicit empty strings in similar new tests |
| Startup fails with `MODEL_* 缺失` or `MODEL_BASE_URL/MODEL_API_KEY/MODEL_NAME 格式非法` | Either all three empty or all three present and valid; fix and restart the API (errors name the variable only) |
| Chat shows "模型服务尚未配置" (`MODEL_NOT_CONFIGURED`) or input disabled | All three `MODEL_*` empty; fill them and restart the API |
| Old model-config page returns 404 | Model config now lives in API env vars (D-031); old page, endpoints and table removed — set `MODEL_*` in `apps/api/.env` and restart |
| Chat returns "模型服务返回错误（HTTP 401/404）" or "无法连接模型服务" | Check `MODEL_BASE_URL` (usually ends with `/v1`), `MODEL_API_KEY`, `MODEL_NAME`, then restart; the server reports only status or generic reason, never key or raw upstream body |
| Same conversation returns 409 `GENERATION_IN_PROGRESS` | A reply is still streaming; wait or click "停止生成" before sending again, or use another conversation |
| `pg_dump` / `pg_restore` reports a version mismatch or command not found | Use a PostgreSQL client matching or newer than the server; with Docker use `docker compose exec -T db pg_dump ...` / `pg_restore ...` (PostgreSQL 16 inside the container) |
| `pg_dump` rejects a connection parameter (e.g. invalid `schema`) | `DATABASE_URL` contains Prisma-only query params; drop the query string or use `PGHOST`/`PGPORT`/`PGUSER`/`PGPASSWORD`/`PGDATABASE` |
| Data is empty or login returns 401 after restore | Confirm you restored into the DB the API actually uses (`DATABASE_URL`), passed `--no-owner --no-privileges`, and saw no errors mid-restore; `ADMIN_PASSWORD` does not overwrite existing accounts — sign in with the credentials from the backup |
| An endpoint returns 5xx or you need to trace a single request | Note the `X-Request-Id` response header and search the API logs (single-line JSON on stdout/stderr) for `event: "http.error"` with that `requestId`; logs contain only method, path (no query string), status, error code and error type — never request bodies, cookies, message content or keys |
| Check whether the database is reachable or why the container is unhealthy | `curl http://127.0.0.1:3001/api/health/deep`: 200 with `checks.database.status` `ok` means the database is reachable; 503 means unreachable or a 2s timeout; `/api/health` only reports that the process is alive; the Docker Compose API healthcheck uses the deep endpoint |

## 9. Repository layout

| Path | Contents |
| --- | --- |
| `packages/shared` | `@omnilife/shared`: the single SSE parser used by both API and web |
| `apps/api` | NestJS + Prisma API: auth, sessions, DB-backed login throttle (`LoginThrottle`), Origin / auth guards, startup bootstrap, env-based model config (D-031), conversations & messages, DB-backed generation lock and SSE streaming, migrations |
| `apps/web` | Next.js frontend: `/login`, `/` (right-side chat drawer), `/chat` (direct entry opening the same drawer), same-origin `/api/*` rewrite |
| `Dockerfile` / `docker-compose.yml` / `.env.example` | Self-hosted stack (API / web / PostgreSQL 16) and env template (§6) |
| `docs/交付` | Requirement and delivery batch records (REQ / BUG / CR) |
| `docs/现状` | [Technical status](docs/现状/技术现状.md), [journey map](docs/现状/旅程地图.md) |
| `docs/规则` | [Delivery process](docs/规则/需求交付流程规范.md), [review checklist](docs/规则/审查清单.md) |
| `docs/台账` | [Decision ledger](docs/台账/决策台账.md), [glossary](docs/台账/术语表.md), [pitfall ledger](docs/台账/踩坑台账.md) |
| `scripts` | Gate `gate.mjs`, doc / approval / trace / pitfall check scripts, Git hooks |

## 10. Related documents

- [README (Chinese)](README.md)｜[English README](README.en.md)｜[中文使用手册](HELP.md)｜[AGENTS.md](AGENTS.md) (Chinese)
- [Technical status](docs/现状/技术现状.md)｜[Pitfall ledger](docs/台账/踩坑台账.md)｜[Decision ledger](docs/台账/决策台账.md) (D-020 local config, D-021 default DB, D-022~D-032 chat center, D-033~D-036 quality gaps, D-037~D-040 hardening; D-001/D-022/D-024/D-029/D-030 superseded)
- Requirements & design: [REQ-20261227-account-workspace](docs/交付/REQ-20261227-account-workspace.md), [REQ-20261228-chat-hub](docs/交付/REQ-20261228-chat-hub.md)
- Change records: [CR-20261228-env-config](docs/交付/CR-20261228-env-config.md), [CR-20261228-model-env-drawer](docs/交付/CR-20261228-model-env-drawer.md), [CR-20261229-arch-hardening](docs/交付/CR-20261229-arch-hardening.md), [CR-20261229-docs-condense](docs/交付/CR-20261229-docs-condense.md)
