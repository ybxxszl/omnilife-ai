# REQ-20270101-task-exec-adv P5 第四批：定时任务执行增强（无人值守只读工具调用、失败自动重试与任务级模型覆盖）

状态：done
类型：REQ
日期：2027-01-01
流程级别：A 完整（含数据库迁移、API 与输入校验、网关工具循环非流式聚合、定时任务服务与界面、单元/集成/E2E/浏览器 E2E 与文档同步）

## 背景与目标

- 要解决的问题：D-063 落地定时任务时明确不做「执行启用工具调用（无人值守无法确认写入）」「任务级模型覆盖」「自动重试」；D-065/D-066 收尾后这三项成为定时任务域最后的已知缺口，导致任务只能纯文本生成、失败只能手动重试、所有任务只能共用进程级模型名。
- 目标结果：定时任务执行时在 `TOOLS_ENABLED=true` 且助手策略允许只读工具时启用只读工具调用（写入工具与 MCP 外部工具不提供、不创建确认记录，守住无人值守确认边界）；`ScheduledTask` 新增 `maxRetries`（0–3，默认 0）与内部状态 `retryCount`/`retryAt`，定时触发失败后按 5/10/15 分钟延迟自动重试，成功重置；新增 `model` 可选字段实现任务级模型名覆盖（仅覆盖主模型名，Base URL/Key 与备用模型仍取环境变量）；补迁移、校验、界面、单元/集成/E2E/浏览器 E2E 测试与文档同步。

## 范围

- 做：
  - 数据：`ScheduledTask` 新增 `model String?`、`maxRetries Int @default(0)`、`retryCount Int @default(0)`、`retryAt DateTime?`，迁移 `20270101000002_task_exec_adv`。
  - 网关：`AiGateway.complete` 新增可选 `model` 覆盖（仅主端点模型名）；新增 `AiGateway.completeWithTools`（复用 `streamChatWithTools` 聚合文本与工具结果，供非流式定时任务使用）。
  - 定时任务服务：`executeTask` 在 `TOOLS_ENABLED=true` 时取助手可用工具并仅保留 `kind=read` 的内置只读工具（有 `read_skill` 时技能上下文改为目录模式），把工具清单与 `# 工具` 分区送入网关，工具调用结果记入执行记录 `details.toolCalls`；定时触发失败且 `retryCount < maxRetries` 时设置 `retryAt` 与 `retryCount+1`（延迟 5/10/15 分钟），成功重置、未配置模型跳过清除重试状态、租约冲突保留待下个 tick、手动触发不安排重试但成功时重置、修改 `schedule`/`timezone`/`enabled` 重置重试状态；`runDueTasks` 同时处理 `nextRunAt <= now` 与 `retryAt <= now`。
  - 输入校验：`scheduled-tasks-input.ts` 新增 `parseTaskModel`、`parseTaskMaxRetries`（`model` 去空白 1–128 字符无控制字符，`null`/空白清除；`maxRetries` 整数 0–3），非法 400 `VALIDATION_ERROR`；不新增错误码与环境变量。
  - 前端：`task-types.ts` 类型与表单校验/文案；`ScheduledTasksPanel.tsx` 表单新增「模型覆盖」（可选，留空用默认模型）与「失败自动重试」（0–3 次），列表展示模型覆盖与重试状态；`globals.css` 如需补充样式。
  - 测试：API 单元（`scheduled-tasks-input.test.ts` 新增模型与重试校验用例）、集成（新增 `scheduled-tasks-exec-adv.integration.test.ts`：只读工具调用与写入/MCP 工具不提供、模型覆盖请求体、失败自动重试与成功重置、跳过与手动触发边界）、Web 单元（`task-types.test.ts` 新增表单校验用例）、端到端 `e2e.mjs`（5.1g 扩展模型覆盖与重试校验/执行）、浏览器 E2E `browser-e2e.mjs`（8.59 扩展表单字段与展示）。
  - 文档与台账：技术现状、旅程地图（J-017）、决策台账 D-067、术语表、Agent平台设计、总体设计、AI交互模式、错误与降级矩阵、隐私与信任设计、设计系统、界面用词表、交付索引与工作日志。
- 不做：
  - 不提供写入工具/MCP 外部工具（无人值守不创建确认、不绕过确认边界）；不做工具级审批、自动批准或确认队列；不做任务级 Base URL/Key/备用模型覆盖；不做分布式调度器/外部队列、秒级调度与 cron 语法扩展；不做失败告警/邮件/外部推送；不做重试退避自定义与无限重试；不新增错误码、环境变量与第三方依赖。

