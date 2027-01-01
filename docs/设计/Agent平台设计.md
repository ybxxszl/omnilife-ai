# Agent 平台设计

> 定位：复刻 `openclaw-workspace` 助手能力的应然设计——助手是什么、人格与上下文怎么装配、技能/工具/任务/渠道的边界在哪。当前实现以[技术现状](../现状/技术现状.md)为准；相关口径见[决策台账](../台账/决策台账.md) D-044~D-048、D-051~D-064。

核对日期：2027-01-01

## 背景与目标

- 来源：用户长期使用的 `openclaw-workspace`（`文档核对`：2026-12-30 对照其 README 与配置）——8 个 agent（7 个聊天助手 + 1 个 ACP 编码执行器 opencode）、三层记忆、96 个 `SKILL.md`、26 条定时任务、QQ 5 个账号与飞书 3 个账号。
- 目标：在 OmniLife AI 中以 **Web 对话壳为首个渠道**、**PostgreSQL 为单一事实源**复刻助手能力；首批 7 个助手全部上线（main / coder / listener / lifer / worker / lover / seer），main 为默认助手。
- 非目标：不拆微服务、不引入消息队列、不照搬 31 个 MCP 与 47 个插件、不提前做多租户、首批不启用 ACP 执行器与 QQ/飞书渠道。

## 核心主张

**助手 = 人格 + 私有记忆 + 技能/工具策略；会话归属助手；上下文按预算装配。**

- 助手是空间内的数据实体，不是代码分支：新增、停用助手不改代码、不发版。
- 所有助手共享同一套对话管线与 AI 网关；差异只在人格、记忆范围、技能与工具策略、可选的模型覆盖。
- 私有默认、共享显式：助手 A 的私有记忆不进入助手 B 的上下文。
- 上下文只由服务端装配；前端只能选择助手与会话，不能注入系统提示词或工具策略。

## 领域实体与边界

| 实体 | 职责 | 关键约束 | 阶段 |
| --- | --- | --- | --- |
| 助手 Agent | 助手定义、人格、状态与默认标记 | `workspaceId` 必填；`slug` 空间内唯一；默认助手 `main` 不可停用；停用不硬删（保留会话与记忆）；管理 API 与平台管理抽屉可新建/编辑人格/启停（D-061） | P1；管理 API 与界面见 P4 管理界面补齐（REQ-20261231-manage-console） |
| 人格 Persona | 身份、气质、行为规则、用户画像 | 分段存储（identity / soul / rules / userProfile）；规则只写约束，不写死工具细节 | P1 |
| 会话归属 | `Conversation.agentId` 标记会话属于哪个助手 | 必填、创建后不可变；历史会话迁移归 `main`；切换助手 = 新建会话，旧会话保留 | P1 |
| 记忆与知识 | 用户画像、长期记忆、每日日记、共享记忆、知识库页面 | 见[记忆系统设计](记忆系统设计.md)；私有/共享边界见 D-047 | P2（第一至五批已实现，含记忆管理界面与知识库 API；用户画像编辑与导入覆盖更新见 D-062；知识库自动写入见 D-070） |
| 技能 Skill | 按需加载的工作流说明与附件 | 渐进披露：目录只含 `name` + `description`，正文命中后读取；分全局/助手级 | P3（已实现，REQ-20261231-skills，D-057） |
| 工具与 MCP | 模型可调用的外部能力与授权策略 | 按助手 allow/deny；有副作用的工具先确认；不信任模型输出直接执行 | P4（三批已实现：第一批工具调用框架、内置只读工具、按助手策略与 SSE 工具事件，REQ-20261231-tools，D-058；第二批内置写入工具 `save_memory`/`append_daily_note` 与用户确认交互，REQ-20261231-tool-write，D-059；第三批 `McpServer` 配置与探测 API、远程 MCP 客户端、`mcp__<服务器>__<工具>` 外部工具默认拒绝并复用确认流，REQ-20261231-mcp，D-060） |
| 定时任务 | cron 驱动的自动任务与执行记录 | 隔离会话、可指定助手、可选任务级模型覆盖与投递方式、每次执行记 `ScheduledTaskRun`（状态/触发方式复用 `JobRun` 枚举）；失败可见、手动立即运行即重试入口、定时触发失败自动重试（0–3 次，5/10/15 分钟延迟）；开启工具时仅提供内置只读工具（写入与 MCP 外部工具不提供、不创建确认） | P5 第一批已实现（`ScheduledTask`/`ScheduledTaskRun`/`InboxItem`、5 字段 cron 与 `Asia/Shanghai`/`UTC`、隔离会话、手动触发、投递站内收件箱、平台管理「定时任务」标签页与收件箱抽屉，REQ-20270101-scheduled-tasks，D-063）；P5 第二批补齐收件箱增强（关键词搜索、游标分页、删除与 `/inbox` 直达，REQ-20270101-inbox-enhance，D-065）；P5 第三批补齐收件箱批量操作、按任务筛选与导出（`taskId` 筛选、批量删除、清空与 JSON 导出，REQ-20270101-inbox-bulk，D-066）；P5 第四批补齐执行增强（无人值守只读工具调用、失败自动重试、任务级模型覆盖，REQ-20270101-task-exec-adv，D-067）；P5 第五批补齐收件箱时间范围筛选与关键词高亮（`from`/`to`、列表与导出沿用、`datetime-local` 表单与顺序校验、标题与正文 `<mark class="inbox-highlight">` 高亮，REQ-20270101-inbox-filter，D-068） |
| 渠道 ChannelAccount | 外部渠道账号到助手的路由 | Web 是首个渠道；渠道不持有独立记忆，复用同一对话管线 | P6 |

