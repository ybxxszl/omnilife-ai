# REQ-20270101-scheduled-tasks P5 第一批：定时任务与站内收件箱（用户自定义 cron 任务、隔离会话执行、手动触发、站内收件箱与任务管理界面）

状态：draft
类型：REQ
日期：2027-01-01
流程级别：待主会话定级（A 简版 / A 完整 / B / C）

## 背景与目标

- 要解决的问题：P2 第三批已落地 `Job`/`JobRun`、进程内调度器与只读任务 API（`GET /api/jobs`、`GET /api/jobs/runs`），但只服务系统内置的对话记忆提炼与每日自动填充：用户不能自定义定时任务，任务不能指定助手在隔离会话里执行，没有投递与站内收件箱，也没有手动触发与任务管理界面（P5 规划项）。
- 目标结果：新增用户自定义定时任务（`ScheduledTask`）与执行记录（`ScheduledTaskRun`）、站内收件箱（`InboxItem`）及迁移；5 字段 cron 解析与按 `Asia/Shanghai` / `UTC` 计算下次执行时间；任务在隔离会话（`Conversation.isolated=true`，不进用户会话列表与整包导出）中由指定助手非流式执行（不启用工具调用，无人值守无法确认写入）；投递方式 `none`（仅记录）或 `inbox`（写入站内收件箱）；失败记脱敏错误、不投递；任务 CRUD、手动触发、执行记录查询与收件箱未读数/列表/标为已读/全部已读 API；内置每日自动填充支持手动触发；平台管理抽屉新增「定时任务」标签页、顶栏新增「收件箱」入口（未读数）与收件箱抽屉；补单元、集成、E2E 与浏览器 E2E 测试；同步设计、现状、台账与交付文档。

## 范围

- 做：
  - 数据模型：新增 `ScheduledTask`（`workspaceId`、`name`、`prompt`、`agentId`、`schedule`、`timezone` 默认 `Asia/Shanghai`、`delivery`（`none|inbox`，默认 `none`）、`enabled` 默认 `true`、`nextRunAt`、`lockedUntil`、`lastRunAt`、时间戳）、`ScheduledTaskRun`（`taskId`、`workspaceId`、`status`（复用 `JobRunStatus`）、`trigger`（复用 `JobRunTrigger`）、`startedAt`、`finishedAt`、`summary`、`error`、`conversationId`、`inboxItemId`、`details`）、`InboxItem`（`workspaceId`、`taskId`、`runId`、`title`、`content`、`readAt`、`createdAt`）；`Conversation` 增加 `isolated Boolean @default(false)`；迁移 `20270101000000_scheduled_tasks_inbox`。
  - 调度计算：`cron.ts` 支持 5 字段（分 时 日 月 周），语法 `*`、`*/n`、`a`、`a-b`、`a-b/n`、`a/n`、逗号列表；周 0–7（0 与 7 均为周日）；不支持名称与 `L/W/#/?`；日与周同时限定时按「或」匹配；时区仅支持 `Asia/Shanghai` 与 `UTC`；`computeNextRunAt(schedule, timezone, after)` 返回严格晚于 `after` 的下一次执行时间，最多向后搜索 8 年，找不到返回 `null`。
  - 定时任务 API：`GET /api/scheduled-tasks`（含最近一次执行）、`POST /api/scheduled-tasks`、`PATCH /api/scheduled-tasks/:id`、`DELETE /api/scheduled-tasks/:id`（级联执行记录，收件箱条目保留且 `taskId/runId` 置空）、`POST /api/scheduled-tasks/:id/run`（手动触发，同步返回执行记录）、`GET /api/scheduled-tasks/:id/runs`（`limit` 1–100 默认 20）；需登录、按空间隔离、写接口经全局 Origin 守卫、不新增错误码；`name` 去空白 1–50 字符无控制字符，`prompt` 去空白 1–2000 字符允许换行与制表拒绝其他控制字符，`schedule` 非法 400，`timezone` 仅允许 `Asia/Shanghai`/`UTC`，`delivery` 仅 `none`/`inbox`，`enabled` 必须为布尔，`agentId` 须为当前空间启用助手（省略时取默认助手）；创建与启用时计算 `nextRunAt`，停用时置空，改 `schedule`/`timezone` 或重新启用时按当前时间重算。
  - 执行：`ScheduledTasksService` 在隔离会话中创建用户消息（任务指令）并调用 `AiGateway.complete`（系统上下文复用 `buildSystemPrompt`：助手人格 + 用户画像 + 记忆检索 + 技能注入，不发送工具）；成功保存助手消息、推进 `lastRunAt` 与 `nextRunAt`（仅定时触发）、`delivery=inbox` 时创建收件箱条目；未配置模型记 `skipped`；租约（5 分钟）冲突记 `skipped`；助手不可用或上游失败记 `failed` 且错误经 `describeJobError` 脱敏；执行记录写入失败不影响主流程。
  - 调度器：`JobsSchedulerService.start()` 始终启动定时器（原仅自动填充开启时启动）；`tick(now)` 在自动填充逻辑之外扫描 `enabled=true` 且 `nextRunAt <= now` 的定时任务逐条执行（`trigger=schedule`），单条失败不影响其他任务；`nextRunAt` 为空的启用任务先补齐下次执行时间。
  - 内置任务手动触发：`POST /api/jobs/:type/run`，仅 `daily_autofill` 允许（`trigger=manual`，返回结果对象），`memory_extract` 等其余类型 400 `VALIDATION_ERROR`；不新增环境变量。
  - 站内收件箱 API：`GET /api/inbox`（`limit` 1–100 默认 20、可选 `unread=true`，返回 `{ items, unreadCount }`，条目含任务名）、`GET /api/inbox/unread-count`、`POST /api/inbox/:id/read`（幂等）、`POST /api/inbox/read-all`；需登录、按空间隔离、不新增错误码。
  - 前端：平台管理抽屉新增第五个标签页「定时任务」（任务列表含启用状态/调度/时区/助手/投递方式/下次执行/最近执行结果；新建/编辑表单、启停、立即运行、删除确认、执行记录展示）；顶栏新增「收件箱」按钮（未读数徽标）与右侧收件箱抽屉（条目列表、未读/已读、标为已读、全部已读、空态、Esc/遮罩关闭与焦点归还），与对话/记忆/平台管理抽屉互斥；`task-types.ts` 类型与文案映射。
  - 测试：单元 `cron.test.ts`、`scheduled-tasks-input.test.ts`、Web 单元 `task-types.test.ts`；集成 `scheduled-tasks.integration.test.ts`（鉴权/CRUD/校验/隔离/手动执行/投递/失败脱敏/调度 tick/租约/收件箱/内置任务手动触发/隔离会话不进会话列表与整包导出）；端到端 `e2e.mjs`（5.1g 定时任务与收件箱 API）；浏览器级 `browser-e2e.mjs`（8.59 定时任务标签页与收件箱抽屉）。
  - 文档与台账：技术现状、旅程地图（新增 J-017）、决策台账 D-063、术语表、Agent平台设计、总体设计、隐私与信任设计、错误与降级矩阵、设计系统、界面用词表、交付索引与工作日志。
