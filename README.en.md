# OmniLife AI

Your all-in-one personal AI hub for life and work.

[简体中文](README.md) | English

## Getting started

- Dependencies and commands: see `package.json` and `ai-eng.config.json`.
- Local verification: `node scripts/gate.mjs --quick` (quick) / `node scripts/gate.mjs` (full).
- Install git hooks: `node scripts/install-hooks.mjs`.
- Entry point for AI agents and new team members: [AGENTS.md](AGENTS.md) (Claude Code reads `CLAUDE.md`, which contains only the `@AGENTS.md` import; this file is the single source).

## Engineering system

This project was initialized with the AI engineering baseline `ai-eng-baseline@0.6.0`, including:

- Delivery process and role responsibilities ([Requirement Delivery Process](docs/规则约束/需求交付流程规范.md), `.claude/agents` (Claude Code) and `.opencode/agents` (OpenCode))
- Machine checks: stale claims and document freshness, Markdown addition approval, issue ledger, documentation links, gate execution and run records, red-team audit and metrics for done batches
- Document skeleton: requirement batches, current technical status, decision ledger, glossary, journey map, and issue ledger

For onboarding, upgrades, and local customization, see the baseline repository's adoption guide and upgrade & version governance documentation.