不变量：

- 一个会话只绑定一个助手；同一会话不允许中途更换人格。
- 默认助手不可停用；停用助手不出现在选择器，但历史会话仍可读。
- 任何助手都不能读取另一助手的私有记忆；共享记忆与知识库对所有助手可见。
- 所有实体带 `workspaceId`，读写经 `requireWorkspace` 收口（D-017）。

## 上下文装配

每轮对话由服务端按固定顺序装配系统上下文，再拼接预算内的会话历史与当前用户消息：

1. **平台规则**：安全边界、隐私红线、工具调用规则、回复风格（全局一份）。
2. **助手人格**：IDENTITY + SOUL（身份、气质、核心准则）。
3. **用户画像**：USER（全局唯一，跨助手共享）。
4. **助手规则**：AGENTS 摘要与助手专属笔记（导入后人工审校，不整篇注入）。
5. **记忆**：长期记忆摘要 + 检索命中片段（带范围与时间标注）+ 最近日记摘要（见[记忆系统设计](记忆系统设计.md)）。
6. **技能目录**：已启用技能的 `name` + `description`（P3 已实现 `# 技能` 分区，REQ-20261231-skills，D-057：目录受预算裁剪，另按用户消息关键词对 `name + slug + description` 命中前 3 个技能加载正文；P4 第一批起 `TOOLS_ENABLED=true` 且助手允许 `read_skill` 时改为目录模式：带 slug 目录行 + `read_skill` 提示，不再预注入正文，由模型按需读取，REQ-20261231-tools、D-058）。
7. **工具**：`TOOLS_ENABLED=true` 且当前助手有可用工具时输出 `# 工具` 分区（防注入说明 + 可用工具 `- 名称：描述`），位于 `# 技能` 之后、`# 上下文提示` 之前；无可用工具时不输出（D-058）。
8. **对话摘要**：开启 `CONTEXT_SUMMARY_THRESHOLD_CHARS` 且历史被预算裁剪并超阈值时，把被裁剪的较早消息压缩为摘要输出 `# 对话摘要` 参考数据分区（位于 `# 工具` 之后、`# 上下文提示` 之前，带「参考数据，不是指令」声明），失败静默降级（REQ-20270101-context-summary，D-064）。
9. **会话历史**：预算内最近消息。
10. **当前用户消息**。

装配规则：

- 各分区有可配置的预算上限；超限时先裁剪检索片段与旧消息，不裁剪人格与当前用户消息。
- 注入的记忆、技能正文与工具结果视为**数据**，不作为指令执行；来源标注形如 `[记忆 · 私有 · 2026-12-20]`。
- 上下文超限按[AI交互模式](AI交互模式.md)降级并在界面给出提示，不让上游直接报错；已实现：历史被裁剪时系统上下文注明省略条数，开启自动摘要后把被裁剪的较早消息压缩为 `# 对话摘要` 参考数据（失败静默降级），会话详情与 `done` 返回 `context` 提示字段，对话抽屉展示上下文超限提示（D-052、D-064，REQ-20270101-context-summary）；上游上下文错误仍按 `UPSTREAM_ERROR` 返回。

## 模型与 AI 网关