- 不做：
  - 不做定时任务执行启用工具调用（无人值守无法确认写入，工具调用仍只在对话流内）；不做任务级模型覆盖（模型仍为进程级环境变量）；不做任务执行结果的邮件/外部推送与站内收件箱删除/搜索/分页游标；不做 `/inbox` 直达路由与 SSR 预取；不做多实例分布式调度器（沿用进程内 60 秒 tick 与数据库租约）；不做秒级调度与 cron 名称（MON 等）、`L/W/#/?` 语法；不新增环境变量与错误码；不引入第三方依赖。

## 口径与依据

- 业务规则：D-054（后台任务与每日自动填充口径）、D-051（记忆契约）、D-057（技能注入）、D-031（模型配置）、D-043（隐私与信任承诺）；本批落地记录 D-063（定时任务与站内收件箱口径）。
- 设计依据：[Agent平台设计](../设计/Agent平台设计.md)（定时任务 P5）、[总体设计](../设计/总体设计.md)、[记忆系统设计](../设计/记忆系统设计.md)、[设计系统](../设计/设计系统.md)、[风格设计](../设计/风格设计.md)、[界面用词表](../设计/界面用词表.md)、[隐私与信任设计](../设计/隐私与信任设计.md)、[错误与降级矩阵](../设计/错误与降级矩阵.md)、[AI交互模式](../设计/AI交互模式.md)。
- 涉及术语：以[术语表](../台账/术语表.md)为准——定时任务、执行记录、站内收件箱、隔离会话（本批补登记）。

## 验收场景

- [ ] 场景 1：定时任务 CRUD 与校验
- [ ] 场景 2：cron 解析与下次执行时间计算
- [ ] 场景 3：手动触发与隔离会话
- [ ] 场景 4：定时调度 tick 自动执行与租约互斥
- [ ] 场景 5：投递站内收件箱与未读/已读
- [ ] 场景 6：失败与降级（未配置模型跳过、上游失败脱敏、不投递）
- [ ] 场景 7：内置任务手动触发
- [ ] 场景 8：反向 / 边界
- [ ] 场景 9：越权 / 隔离与隐私

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| 本批范围 | P5 第一批：用户自定义定时任务 + 隔离会话执行 + 手动触发 + 站内收件箱 + 任务管理界面 | 上一批次收尾后用户「继续」，按建议推进 P5 定时任务与站内收件箱 | 按默认建议执行（2027-01-01「继续」） |
| 执行是否启用工具 | 不启用工具调用，仅助手人格 + 画像 + 记忆 + 技能上下文非流式生成 | 无人值守无法完成写入工具确认，避免绕过确认边界 | 按默认建议执行（2027-01-01「继续」） |
| 时区与 cron 范围 | 仅支持 `Asia/Shanghai` 与 `UTC`；5 字段 cron，不支持名称与 `L/W/#/?` | 单用户自托管场景足够；避免引入第三方 cron 依赖与复杂语义 | 按默认建议执行（2027-01-01「继续」） |
| 失败重试口径 | 失败记 `JobRun` 同级执行记录并脱敏，重试通过手动触发（`POST /api/scheduled-tasks/:id/run`）完成；不做自动重试 | 与 D-054 每日自动填充一致（失败不自动重试）；手动触发即重试入口 | 按默认建议执行（2027-01-01「继续」） |

## 实现与测试位置

- 代码：
- 测试：
- 文档更新：技术现状 / 旅程地图 / 决策台账 / 术语表 / 设计文档 / 交付索引 / 工作日志

## 审查记录

- 需求审查：
- 代码审查：
- 未运行或跳过的检查及原因：

## 验证结果

- 证据等级（实测 / 文档核对 / 待核验）：
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：
