# 需求与交付批次

本目录存放需求说明书与交付批次记录。一个编号一个文件；已有编号继续沿用，不新建同义文件（新增路径需按 Markdown 审批流程登记）。

## 编号约定

- `REQ-YYYYMMDD-短名`：需求 / 功能 / 重构。
- `BUG-YYYYMMDD-短名`：缺陷修复。
- `CR-YYYYMMDD-短名`：变更请求 / 规则或流程调整。

## 批次记录要求

- 文件开头附近必须有状态行：`状态：draft`（供 `scripts/gate.mjs` 与抽检识别）。
- 状态只由主会话修改：`draft → confirmed → in-dev → reviewed → done`；取消写 `rejected` 并注明日期与原因。
- 每批次包含：背景与目标、范围与不做的事、验收场景、待确认问题（一次确认）、实现与测试位置、审查记录、验证结果、提交链接。
- **骨架先行**：开工前先写批次骨架（编号、标题、状态 `draft`、背景与范围占位），再补细节。
- **增量回填**：每完成一步（实现、测试、审查、门禁）当场回填对应小节，不凭记忆最后补。
- **中止留痕**：中止或取消时把已完成部分填进骨架并标注「中止于 XX」；取消写 `rejected` 并注明日期与原因。未写完的记录不得宣告完成。
- 模板见[_template.md](_template.md)；小改动可精简，但状态、验收、审查记录与验证结果不可省。

## 索引