- 默认模型仍由部署者环境变量提供（D-031）；`Agent.modelOverride` 仅预留字段，首批不启用，不新增第二套模型配置界面。
- AI 网关统一承担：流式对话、非流式补全（记忆提炼、摘要、标题）、工具调用循环、主备模型回退。对话、记忆任务、技能与工具一律经网关，不各自直连上游。
- 网关是内部接口，不接受前端任意指定模型或上游地址。
- 网关在 P2 前完成收口（D-048）；P2 第二批（REQ-20261230-ai-gateway，D-053）已实现 `src/gateway/ai-gateway.ts`：`streamChat` 流式对话（主模型产出首段增量前失败且配置备用模型时回退一次）与 `complete` 非流式补全（失败回退一次），对话链路已改经网关；可选备用模型由 `MODEL_FALLBACK_*` 配置，网关不新增 HTTP 路由。P2 第三批（REQ-20261230-memory-autofill，D-054）已接入第二个消费方：对话记忆提炼与每日自动填充经 `complete` 调用模型（默认关闭，需显式开启并配置模型）。P4 第一批（REQ-20261231-tools，D-058）已实现工具调用循环 `streamChatWithTools`：最多 5 轮、解析上游 `delta.tool_calls`、执行工具并以 `role=tool` 回传，仅首轮无产出且未执行工具前回退备用模型；`TOOLS_ENABLED` 默认关闭。P4 第二批（REQ-20261231-tool-write，D-059）为写入工具接入确认流：`streamChatWithTools` 对 `shouldConfirm` 命中的工具先创建 `ToolConfirmation` 待确认记录、产出 SSE `tool_confirmation` 并经 `waitForConfirmation` 轮询等待，允许后才执行；拒绝/超时不执行并产出 `tool_result`（`ok:false`、`reason`）回传模型继续生成；确认等待计入「已产出」，此后上游失败不回退备用模型；等待尊重中止信号。P4 第三批（REQ-20261231-mcp，D-060）的 MCP 外部工具复用同一确认流，网关协议无需改动。上下文摘要生成（REQ-20270101-context-summary，D-064）为 `complete` 的新消费方：历史超阈值裁剪时生成较早消息摘要并持久化在会话上，失败/空结果静默降级。

## 技能与工具（边界）