## 口径与依据

- 业务规则：D-063（定时任务与站内收件箱）、D-058/D-059/D-060（工具调用、写入确认与 MCP）、D-053（AI 网关）、D-043（隐私与信任承诺）；本批落地记录 D-067。
- 设计依据：[Agent平台设计](../设计/Agent平台设计.md)、[AI交互模式](../设计/AI交互模式.md)、[总体设计](../设计/总体设计.md)、[错误与降级矩阵](../设计/错误与降级矩阵.md)、[隐私与信任设计](../设计/隐私与信任设计.md)、[设计系统](../设计/设计系统.md)、[界面用词表](../设计/界面用词表.md)。
- 涉及术语：以[术语表](../台账/术语表.md)为准——定时任务、任务执行记录、定时任务执行记录、模型覆盖、失败自动重试（本批更新/新增）。

## 验收场景

- [x] 场景 1（无人值守只读工具调用）：`TOOLS_ENABLED=true` 且助手策略允许时，定时任务经 `AiGateway.completeWithTools`（复用 `streamChatWithTools`，`shouldConfirm: () => false`）执行，仅发送 `kind=read` 的内置只读工具（`read_skill`/`search_memory`/`get_current_time`），有 `read_skill` 时技能上下文为目录模式（目录含 `slug · 名称：描述` 与 `read_skill` 提示、不含技能正文）；模型返回工具调用后执行并回传 `role=tool`，最终文本落库与投递，执行记录 `details.toolCalls` 记录 `{ name, ok, summary }`、`details.model` 为 `null`；`scheduled-tasks-exec-adv.integration.test.ts` 用例 1（上游两次请求、工具清单、系统提示目录模式、工具结果回传、`get_current_time` 调用成功、收件箱内容）、`e2e.mjs` 5.1g（TOOLS_ENABLED=true 时只读工具清单、写入与 `mcp__` 工具不提供、模型覆盖请求体）、`browser-e2e.mjs` 8.59（TOOLS_ENABLED=true 下任务仍正常完成）。
- [x] 场景 2（写入工具与 MCP 外部工具不提供）：即使助手策略显式 `allow` 写入工具（`save_memory` 等）与 `mcp__` 外部工具名，定时任务工具清单仍只含内置只读工具；模型强行调用未提供的写入工具时执行器返回 `{ ok:false, summary: '工具不可用' }` 并以 `role=tool` 告知模型继续生成，不创建 `MemoryEntry`/`KnowledgePage`/`ToolConfirmation`；`scheduled-tasks-exec-adv.integration.test.ts` 用例 1（策略允许写入与 MCP 名、`save_memory` 尝试写入被拒、确认记录 0）、`e2e.mjs` 5.1g（`advToolNames` 不含 `save_memory` 与 `mcp__` 前缀）。
- [x] 场景 3（任务级模型覆盖）：创建/更新 `model` 去空白保存（`null`/空白清除），`TaskView` 返回 `model`；执行时仅主端点覆盖模型名（`complete` 与 `streamChatWithTools` 均生效），备用端点仍用环境变量备用模型名与 Key；未配置 `model` 时使用环境变量主模型名；`scheduled-tasks-exec-adv.integration.test.ts` 用例 2（创建去空白、默认模型、主端点失败回退备用时主用覆盖模型名与备用用 `MODEL_FALLBACK_NAME`、PATCH 覆盖/`null`/空白清除）、`e2e.mjs` 5.1g（上游请求 `body.model` 为覆盖值、执行记录 `details.model`）、`browser-e2e.mjs` 8.59（表单填写模型覆盖、列表展示「模型：browser-custom-model」、编辑回填）。
- [x] 场景 4（失败自动重试与成功重置）：定时触发失败且 `retryCount < maxRetries` 时任务置 `retryCount+1`、`retryAt = finishedAt + [5, 10, 15][min(retryCount, 2)] 分钟`，失败执行记录 `details: { attempt, retryAt }`；`runDueTasks` 同时扫描 `retryAt <= now` 并在到期时重跑，未到 `retryAt` 不重复执行；次数用尽后失败执行记录 `retryAt: null` 且任务重置 `retryCount: 0, retryAt: null`；重试成功重置重试状态并投递收件箱，`nextRunAt` 仍按 cron 推进互不覆盖；`scheduled-tasks-exec-adv.integration.test.ts` 用例 4（5 分钟、10 分钟、次数用尽、未到期不执行、恢复成功重置与投递、脱敏）。
- [x] 场景 5（跳过、手动触发与配置变更的重试边界）：手动触发失败不安排重试（`details.retryAt: null`、任务重试状态不变），手动触发成功重置 `retryCount: 0, retryAt: null`；`PATCH` 修改 `name`/`model`/`maxRetries` 不重置重试状态，修改 `schedule`/`timezone`/`enabled` 重置；租约冲突记 `skipped` 并保留 `retryCount`/`retryAt` 与租约，解锁后下个 tick 可执行；未配置模型跳过（手动与定时）清除重试状态；`scheduled-tasks-exec-adv.integration.test.ts` 用例 5。
- [x] 场景 6（输入校验与界面）：创建/更新时 `model` 非字符串、超 128 字符、含控制字符与 `maxRetries` 非整数（含字符串数字、`null`、布尔）、小于 0 或大于 3 均 400 `VALIDATION_ERROR`；`model` 为 `null`/空白清除、`maxRetries` 0–3 合法；列表返回 `model`/`maxRetries`/`retryCount`/`retryAt`；前端 `validateTaskForm` 校验模型覆盖长度/控制字符与重试 0–3 次，`describeTaskRetry` 输出重试状态文案；`scheduled-tasks-input.test.ts` 两个新用例（共 11 用例）、`task-types.test.ts` 两个新用例（共 11 用例）、`scheduled-tasks-exec-adv.integration.test.ts` 用例 6、`e2e.mjs` 5.1g 非法入参 400 与字段断言、`browser-e2e.mjs` 8.59 表单选择失败自动重试 2 次、列表展示「失败自动重试 2 次」、编辑回填。
- [x] 场景 7（反向 / 边界与隔离）：`TOOLS_ENABLED=false` 或助手策略不允许任何工具时不发送 `tools`、退回 `complete` 非流式，执行记录 `details.toolCalls` 为空数组、`details.model` 仍记录覆盖模型名；`maxRetries=0` 时定时失败不安排重试（`details: { attempt: 1, retryAt: null }`）；同一 tick 内一条任务失败并安排重试不影响另一条任务成功且重试状态独立；执行记录与任务列表不泄露密钥与上游地址；`scheduled-tasks-exec-adv.integration.test.ts` 用例 7、`e2e.mjs` 5.1g 脱敏断言。
- [x] 场景 8（兼容与回归）：既有定时任务 CRUD、手动运行、隔离会话、租约互斥、收件箱与 E2E/浏览器 E2E 全部回归通过；既有 `scheduled-tasks.integration.test.ts`（5 用例）与 `inbox.integration.test.ts`（4 用例）未改动断言且通过；新增迁移对既有数据默认 `maxRetries=0`、`retryCount=0`、`model=null`、`retryAt=null`。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| 本批范围 | 定时任务执行增强：只读工具调用 + 失败自动重试 + 任务级模型覆盖 | 用户「除 P6 外完成剩余可推进项」，按建议推进定时任务域剩余缺口 | 按默认建议执行（2027-01-01「除 P6 外 完成剩余可推进项」） |
| 无人值守工具边界 | 定时任务只提供只读内置工具（`kind=read`），写入工具与 MCP 外部工具不提供、不创建确认记录；需 `TOOLS_ENABLED=true` 且助手策略允许 | 无人值守无法完成用户确认，最小权限且不绕过确认边界 | 按默认建议执行（2027-01-01「除 P6 外 完成剩余可推进项」） |
| 自动重试口径 | `maxRetries` 0–3 默认 0；定时触发失败后按 5/10/15 分钟延迟自动重试，成功重置；未配置模型跳过清除重试状态，租约冲突保留下个 tick；手动触发不安排重试 | 退避避免上游瞬时故障时立刻重放；`nextRunAt` 仍按 cron 推进不互相覆盖 | 按默认建议执行（2027-01-01「除 P6 外 完成剩余可推进项」） |
| 任务级模型覆盖 | `model` 可空，只覆盖主模型名（Base URL/Key 与备用模型仍取环境变量） | 模型配置只有环境变量单主模型 + 备用，覆盖模型名已满足按任务换模型 | 按默认建议执行（2027-01-01「除 P6 外 完成剩余可推进项」） |

