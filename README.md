# OmniLife AI

Your all-in-one personal AI hub for life and work.

[English](README.en.md) | 简体中文

## 快速开始

- 使用手册：[HELP.md](HELP.md)（环境、配置、启动、测试与排障）；English: [HELP.en.md](HELP.en.md)。
- 依赖与命令：见 `package.json` 与 `ai-eng.config.json`。
- 本地校验：`node scripts/gate.mjs --quick`（快速）/ `node scripts/gate.mjs`（全量）。
- 安装 git 钩子：`node scripts/install-hooks.mjs`。
- AI 代理与新成员入口：[AGENTS.md](AGENTS.md)（Claude Code 读取的 `CLAUDE.md` 只有一行 `@AGENTS.md` 导入，正文只有这一份）。

## 本地运行

前置：Node ≥ 22.9（API 启动使用 `--env-file-if-exists`）、pnpm 10、可用的 PostgreSQL 16+。

1. 数据库：本地开发默认使用 nucboxg3 上的 PostgreSQL 实例（库 `omnilife`、角色 `ai`，经 Tailscale 访问，连接串只写在 `apps/api/.env`，详见[使用手册 §3.2](HELP.md)）；如需自备实例，启动 PostgreSQL 16+ 并首次建库：`CREATE DATABASE omnilife;`。
2. 准备本地配置（真实 env 文件已被 `.gitignore` 忽略，请勿提交）：
   - `cp apps/api/.env.example apps/api/.env`，填写 `ADMIN_PASSWORD`（8–128 字符）；按需填写模型服务配置 `MODEL_BASE_URL` / `MODEL_API_KEY` / `MODEL_NAME`（OpenAI 兼容协议，三项要配就一起配，全部留空表示未配置——API 仍可启动，但发消息返回 `MODEL_NOT_CONFIGURED`；改配置后需重启 API）；本地 http 保持 `COOKIE_SECURE=false`。
   - `cp apps/web/.env.example apps/web/.env.local`，保持 `APP_ORIGIN` 与 API 一致且与浏览器访问地址的源完全相同。
3. 迁移：`pnpm --filter @omnilife/api exec prisma migrate deploy`（Prisma 读取 `apps/api/.env`）。
4. 启动 API：`pnpm --filter @omnilife/api build && pnpm --filter @omnilife/api start`（读取 `apps/api/.env`，默认端口 3001）。
5. 启动 Web：`pnpm --filter @omnilife/web build && pnpm --filter @omnilife/web start`（读取 `apps/web/.env.local`，默认端口 3000；rewrite 目标随构建固化，改 `API_INTERNAL_URL` 后需重新 build）。
6. 浏览器打开 `http://localhost:3000`，用 `ADMIN_USERNAME` / `ADMIN_PASSWORD` 登录。

一键启动（完成第 1–2 步后，后端、前端各一条命令，分别开两个终端）：后端 `pnpm dev:api`（自动迁移 + 构建 + 启动 API，默认 3001），前端 `pnpm dev:web`（`next dev`，默认 3000）。

补充：命令行显式传入的同名环境变量优先于 `.env`；`API_PORT`、`TRUST_PROXY`、`LOGIN_RATE_LIMIT_*` 等可选变量及说明见 `apps/api/.env.example`，环境变量完整契约见 [REQ-20261227-account-workspace §3](docs/交付/REQ-20261227-account-workspace.md)。

从旧版本升级（模型配置已改为 API 环境变量，D-031）：旧模型配置页只显示 API Key 掩码、无法回看明文，升级前请向模型服务商重新获取（或确认）API Key；把 Base URL、模型名与该 Key 写入 `apps/api/.env` 的 `MODEL_BASE_URL` / `MODEL_NAME` / `MODEL_API_KEY` 并确认无误，备份数据库后再执行 `prisma migrate deploy`；迁移会删除旧 `ModelConfig` 表且不可回滚，历史会话与消息保留。详见 [HELP.md §6](HELP.md)。

## Docker Compose 部署（可选）

仓库根提供多阶段 `Dockerfile`（`api` / `web` 两个目标）、`docker-compose.yml`（PostgreSQL 16 + API + Web）与 `.env.example`（D-040）：

```bash
cp .env.example .env   # 填写 ADMIN_PASSWORD（必填，8–128 字符）与 POSTGRES_PASSWORD，按需填写 APP_ORIGIN 与 MODEL_*
docker compose up -d --build
```

启动后访问 `http://localhost:3000`（端口可用 `WEB_PORT` 调整）。生产 HTTPS 部署必须把 `COOKIE_SECURE` 设为 `true`，并把 `APP_ORIGIN` 设为公网 https 源；细节与排障见 [HELP.md §6](HELP.md)。

## 工程体系

本项目采用 AI 工程基线 `ai-eng-baseline@0.7.0` 初始化，包含：

- 交付流程与角色分工（[需求交付流程规范](docs/规则/需求交付流程规范.md)、`.claude/agents`（Claude Code）与 `.opencode/agents`（OpenCode））
- 机器检查：过时口径与文档时效、Markdown 新增审批、踩坑台账、文档引用、门禁执行与运行记录、done 批次抽检与度量
- 文档骨架：需求批次、技术现状、决策台账、术语表、旅程地图、踩坑台账

接入、升级与本地定制见基线仓库的《接入指南》与《升级与版本治理》。