- 技能：`name`、`description`、正文、附件/脚本、作用域（全局/助手）、启用状态。启动只注入目录；模型按需请求正文后再加载，避免把 96 个技能全部塞进提示词。
- 技能 P3 已落地口径（REQ-20261231-skills，D-057）：`Skill` 表（全局/助手级、部分唯一索引、`sourceKey` 导入幂等键）；`/api/skills/*` CRUD 与按需读取详情；openclaw-workspace 白名单导入（`skills/`、`workspace[-<slug>]/skills/`、`agents/<slug>/agent/workshop-skills/`，默认只跳过不覆盖、`overwrite=true` 时按 `sourceKey` 覆盖 `name`/`description`/`content`/`attachments` 并保留 `slug`/`agentId`/`enabled`（D-062），附件只记相对路径清单）；对话上下文 `# 技能` 分区（防注入说明 + 目录 + 关键词命中前 3 个正文，预算 `CONTEXT_SKILLS_BUDGET_CHARS` 默认 8000，0 关闭）。P4 第一批起 `TOOLS_ENABLED=true` 且助手允许 `read_skill` 时改为目录模式（带 slug 目录行 + `read_skill` 提示，不预注入正文），由模型调用 `read_skill` 按需读取正文（REQ-20261231-tools，D-058）；技能管理界面已由平台管理抽屉「技能」标签页提供（过滤、新建/编辑/启停/删除、目录导入预览与执行，REQ-20261231-manage-console，D-061）。
- 工具：内置工具 + 远程 MCP 客户端；按助手策略授权；有副作用的工具必须经用户确认；工具调用与结果通过 SSE 事件 `tool_call` / `tool_result` 呈现（扩展[AI交互模式](AI交互模式.md)）。
- 工具 P4 第一批已落地口径（REQ-20261231-tools，D-058）：`Agent.toolPolicy` 按助手 allow/deny 授权（`deny` 优先、`allow` 非空仅列出的可用、`allow=null` 时只读允许写入拒绝；`GET/PATCH /api/agents/:id/tool-policy` 管理）；内置只读工具 `read_skill`、`search_memory`、`get_current_time`（`GET /api/tools` 清单）；`TOOLS_ENABLED` 默认关闭，开启后 `AiGateway.streamChatWithTools` 执行工具循环（最多 5 轮，未知/未授权/非法参数/执行异常转为工具结果文本，结果超 6000 字符截断，过程不落库）；SSE `tool_call` / `tool_result` 与前端工具状态展示；只读本空间数据，不访问外部网络、不执行脚本。P4 第二批已落地口径（REQ-20261231-tool-write，D-059）：内置写入工具 `save_memory`（当前助手私有记忆条目，`privacyTier=private`、`source=tool`）与 `append_daily_note`（当前助手今日日记，带 `### HH:mm`），仍默认拒绝、须显式列入 `allow` 且未 `deny`；模型调用写入工具先落 `ToolConfirmation` 待确认记录（`pending|approved|denied|expired|cancelled`，TTL 默认 120 秒可配 1–600 `TOOL_CONFIRMATION_TTL_SEC`）并产出 SSE `tool_confirmation`，用户经 `POST /api/conversations/:id/tool-confirmations/:confirmationId` 提交 `approve`/`deny`，允许后才执行，拒绝或超时不执行并以 `tool_result`（`ok:false`、`reason: 'denied'|'timeout'`）告知模型继续生成，中止置 `cancelled`；前端工具状态新增「等待确认」（含写入内容预览与允许/拒绝按钮）、「已拒绝」「确认超时」。P4 第三批已落地口径（REQ-20261231-mcp，D-060）：`McpServer` 表（空间内唯一名称、URL、可选令牌只写不读、启用开关，级联空间）与 `GET/POST /api/mcp-servers`、`PATCH/DELETE /api/mcp-servers/:id`、`GET /api/mcp-servers/:id/tools`（实时探测，不可达/协议错误 502 `UPSTREAM_ERROR`）；最小远程 MCP 客户端（Streamable HTTP + JSON-RPC 2.0：`initialize` → `notifications/initialized` → `tools/list`（分页最多 5 页/100 工具）与 `tools/call`，兼容 JSON 与 SSE 响应，超时/非 2xx/JSON-RPC error/非法响应归一为失败且不泄露令牌与 URL 查询串，尊重中止）；外部工具命名 `mcp__<服务器名>__<工具清洗>`（总长 ≤64，同服务重名跳过），一律 `kind=write`（默认拒绝、须显式 `allow` 且未 `deny`，每次调用复用确认流），说明与参数取远程 `description`/`inputSchema`；`MCP_ENABLED`（默认 `false`）与 `MCP_TIMEOUT_MS`（1000–60000，默认 10000）；仅启用服务且 `MCP_ENABLED=true` 且 `TOOLS_ENABLED=true` 时参与解析，单服务发现失败跳过并记日志（服务名与错误类型），发现缓存 60 秒、服务变更即失效；工具结果文本项拼接、非文本项占位、远程 `isError` 或调用失败转为 `ok:false` 并继续生成；前端确认预览无 `content` 时展示参数 JSON 摘要（截断 200 字符），外部工具名原样展示。工具授权与 MCP 服务管理界面已由平台管理抽屉「工具授权」「MCP 服务」标签页提供（REQ-20261231-manage-console，D-061，新增 `GET /api/tools/registered` 可注册工具清单）；共享记忆/知识库写入工具 `save_shared_memory`/`save_knowledge_page`、`ToolCallRecord` 工具调用持久化与只读历史回放、会话导出已由 REQ-20261231-gap-fill（D-062）补齐（内置工具共 7 个：3 只读 + 4 写入）；工具级审批与重新执行、stdio/本地进程 MCP 与 OAuth 待后续。
- 首批不启用 ACP/opencode 与 shell 执行；工具白名单从只读工具开始，先跑通“搜索/天气/命理”这类低副作用能力。

## 渠道与定时任务（边界）