| 编号 | 标题 | 类型 | 状态 | 日期 | 交付记录 |
| --- | --- | --- | --- | --- | --- |
| REQ-20261227-account-workspace | 账号与个人空间（第一阶段域一） | REQ | done | 2026-12-27 | [REQ-20261227-account-workspace.md](REQ-20261227-account-workspace.md) |
| CR-20261228-env-config | 本地启动配置外置（包内 .env 模板与加载方式） | CR | done | 2026-12-28 | [CR-20261228-env-config.md](CR-20261228-env-config.md) |
| REQ-20261228-chat-hub | 第一阶段域二「AI 对话中心」（模型配置、会话与消息、流式回复） | REQ | done | 2026-12-28 | [REQ-20261228-chat-hub.md](REQ-20261228-chat-hub.md) |
| BUG-20261228-dev-web-stale-next | `pnpm dev:web` 复用生产构建 `.next` 报模块缺失（本地启动脚本清理守卫） | BUG | done | 2026-12-28 | [BUG-20261228-dev-web-stale-next.md](BUG-20261228-dev-web-stale-next.md) |
| CR-20261228-model-env-drawer | 大模型配置改用 API 环境变量、对话界面改为右侧抽屉 | CR | done | 2026-12-28 | [CR-20261228-model-env-drawer.md](CR-20261228-model-env-drawer.md) |
| CR-20261229-quality-gaps | 补齐浏览器 E2E、真实服务商联调、ESLint 门禁与失败语义四项质量缺口 | CR | done | 2026-12-29 | [CR-20261229-quality-gaps.md](CR-20261229-quality-gaps.md) |
| CR-20261229-arch-hardening | 架构加固：文档口径、共享 SSE 包、DB 级生成锁与节流、Docker 编排、代码健壮性 | CR | done | 2026-12-29 | [CR-20261229-arch-hardening.md](CR-20261229-arch-hardening.md) |
| CR-20261229-docs-condense | 现行文档整理：结构重组、精简内容、提炼要点 | CR | done | 2026-12-29 | [CR-20261229-docs-condense.md](CR-20261229-docs-condense.md) |
| CR-20261230-design-docs | 建立设计文档体系：产品原则、总体设计、风格设计与专项设计 | CR | done | 2026-12-30 | [CR-20261230-design-docs.md](CR-20261230-design-docs.md) |
| CR-20261230-agent-runtime-design | Agent 平台与记忆系统设计（复刻 openclaw-workspace 能力） | CR | done | 2026-12-30 | [CR-20261230-agent-runtime-design.md](CR-20261230-agent-runtime-design.md) |
| REQ-20261230-agent-persona | P1 助手人格与多助手对话（7 助手种子、会话归属、上下文装配、界面选择器） | REQ | done | 2026-12-30 | [REQ-20261230-agent-persona.md](REQ-20261230-agent-persona.md) |
| REQ-20261230-memory-context | P2 第一批：分层记忆存储与检索注入、上下文预算裁剪 | REQ | done | 2026-12-30 | [REQ-20261230-memory-context.md](REQ-20261230-memory-context.md) |
| REQ-20261230-ai-gateway | P2 第二批：AI 网关收口与主备模型回退 | REQ | done | 2026-12-30 | [REQ-20261230-ai-gateway.md](REQ-20261230-ai-gateway.md) |
| REQ-20261230-memory-autofill | P2 第三批：记忆自动提炼与每日自动填充（Job/JobRun、进程内调度、只读任务 API） | REQ | done | 2026-12-30 | [REQ-20261230-memory-autofill.md](REQ-20261230-memory-autofill.md) |
| REQ-20261230-memory-io | P2 第四批：记忆 Markdown 导入导出（openclaw-workspace 迁移、dry-run 报告、幂等与导出备份） | REQ | done | 2026-12-30 | [REQ-20261230-memory-io.md](REQ-20261230-memory-io.md) |
| REQ-20261230-memory-console | P2 第五批：记忆管理界面与知识库 API（浏览编辑、导入预览确认与导出下载） | REQ | done | 2026-12-30 | [REQ-20261230-memory-console.md](REQ-20261230-memory-console.md) |
| REQ-20261231-skills | P3 技能系统（技能存储与目录注入、按需读取、openclaw-workspace 技能导入） | REQ | done | 2026-12-31 | [REQ-20261231-skills.md](REQ-20261231-skills.md) |
| REQ-20261231-tools | P4 第一批：工具调用框架、内置只读工具与按助手授权 | REQ | done | 2026-12-31 | [REQ-20261231-tools.md](REQ-20261231-tools.md) |
| REQ-20261231-tool-write | P4 第二批：写入工具与用户确认交互（`save_memory`/`append_daily_note`、`ToolConfirmation`、SSE `tool_confirmation` 与确认 API、前端允许/拒绝） | REQ | done | 2026-12-31 | [REQ-20261231-tool-write.md](REQ-20261231-tool-write.md) |
| REQ-20261231-mcp | P4 第三批：MCP 客户端与外部工具接入（`McpServer` 表与 CRUD/探测 API、远程 Streamable HTTP 客户端、`mcp__<服务器>__<工具>` 外部工具与确认流、前端参数 JSON 摘要预览） | REQ | done | 2026-12-31 | [REQ-20261231-mcp.md](REQ-20261231-mcp.md) |
| REQ-20261231-manage-console | 管理界面缺口补齐：平台管理抽屉（助手/技能/工具授权/MCP 服务）与助手管理 API、可注册工具清单 | REQ | done | 2026-12-31 | [REQ-20261231-manage-console.md](REQ-20261231-manage-console.md) |
| REQ-20261231-gap-fill | 剩余小缺口补齐：共享/知识库写入工具、用户画像编辑、导入覆盖更新、会话导出、工具调用历史回放 | REQ | done | 2026-12-31 | [REQ-20261231-gap-fill.md](REQ-20261231-gap-fill.md) |
| REQ-20270101-scheduled-tasks | P5 第一批：定时任务与站内收件箱（用户自定义 cron 任务、隔离会话执行、手动触发、站内收件箱与任务管理界面） | REQ | done | 2027-01-01 | [REQ-20270101-scheduled-tasks.md](REQ-20270101-scheduled-tasks.md) |
| REQ-20270101-context-summary | 上下文超限界面提示与自动摘要（较早消息摘要注入、历史预算提示字段与对话抽屉提示） | REQ | done | 2027-01-01 | [REQ-20270101-context-summary.md](REQ-20270101-context-summary.md) |
| REQ-20270101-inbox-enhance | P5 第二批：站内收件箱增强（关键词搜索、游标分页、删除与 `/inbox` 直达路由） | REQ | done | 2027-01-01 | [REQ-20270101-inbox-enhance.md](REQ-20270101-inbox-enhance.md) |
| REQ-20270101-inbox-bulk | P5 第三批：站内收件箱批量操作、按任务筛选与导出（批量删除、清空收件箱、`taskId` 筛选与 JSON 导出） | REQ | done | 2027-01-01 | [REQ-20270101-inbox-bulk.md](REQ-20270101-inbox-bulk.md) |
| REQ-20270101-task-exec-adv | P5 第四批：定时任务执行增强（无人值守只读工具调用、失败自动重试与任务级模型覆盖） | REQ | done | 2027-01-01 | [REQ-20270101-task-exec-adv.md](REQ-20270101-task-exec-adv.md) |
| REQ-20270101-inbox-filter | P5 第五批：站内收件箱时间范围筛选与关键词高亮（`from`/`to` 时间筛选、导出沿用、列表与内容关键词高亮） | REQ | done | 2027-01-01 | [REQ-20270101-inbox-filter.md](REQ-20270101-inbox-filter.md) |
| REQ-20270101-remember-command | 对话内「记住」指令（显式保存当前助手私有记忆条目与当日日记、固定回复且不调用模型） | REQ | done | 2027-01-01 | [REQ-20270101-remember-command.md](REQ-20270101-remember-command.md) |
| REQ-20270101-knowledge-autofill | 知识库自动写入（每日自动填充同时提炼共享事实与知识库页面、按标题与来源键去重且不覆盖人工页面） | REQ | done | 2027-01-01 | [REQ-20270101-knowledge-autofill.md](REQ-20270101-knowledge-autofill.md) |
| CR-20270101-backup-guide | 备份与恢复指南：HELP §6.3 数据库逻辑备份与恢复、配置与密钥备份、恢复演练与回滚口径 | CR | done | 2027-01-01 | [CR-20270101-backup-guide.md](CR-20270101-backup-guide.md) |
| REQ-20270101-observability | 可观测性：请求 ID、结构化错误日志与深度健康检查 | REQ | done | 2027-01-01 | [REQ-20270101-observability.md](REQ-20270101-observability.md) |
| REQ-20270101-multi-instance | 多实例调度加固与外部队列评估：租约心跳续期、定时触发租约冲突静默跳过、调度器防重入与外部队列评估结论 | REQ | done | 2027-01-01 | [REQ-20270101-multi-instance.md](REQ-20270101-multi-instance.md) |
| BUG-20270102-ci-browser-e2e-inbox-race | CI 浏览器端到端用例在收件箱筛选步骤超时（用例竞态：loading 禁用按钮吞点击 / 受控输入提交未落 DOM） | BUG | done | 2027-01-02 | [BUG-20270102-ci-browser-e2e-inbox-race.md](BUG-20270102-ci-browser-e2e-inbox-race.md) |
| REQ-20270102-ui-ia-copy | 界面信息架构收敛与错误文案收口（P1：首页 3 入口 + 摘要条、对话抽屉加宽与窄屏折叠、收件箱筛选折叠、去工程信息、`messages.ts` 统一错误文案） | REQ | done | 2027-01-02 | [REQ-20270102-ui-ia-copy.md](REQ-20270102-ui-ia-copy.md) |
| REQ-20270102-ui-system | 设计系统收口（P2：自定义确认对话框替代原生 `confirm`、8 档字号与令牌、焦点圈闭 hook、消息区播报语义、模型未配置引导卡片与文案收口） | REQ | done | 2027-01-02 | [REQ-20270102-ui-system.md](REQ-20270102-ui-system.md) |
