# OmniLife AI

Your all-in-one personal AI hub for life and work.

[English](README.en.md) | 简体中文

## 快速开始

- 使用手册：[HELP.md](HELP.md)（环境、配置、启动、测试与排障）；English: [HELP.en.md](HELP.en.md)。
- 备份与恢复（数据库逻辑备份、配置与密钥备份、恢复与回滚）：见 [HELP.md §6.3](HELP.md)。
- 依赖与命令：见 `package.json` 与 `ai-eng.config.json`。
- 校验：`node scripts/gate.mjs --quick`（快速）/ `node scripts/gate.mjs`（全量）；装钩子：`node scripts/install-hooks.mjs`。
- AI 代理与新成员入口：[AGENTS.md](AGENTS.md)（`CLAUDE.md` 只有 `@AGENTS.md` 一行导入）。

## 本地运行

前置：Node ≥ 22.9（API 启动用 `--env-file-if-exists`）、pnpm 10、可用 PostgreSQL 16+。

1. 数据库：默认用 nucboxg3 上的 PostgreSQL（库 `omnilife`、角色 `ai`，经 Tailscale 访问，连接串只写在 `apps/api/.env`，见 [HELP.md §3.2](HELP.md)）；自备实例则建库 `CREATE DATABASE omnilife;`。
2. 配置（真实 env 文件已被 `.gitignore` 忽略，勿提交）：
   - `cp apps/api/.env.example apps/api/.env`：必填 `ADMIN_PASSWORD`（8–128 字符）；模型服务 `MODEL_BASE_URL` / `MODEL_API_KEY` / `MODEL_NAME`（OpenAI 兼容）三项同配或全空，全空仍可启动但发消息返回 `MODEL_NOT_CONFIGURED`，改后需重启 API；本地 http 保持 `COOKIE_SECURE=false`。
   - `cp apps/web/.env.example apps/web/.env.local`：`APP_ORIGIN` 与 API 及浏览器访问源完全一致。
3. 迁移：`pnpm --filter @omnilife/api exec prisma migrate deploy`（读 `apps/api/.env`）。
4. 启动：API `pnpm --filter @omnilife/api build && pnpm --filter @omnilife/api start`（默认 3001）；Web `pnpm --filter @omnilife/web build && pnpm --filter @omnilife/web start`（默认 3000；rewrite 目标随构建固化，改 `API_INTERNAL_URL` 后需重新 build）。
5. 打开 `http://localhost:3000`，用 `ADMIN_USERNAME` / `ADMIN_PASSWORD` 登录。

一键启动（完成第 1–2 步后，两终端各一条）：后端 `pnpm dev:api`（自动迁移 + 构建 + 启动，3001），前端 `pnpm dev:web`（`next dev`，3000）。

补充：命令行同名环境变量优先于 `.env`；可选变量（`API_PORT`、`TRUST_PROXY`、`LOGIN_RATE_LIMIT_*` 等）见 `apps/api/.env.example`，完整契约见 [REQ-20261227-account-workspace §3](docs/交付/REQ-20261227-account-workspace.md)。

从旧版本升级（模型配置改为 API 环境变量，D-031）：旧模型配置页只显示 API Key 掩码、无法回看明文，升级前向模型服务商重新获取（或确认）API Key，写入 `apps/api/.env` 的 `MODEL_BASE_URL` / `MODEL_NAME` / `MODEL_API_KEY` 并确认无误，备份数据库后再 `prisma migrate deploy`；迁移删除旧 `ModelConfig` 表且不可回滚，历史会话与消息保留。详见 [HELP.md §6](HELP.md)。

## Docker Compose 部署（可选）

根目录提供多阶段 `Dockerfile`（`api` / `web` 目标）、`docker-compose.yml`（PostgreSQL 16 + API + Web）与 `.env.example`（D-040）：

```bash
cp .env.example .env   # 必填 ADMIN_PASSWORD（8–128 字符）与 POSTGRES_PASSWORD，按需填 APP_ORIGIN 与 MODEL_*
docker compose up -d --build
```

访问 `http://localhost:3000`（端口用 `WEB_PORT` 调整）。生产 HTTPS 必须设 `COOKIE_SECURE=true` 且 `APP_ORIGIN` 为公网 https 源；细节与排障见 [HELP.md §6](HELP.md)。

## 工程体系

基于 AI 工程基线 `ai-eng-baseline@0.7.0` 初始化，包含：

- 交付流程与角色分工：[需求交付流程规范](docs/规则/需求交付流程规范.md)，`.claude/agents`（Claude Code）与 `.opencode/agents`（OpenCode）。
- 机器检查：过时口径与时效、Markdown 新增审批、踩坑台账、文档引用、门禁执行与运行记录、done 批次抽检与度量。
- 文档骨架：需求批次、技术现状、决策台账、术语表、旅程地图、踩坑台账。

接入、升级与本地定制见基线仓库的《接入指南》与《升级与版本治理》。