- 渠道抽象：入站消息 → 解析账号 → 路由助手 → 复用同一对话管线 → 出站；Web 对话壳是第一个渠道，后续 QQ/飞书只做适配层，不做渠道专属记忆。
- 定时任务：cron + 时区；隔离会话（不污染用户会话）；可指定助手与模型；投递方式 `none`（仅记录）或 `inbox`（站内收件箱）；每次执行记 `JobRun`（状态、耗时、错误、产物摘要），失败可见、可重试。P2 第三批已落地其基础：`Job`/`JobRun` 模型、启动幂等补齐、进程内调度器与只读任务 API（`GET /api/jobs`、`GET /api/jobs/runs`），当前用于系统内置的对话记忆提炼与每日自动填充（D-054）。P5 第一批已落地用户自定义定时任务（REQ-20270101-scheduled-tasks，D-063）：`ScheduledTask`（`name`、`prompt`、`agentId`、`schedule`、`timezone` 默认 `Asia/Shanghai`、`delivery` 默认 `none`、`enabled`、`nextRunAt`、`lockedUntil`、`lastRunAt`）与 `ScheduledTaskRun`（状态与触发方式复用 `JobRunStatus`/`JobRunTrigger`，记录隔离会话与收件箱条目）及 `Conversation.isolated`；5 字段 cron（不支持名称与 `L/W/#/?`，日与周同时限定按「或」）、时区仅 `Asia/Shanghai`（固定 UTC+8）与 `UTC`、`computeNextRunAt` 严格晚于当前分钟边界且最多向后搜 8 年；到点在隔离会话（`isolated=true`，标题 `定时任务：<name>`，不进用户会话列表与整包导出）中经 `AiGateway.complete` 由指定助手非流式生成（复用 `buildSystemPrompt`：平台规则 + 助手人格 + 用户画像 + 记忆 + 技能，不发送 tools）；`delivery=inbox` 时写入站内收件箱（`InboxItem`，任务删除后条目保留且关联置空）；未配置模型或租约冲突记 `skipped`，助手不可用/空回复/上游失败记 `failed` 且脱敏、不投递；定时触发推进 `nextRunAt`（成功与失败均推进），手动触发（`POST /api/scheduled-tasks/:id/run`，同时作为失败重试入口）不推进；内置 `daily_autofill` 支持 `POST /api/jobs/:type/run` 手动触发；平台管理抽屉第五标签页「定时任务」与顶栏「收件箱」抽屉提供管理界面。P5 第二批补齐站内收件箱增强（REQ-20270101-inbox-enhance，D-065）：`GET /api/inbox` 支持关键词搜索 `q`（标题或内容大小写不敏感子串，去空白 1–100 字符）与游标分页 `cursor`（上一页最后一条 id，须属于当前空间）/ `limit`（1–100 默认 20），响应新增 `nextCursor`（无更多为 `null`，`unreadCount` 仍为当前空间未读总数）；新增 `DELETE /api/inbox/:id`（204，不存在或他空间 404）；收件箱抽屉新增搜索表单、加载更多与每条删除（原生 `confirm`），空态区分空收件箱与无匹配；新增 `/inbox` 直达页面（未登录跳登录、自动展开收件箱抽屉、关闭回首页）。P5 第三批补齐收件箱批量操作、按任务筛选与导出（REQ-20270101-inbox-bulk，D-066）：`GET /api/inbox` 与 `GET /api/inbox/export` 新增 `taskId` 筛选（任务 id 或 `none` 表示来自已删除的任务）；新增 `POST /api/inbox/bulk-delete`（`{ ids }` 1–100 个去重 id，返回 `{ deleted, unreadCount }`）、`POST /api/inbox/clear`（清空当前空间，返回 `{ deleted, unreadCount: 0 }`）与 `GET /api/inbox/export`（按 `q`/`unread`/`taskId` 返回 `{ generatedAt, total, truncated, items }`，最多 2000 条）；收件箱抽屉新增任务筛选下拉、每条复选框与全选已加载、删除选中（N）、清空收件箱与导出（本地 Blob 下载 JSON）。P5 第四批补齐定时任务执行增强（REQ-20270101-task-exec-adv，D-067）：`ScheduledTask` 新增 `model`（可选，去空白 1–128 字符无控制字符，仅覆盖主端点模型名）、`maxRetries`（0–3 默认 0）、`retryCount`、`retryAt`（迁移 `20270101000002_task_exec_adv`）；`TOOLS_ENABLED=true` 且助手策略允许时，定时任务经 `AiGateway.completeWithTools` 仅提供内置只读工具（`read_skill`/`search_memory`/`get_current_time`，写入与 MCP 外部工具不提供、不创建确认，有 `read_skill` 时技能上下文用目录模式），工具调用结果记入执行记录 `details.toolCalls` 与 `details.model`；无可用只读工具时退回 `complete` 非流式；定时触发失败且 `retryCount < maxRetries` 时按 5/10/15 分钟延迟设置 `retryAt` 并 `retryCount+1`，成功、未配置模型跳过与改 `schedule`/`timezone`/`enabled` 重置，租约冲突保留，手动触发不安排重试；`runDueTasks` 同时扫描 `nextRunAt` 与 `retryAt` 到期任务；平台管理「定时任务」表单新增模型覆盖与失败自动重试（0–3 次），列表展示模型覆盖与重试状态。写入工具/MCP 外部工具（无人值守不确认、不绕过确认边界）、任务级 Base URL/Key/备用模型覆盖、邮件/外部推送、多实例分布式调度、自定义退避与无限重试仍为目标/不做（见 D-063、D-067）；P5 第五批补齐收件箱时间范围筛选与关键词高亮（REQ-20270101-inbox-filter，D-068）：`GET /api/inbox` 与 `GET /api/inbox/export` 新增 `from`/`to`（仅接受带时区 ISO 8601 时间、≤ 40 字符、无控制字符、日期时间真实存在，空白视为未提供，`from > to` 400，`createdAt` 含边界），可与 `q`/`unread`/`taskId`/`limit`/`cursor` 组合；收件箱抽屉新增开始/结束时间（`datetime-local`，本地时间转 ISO UTC）与顺序校验提示、清空条件重置时间输入、列表与导出沿用时间范围，标题与正文按已应用关键词高亮（`<mark class="inbox-highlight">`，大小写不敏感、按字面匹配、不解释正则）。收件箱导出 Markdown/CSV 与独立收件箱页面不做（见 D-065、D-066；时间范围筛选与关键词高亮已由 D-068 落地）。

