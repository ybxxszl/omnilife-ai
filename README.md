# OmniLife AI

Your all-in-one personal AI hub for life and work.

[English](README.en.md) | 简体中文

## 快速开始

- 依赖与命令：见 `package.json` 与 `ai-eng.config.json`。
- 本地校验：`node scripts/gate.mjs --quick`（快速）/ `node scripts/gate.mjs`（全量）。
- 安装 git 钩子：`node scripts/install-hooks.mjs`。
- AI 代理与新成员入口：[AGENTS.md](AGENTS.md)（Claude Code 读取的 `CLAUDE.md` 只有一行 `@AGENTS.md` 导入，正文只有这一份）。

## 工程体系

本项目采用 AI 工程基线 `ai-eng-baseline@0.6.0` 初始化，包含：

- 交付流程与角色分工（[需求交付流程规范](docs/规则约束/需求交付流程规范.md)、`.claude/agents`（Claude Code）与 `.opencode/agents`（OpenCode））
- 机器检查：过时口径与文档时效、Markdown 新增审批、问题与规避台账、文档引用、门禁执行与运行记录、done 批次抽检与度量
- 文档骨架：需求批次、技术现状、决策台账、术语表、旅程地图、问题与规避

接入、升级与本地定制见基线仓库的《接入指南》与《升级与版本治理》。
