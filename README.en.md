# OmniLife AI

Your all-in-one personal AI hub for life and work.

[简体中文](README.md) | English

## Getting started

- User guide: [HELP.en.md](HELP.en.md) (Chinese: [HELP.md](HELP.md)) — environment, configuration, startup, testing, troubleshooting.
- Backup and restore (PostgreSQL logical dump, config and key backup, restore and rollback): see [HELP.en.md §6.3](HELP.en.md).
- Dependencies and commands: see `package.json` and `ai-eng.config.json`.
- Verification: `node scripts/gate.mjs --quick` (quick) / `node scripts/gate.mjs` (full); git hooks: `node scripts/install-hooks.mjs`.
- Entry point for AI agents and newcomers: [AGENTS.md](AGENTS.md) (Claude Code reads `CLAUDE.md`, which only contains the `@AGENTS.md` import).

## Local run

Prerequisites: Node >= 22.9 (the API start script uses `--env-file-if-exists`), pnpm 10, a reachable PostgreSQL 16+.

1. Database: local dev uses the PostgreSQL instance on nucboxg3 (database `omnilife`, role `ai`, over Tailscale; the connection string lives only in `apps/api/.env` — see [HELP.en.md §3.2](HELP.en.md)); for your own instance run `CREATE DATABASE omnilife;`.
2. Config (real env files are gitignored — never commit them):
   - `cp apps/api/.env.example apps/api/.env`: set `ADMIN_PASSWORD` (8–128 chars); model service `MODEL_BASE_URL` / `MODEL_API_KEY` / `MODEL_NAME` (OpenAI-compatible) — set all three or leave all empty (API still starts, sending returns `MODEL_NOT_CONFIGURED`; restart API after changes); keep `COOKIE_SECURE=false` for local http.
   - `cp apps/web/.env.example apps/web/.env.local`: `APP_ORIGIN` must match the API and the browser origin.
3. Migrate: `pnpm --filter @omnilife/api exec prisma migrate deploy` (reads `apps/api/.env`).
4. Start: API `pnpm --filter @omnilife/api build && pnpm --filter @omnilife/api start` (port 3001); Web `pnpm --filter @omnilife/web build && pnpm --filter @omnilife/web start` (port 3000; the rewrite target is fixed at build time, rebuild after changing `API_INTERNAL_URL`).
5. Open `http://localhost:3000` and sign in with `ADMIN_USERNAME` / `ADMIN_PASSWORD`.

One-command start (after steps 1–2, one terminal each): `pnpm dev:api` (migrate + build + start, 3001) and `pnpm dev:web` (`next dev`, 3000).

Notes: explicit env vars override `.env`; optional variables (`API_PORT`, `TRUST_PROXY`, `LOGIN_RATE_LIMIT_*`, etc.) are in `apps/api/.env.example`; full contract in [REQ-20261227-account-workspace §3](docs/交付/REQ-20261227-account-workspace.md) (Chinese).

Upgrading from an older version (model config moved to API env vars, D-031): the old model-config page only shows a masked API key, so obtain (or confirm) the key from your provider first, put the base URL, model name and key into `MODEL_BASE_URL` / `MODEL_NAME` / `MODEL_API_KEY` in `apps/api/.env`, back up the database, then run `prisma migrate deploy`; the migration drops the old `ModelConfig` table and cannot be rolled back — conversations and messages are kept. See [HELP.en.md §6](HELP.en.md).

## Docker Compose deployment (optional)

The root ships a multi-stage `Dockerfile` (`api` / `web` targets), `docker-compose.yml` (PostgreSQL 16 + API + Web) and `.env.example` (D-040):

```bash
cp .env.example .env   # required: ADMIN_PASSWORD (8–128 chars) and POSTGRES_PASSWORD; optional: APP_ORIGIN, MODEL_*
docker compose up -d --build
```

Open `http://localhost:3000` (change `WEB_PORT` for another port). For production HTTPS set `COOKIE_SECURE=true` and point `APP_ORIGIN` at your public https origin; details and troubleshooting in [HELP.en.md §6](HELP.en.md).

## Engineering system

Initialized with the AI engineering baseline `ai-eng-baseline@0.7.0`:

- Delivery process and roles: [Requirement Delivery Process](docs/规则/需求交付流程规范.md), `.claude/agents` (Claude Code) and `.opencode/agents` (OpenCode).
- Machine checks: stale claims and freshness, Markdown addition approval, issue ledger, doc links, gate runs and records, done-batch audit and metrics.
- Document skeleton: requirement batches, current technical status, decision ledger, glossary, journey map, issue ledger.

For onboarding, upgrades and local customization, see the baseline repository's adoption guide and upgrade & version governance docs.