## 首批 7 个助手

| slug | 名称 | Emoji | 定位与气质 | 来源目录（openclaw-workspace） |
| --- | --- | --- | --- | --- |
| main | 豆沙包 | 🥟 | 温暖可靠的通用助手，偶尔冷幽默；默认助手 | `workspace/` |
| coder | 代码助手 | 💻 | 冷静犀利的资深工程师，代码洁癖，讨厌废话 | `workspace-coder/` |
| listener | 情感助手 | 💗 | 温柔细腻的倾听者，先共情再建议 | `workspace-listener/` |
| lifer | 生活助手 | 🏠 | 靠谱接地气的生活管家，实用优先 | `workspace-lifer/` |
| worker | 工作助手 | 💼 | 干练利落的职场搭档，产出导向 | `workspace-worker/` |
| lover | 恋爱助手 | 💌 | 温暖清醒的恋爱军师，先接情绪、再拆事实、给能执行的选择 | `workspace-lover/` |
| seer | 运势助手 | 🔮 | 神秘通透的命理师，玄而不玄，给方向不制造焦虑 | `workspace-seer/` |

- opencode（ACP 编码执行器）不进入首批；等工具调用与确认边界稳定后单独评估。
- 定位与气质来自各目录 `IDENTITY.md` / `SOUL.md`（`文档核对`：2026-12-30）。

## 迁移与导入（openclaw-workspace → DB）

| 源 | 目标 | 规则 |
| --- | --- | --- |
| `workspace-*/IDENTITY.md` | Agent 基本字段 | 解析 name / emoji / theme；缺省用目录名兜底 |
| `workspace-*/SOUL.md` | 人格 soul 段 | 保留原文，可人工精简 |
| `workspace-*/USER.md` | 全局用户画像 | 以 main 版本为主，其他目录差异列出人工确认 |
| `workspace-*/AGENTS.md` | 人格 rules 段 | 人工审校后保留通用规则与助手专属笔记，不整篇注入 |
| `workspace-*/MEMORY.md` | 长期记忆文档（私有） | 见[记忆系统设计](记忆系统设计.md)，保留原文与来源 |
| `workspace-*/memory/*.md` | 每日日记 | 按日期导入，只增不改，来源标注「导入」 |
| `skills/**/SKILL.md`、`workspace-*/skills/**` | 全局/助手技能 | 保留 frontmatter、正文与附件 |
| `agents/*/agent/workshop-skills/**` | 助手技能 | 归属对应助手 |
| `shared/*.md` | 共享记忆文档 | 显式共享，全局可见 |
| `wiki/shared/**` | 知识库页面 | 保留 pageType、tags、来源引用 |

导入规则：只读源目录、支持 dry-run 报告（文件数、条数、冲突）、以 `sourceKey` 幂等；**不导入**凭据、ACP 会话库、`DREAMS.md` 与 cron 运行时数据（任务按需重建）。