## 实现与测试位置

- 代码：
  - 数据：`apps/api/prisma/schema.prisma`（`ScheduledTask.model`/`maxRetries`/`retryCount`/`retryAt`）、`apps/api/prisma/migrations/20270101000002_task_exec_adv/migration.sql`。
  - 后端：`apps/api/src/jobs/scheduled-tasks-input.ts`（`TASK_MAX_RETRIES`、`parseTaskModel`、`parseTaskMaxRetries`）、`apps/api/src/gateway/ai-gateway.ts`（`GatewayCompleteOptions.model`、`GatewayToolChatOptions.model`、`GatewayToolCompleteOptions`/`GatewayToolCompleteResult`、`complete` 与 `streamChatWithTools` 主端点模型覆盖、`completeWithTools`）、`apps/api/src/jobs/scheduled-tasks.service.ts`（`TaskView` 新字段、`RETRY_DELAY_MINUTES`、创建/更新校验与配置变更重置、`runDueTasks` 扫描 `retryAt`、`executeTask` 只读工具调用与 `details.toolCalls`/`details.model`、失败自动重试与成功重置）。
  - 前端：`apps/web/src/lib/task-types.ts`（`ScheduledTaskSummary` 新字段、`TASK_MAX_RETRIES`、`TASK_RETRY_OPTIONS`、`describeTaskRetry`、`validateTaskForm` 扩展模型覆盖与重试校验）、`apps/web/src/app/manage/ScheduledTasksPanel.tsx`（表单新增模型覆盖与失败自动重试字段、列表展示模型覆盖与重试状态、编辑回填与提交）。
