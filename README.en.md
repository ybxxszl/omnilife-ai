# OmniLife AI

Your all-in-one personal AI hub for life and work.

[简体中文](README.md) | English

## Getting started

- User guide: [HELP.en.md](HELP.en.md) (Chinese: [HELP.md](HELP.md)), covering environment, configuration, startup, testing and troubleshooting.
- Dependencies and commands: see `package.json` and `ai-eng.config.json`.
- Local verification: `node scripts/gate.mjs --quick` (quick) / `node scripts/gate.mjs` (full).
- Install git hooks: `node scripts/install-hooks.mjs`.
- Entry point for AI agents and new team members: [AGENTS.md](AGENTS.md) (Claude Code reads `CLAUDE.md`, which contains only the `@AGENTS.md` import; this file is the single source).

## Local run

Prerequisites: Node >= 22.9 (`--env-file-if-exists` is used by the API start script), pnpm 10, a reachable PostgreSQL 16+.

1. Database: local development uses the PostgreSQL instance on nucboxg3 by default (database `omnilife`, role `ai`, reached over Tailscale; the connection string lives only in `apps/api/.env` — see [HELP.en.md](HELP.en.md), §3.2). To use your own instance instead, start PostgreSQL 16+ and create the database once: `CREATE DATABASE omnilife;`.
2. Prepare local config (real env files are gitignored — never commit them):
   - `cp apps/api/.env.example apps/api/.env`, then set `ADMIN_PASSWORD` (8–128 chars); optionally fill in the model service config `MODEL_BASE_URL` / `MODEL_API_KEY` / `MODEL_NAME` (OpenAI-compatible; configure all three together or leave all three empty for "not configured" — the API still starts, but sending a message returns `MODEL_NOT_CONFIGURED`; restart the API after changing them); keep `COOKIE_SECURE=false` for local http.
   - `cp apps/web/.env.example apps/web/.env.local`, keep `APP_ORIGIN` identical to the API one and to the origin you open in the browser.
3. Migrate: `pnpm --filter @omnilife/api exec prisma migrate deploy` (Prisma reads `apps/api/.env`).
4. Start API: `pnpm --filter @omnilife/api build && pnpm --filter @omnilife/api start` (reads `apps/api/.env`, default port 3001).
5. Start Web: `pnpm --filter @omnilife/web build && pnpm --filter @omnilife/web start` (reads `apps/web/.env.local`, default port 3000; the rewrite target is fixed at build time, so rebuild after changing `API_INTERNAL_URL`).
6. Open `http://localhost:3000` and sign in with `ADMIN_USERNAME` / `ADMIN_PASSWORD`.

One-command start (after steps 1–2, one command per side in two terminals): `pnpm dev:api` for the API (migrate + build + start, default port 3001) and `pnpm dev:web` for the web app (`next dev`, default port 3000).

Notes: explicitly passed environment variables take precedence over `.env`; optional variables (`API_PORT`, `TRUST_PROXY`, `LOGIN_RATE_LIMIT_*`, etc.) are documented in `apps/api/.env.example`; the full env contract is in [REQ-20261227-account-workspace §3](docs/交付/REQ-20261227-account-workspace.md) (Chinese).

Upgrading from an older version (model config now lives in API environment variables, D-031): the old model-config page only shows a masked API key and cannot reveal the plaintext, so obtain (or confirm) the API key again from your model provider before upgrading; put the base URL, model name and key into `MODEL_BASE_URL` / `MODEL_NAME` / `MODEL_API_KEY` in `apps/api/.env` and verify them, back up the database, then run `prisma migrate deploy`; the migration drops the old `ModelConfig` table and cannot be rolled back — conversations and messages are kept. See [HELP.en.md §6](HELP.en.md).

## Docker Compose deployment (optional)

The repository root ships a multi-stage `Dockerfile` (`api` / `web` targets), `docker-compose.yml` (PostgreSQL 16 + API + Web) and `.env.example` (D-040):

```bash
cp .env.example .env   # set ADMIN_PASSWORD (required, 8–128 chars) and POSTGRES_PASSWORD; optionally APP_ORIGIN and MODEL_*
docker compose up -d --build
```

Then open `http://localhost:3000` (change `WEB_PORT` to use another port). For production HTTPS you must set `COOKIE_SECURE=true` and point `APP_ORIGIN` at your public https origin; details and troubleshooting are in [HELP.en.md §6](HELP.en.md).

## Engineering system

This project was initialized with the AI engineering baseline `ai-eng-baseline@0.7.0`, including:

- Delivery process and role responsibilities ([Requirement Delivery Process](docs/规则/需求交付流程规范.md), `.claude/agents` (Claude Code) and `.opencode/agents` (OpenCode))
- Machine checks: stale claims and document freshness, Markdown addition approval, issue ledger, documentation links, gate execution and run records, red-team audit and metrics for done batches
- Document skeleton: requirement batches, current technical status, decision ledger, glossary, journey map, and issue ledger

For onboarding, upgrades, and local customization, see the baseline repository's adoption guide and upgrade & version governance documentation.