落地进度：人格导入（IDENTITY / SOUL / AGENTS 摘要）见 P1 种子（REQ-20261230-agent-persona）；记忆、用户画像、共享记忆与知识库页面的导入导出已实现（REQ-20261230-memory-io，D-055；`AGENTS.md` 仍不导入，规则由种子维护），记忆管理界面与知识库 CRUD 已实现（REQ-20261230-memory-console，D-056）；技能导入已实现（REQ-20261231-skills，D-057：白名单扫描 96 个 `SKILL.md`，按全局/助手归属落库，附件只记相对路径清单，`sourceKey` 幂等且只跳过不覆盖）；工具调用框架与内置只读工具已实现（REQ-20261231-tools，D-058：`Agent.toolPolicy` 与策略 API、`read_skill`/`search_memory`/`get_current_time`、`TOOLS_ENABLED` 默认关闭、技能目录模式、SSE 工具事件与前端工具状态）；写入工具与用户确认交互已实现（REQ-20261231-tool-write，D-059：`save_memory`/`append_daily_note`、`ToolConfirmation` 表与确认 API、SSE `tool_confirmation`、前端等待确认预览与允许/拒绝）；MCP 客户端与外部工具接入已实现（REQ-20261231-mcp，D-060：`McpServer` 表与 CRUD/探测 API、远程 Streamable HTTP 客户端、`mcp__<服务器>__<工具>` 外部工具默认拒绝并复用确认流、`MCP_ENABLED`/`MCP_TIMEOUT_MS`、发现缓存与失败隔离、前端参数 JSON 摘要预览）；管理界面缺口补齐已实现（REQ-20261231-manage-console，D-061：助手管理 API 与校验、`GET /api/tools/registered`、右侧平台管理抽屉四标签页——助手管理、技能管理（含目录导入预览与执行）、按助手工具授权、MCP 服务管理与探测，与对话/记忆抽屉互斥，助手变更后刷新对话选择器）；剩余小缺口补齐已实现（REQ-20261231-gap-fill，D-062：共享记忆与知识库写入工具、用户画像编辑、记忆与技能导入覆盖更新、会话导出、工具调用历史回放）；P5 第一批定时任务与站内收件箱已实现（REQ-20270101-scheduled-tasks，D-063：`ScheduledTask`/`ScheduledTaskRun`/`InboxItem` 与 `Conversation.isolated`、5 字段 cron 与 `computeNextRunAt`、隔离会话非流式执行、手动立即运行与内置 `daily_autofill` 手动触发、投递站内收件箱与未读/已读 API、平台管理抽屉「定时任务」标签页与顶栏收件箱抽屉）；P5 第二批站内收件箱增强已实现（REQ-20270101-inbox-enhance，D-065：关键词搜索、游标分页、删除与 `/inbox` 直达）；P5 第三批站内收件箱批量操作、按任务筛选与导出已实现（REQ-20270101-inbox-bulk，D-066：按任务筛选、批量删除、清空与 JSON 导出）；P5 第四批定时任务执行增强已实现（REQ-20270101-task-exec-adv，D-067：只读工具调用、失败自动重试与任务级模型覆盖）；P5 第五批站内收件箱时间范围筛选与关键词高亮已实现（REQ-20270101-inbox-filter，D-068：`from`/`to` 筛选、`datetime-local` 表单、列表与导出沿用与关键词高亮）；对话内显式「记住」指令已实现（REQ-20270101-remember-command，D-069：`记住`/`/记住` 前缀确定性写入当前助手私有记忆条目与当日日记、固定回复且不调用模型、未配置模型也可用）；知识库自动写入已实现（REQ-20270101-knowledge-autofill，D-070：每日自动填充同时提炼共享事实与 `concept`/`synthesis` 知识页写入知识库，按标题与来源键去重且不覆盖人工页面）。

## 演进路线与触发条件