- 测试：
  - API 单元：`apps/api/test/unit/scheduled-tasks-input.test.ts`（11 用例，新增模型覆盖与失败自动重试校验 2 用例）。
  - API 集成：`apps/api/test/integration/scheduled-tasks-exec-adv.integration.test.ts`（6 用例：场景 1+2 只读工具调用与写入/MCP 工具不提供、场景 3 模型覆盖与主备回退、场景 4 失败自动重试与成功重置、场景 5 跳过/手动/配置变更与租约冲突边界、场景 6 输入校验与列表字段、场景 7 反向/边界与隔离）。
  - Web 单元：`apps/web/test/task-types.test.ts`（11 用例，新增表单增强校验与重试状态文案 2 用例）。
  - 端到端：`apps/web/test/e2e.mjs` 5.1g（D-067 模型覆盖创建/更新/清除、非法 `model`/`maxRetries` 400、执行记录 `details.model`/`toolCalls`、上游请求模型与只读工具清单；假上游兼容定时任务流式工具循环）。
  - 浏览器 E2E：`apps/web/test/browser-e2e.mjs` 8.59（表单填写模型覆盖与失败自动重试 2 次、列表展示「模型：browser-custom-model」与「失败自动重试 2 次」、编辑表单回填；假上游兼容定时任务流式工具循环）。
- 文档更新：技术现状 / 旅程地图（J-017） / 决策台账（D-067） / 术语表（定时任务、定时任务执行记录、模型覆盖、失败自动重试） / 设计文档（Agent平台设计、总体设计、AI交互模式、错误与降级矩阵、隐私与信任设计、设计系统、界面用词表） / 交付索引 / 工作日志

## 审查记录

- 需求审查：范围、口径与 4 项待确认问题均在批次骨架中按默认建议一次确认；不新增错误码、环境变量与第三方依赖；数据仅新增 `ScheduledTask` 四列与一条迁移。
- 代码审查：自审通过；无人值守边界在服务层双重收口（`resolveAvailableTools` 结果按 `kind === 'read'` 过滤 + `completeWithTools` 不提供确认回调，执行器 `allowedTools` 仅含只读工具），写入/MCP 工具即使被模型点名也返回不可用且不落任何写入；模型覆盖只作用于主端点（`index === 0`），备用端点保持环境变量模型；重试状态只在定时触发失败分支按剩余次数写入，成功、跳过、配置变更与次数用尽均有明确重置路径，租约获取时清 `retryAt` 避免与执行中冲突，`nextRunAt` 与 `retryAt` 互不覆盖；前端沿用既有 `.mem-form-row`/`.mem-select`/`.mem-chip` 样式，无新增 CSS 与设计令牌。
- 未运行或跳过的检查及原因：无（全量门禁 11 阶段已运行）。

## 验证结果

- 证据等级（实测 / 文档核对 / 待核验）：`实测`（单元、集成、E2E、浏览器 E2E 与全量门禁本机实际运行通过；临时 PostgreSQL 16 测试库 `omnilife-test-pg` + 本机 Chrome）。
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：全量门禁 11 阶段 PASS `gate-20270101T123837481Z.json`（API 单元 291、Web 单元 41、集成 116、E2E、浏览器 E2E）；回填后快速门禁 `gate-20270101T124111031Z.json`。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：预登记 `c039dfc`（`scripts/markdown-policy.json`，已推 origin/main）、骨架 `03eb672`、实现与文档 `edf05a5`、回填（本批）。