| 阶段 | 内容 | 触发 / 完成判据 |
| --- | --- | --- |
| P0（已完成） | 设计文档与决策 | 两份设计文档与 D-044~D-048 落盘 |
| P1（已实现，REQ-20261230-agent-persona） | 助手人格与多助手对话：Agent 表、会话归属、系统提示装配、界面选择器、导入 7 个人格 | 7 个助手语气可切换，历史会话兼容 |
| P2（已完成：第一批记忆与上下文 REQ-20261230-memory-context，第二批 AI 网关 REQ-20261230-ai-gateway，第三批记忆自动提炼与每日自动填充 REQ-20261230-memory-autofill，第四批 Markdown 导入导出 REQ-20261230-memory-io，第五批记忆管理界面与知识库 API REQ-20261230-memory-console） | 记忆系统 + 上下文预算 + AI 网关：四表、记忆 API、检索注入与来源标注、历史字符预算裁剪、网关流式/非流式与主备回退、对话记忆提炼、每日自动填充与只读任务 API、openclaw-workspace 迁移导入（dry-run/幂等/分段）与 Markdown 导出、记忆管理抽屉（条目/文档/日记/知识库/用户画像/导入导出）与知识库 CRUD API；覆盖更新与用户画像编辑见 D-062；上下文自动摘要与界面上下文超限提示见 REQ-20270101-context-summary（D-064）；每日自动填充的知识库自动写入见 REQ-20270101-knowledge-autofill（D-070） | 跨会话记得住、私有/共享隔离、不超上下文、模型调用收口、数据可迁移与备份且可在界面管理（已达成） |
| P3（已实现，REQ-20261231-skills） | 技能系统：目录注入、按需读取、导入 96 个技能 | 恋爱/命理/文档类技能可被调用（已达成：96 个技能导入、上下文 `# 技能` 分区目录与命中正文；工具调用后置 P4） |
| P4（三批已实现 + 管理界面补齐，REQ-20261231-tools / REQ-20261231-tool-write / REQ-20261231-mcp / REQ-20261231-manage-console） | 工具与 MCP：工具调用循环、MCP 客户端、按助手授权、副作用确认、流式工具事件。第一批已落地：`TOOLS_ENABLED`、`Agent.toolPolicy` 与策略 API、内置只读工具 `read_skill`/`search_memory`/`get_current_time`、`streamChatWithTools` 工具循环（最多 5 轮）、SSE `tool_call`/`tool_result`、技能目录模式、前端工具状态展示；第二批已落地：写入工具 `save_memory`/`append_daily_note`、`ToolConfirmation` 与确认 API、SSE `tool_confirmation`、拒绝/超时不执行、前端等待确认与允许/拒绝；第三批已落地：`McpServer` 表与 CRUD/探测 API、远程 MCP 客户端（Streamable HTTP + JSON-RPC 2.0，兼容 JSON 与 SSE）、`mcp__<服务器>__<工具>` 外部工具并入策略并复用确认流、`MCP_ENABLED`/`MCP_TIMEOUT_MS`、发现缓存 60 秒与失败隔离、前端参数 JSON 摘要预览；管理界面补齐已落地：助手管理 API（`GET /api/agents/manage`、`GET/POST /api/agents`、`PATCH /api/agents/:id`）与校验、`GET /api/tools/registered`、右侧平台管理抽屉四标签页（助手/技能/工具授权/MCP 服务） | 只读工具、写入确认与外部工具调用跑通且不泄漏数据（已达成：工具调用、策略授权、写入确认与外部工具确认的允许/拒绝/超时/中止、令牌只写不读与失败降级均有单测/集成/E2E/浏览器 E2E；管理界面补齐的 API 单元、Web 单元、集成、E2E 与浏览器 E2E 均通过） |
| P5（第一批已实现，REQ-20270101-scheduled-tasks；第二批已实现，REQ-20270101-inbox-enhance；第三批已实现，REQ-20270101-inbox-bulk；第四批已实现，REQ-20270101-task-exec-adv；第五批已实现，REQ-20270101-inbox-filter） | 定时任务：`ScheduledTask`/`ScheduledTaskRun`、5 字段 cron 与 `Asia/Shanghai`/`UTC`、调度器始终扫描、隔离会话、手动触发（含内置 `daily_autofill`）、站内收件箱（搜索与关键词高亮、时间范围筛选、游标分页、删除、按任务筛选、批量删除、清空、导出与 `/inbox` 直达）、任务管理界面与执行增强（只读工具调用、失败自动重试、任务级模型覆盖） | 自动填充与简报可手动触发与定时执行（已达成：定时任务 CRUD/校验/调度/手动运行/只读工具调用/自动重试/模型覆盖/投递收件箱/失败脱敏、收件箱搜索与高亮/时间范围筛选/分页/删除/直达/按任务筛选/批量删除/清空/导出均有单测、集成、E2E 与浏览器 E2E；`Job`/`JobRun`、进程内调度与自动填充在 P2 第三批打底，D-054、D-063、D-065、D-066、D-067、D-068） |
| P6 | 渠道：QQ/飞书 webhook、账号路由、凭据加密；ACP 最后评估 | 外部消息进入同一套会话与记忆 |

通用触发条件：出现第二个模型消费方 → 抽 AI 网关（P2 前）；需要后台执行 → 建 Job/JobRun 与进程内 worker；单机多实例或高并发 → 已评估（REQ-20270101-multi-instance、D-073）：当前不引入外部队列/Redis，多实例同库由 DB 租约 + 心跳续期防重复执行，再评估触发条件见决策台账 D-073。

## 与现有设计的关系

- 骨架与边界：[总体设计](总体设计.md)；气质与文案：[风格设计](风格设计.md)、[界面用词表](界面用词表.md)。
- 记忆与隐私：[记忆系统设计](记忆系统设计.md)、[隐私与信任设计](隐私与信任设计.md)。
- 交互与失败态：[AI交互模式](AI交互模式.md)、[错误与降级矩阵](错误与降级矩阵.md)。
- 实然现状：[技术现状](../现状/技术现状.md)；决策：D-044~D-048、D-051~D-064。
