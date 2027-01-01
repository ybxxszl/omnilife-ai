# REQ-20270101-scheduled-tasks P5 第一批：定时任务与站内收件箱（用户自定义 cron 任务、隔离会话执行、手动触发、站内收件箱与任务管理界面）

状态：done
类型：REQ
日期：2027-01-01
流程级别：A 完整（含数据模型与迁移、后端 API 与调度器、前端界面、单元/集成/E2E/浏览器 E2E 与文档同步）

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

- [x] 场景 1（定时任务 CRUD 与校验）：`GET/POST /api/scheduled-tasks`、`PATCH/DELETE /api/scheduled-tasks/:id`、`GET /api/scheduled-tasks/:id/runs` 未登录 401；空列表；15 种非法入参（空体、非对象、名称空/超 50/含控制字符、指令空/超 2000/含非法控制字符、非法 cron、非法时区、非法投递方式、非布尔 `enabled`、不存在/停用/他空间助手等）400 `VALIDATION_ERROR`；非法 Origin 403；最小创建取默认启用助手、`Asia/Shanghai`、`none`、启用并按本地 08:00 计算 `nextRunAt`；完整创建指定 `coder`、`UTC`、`inbox`、停用（`nextRunAt=null`）；列表按 `createdAt desc, id desc` 并含最近执行；PATCH 启用重算、改 `schedule`+`timezone` 重算、停用置空；更新非法 400/403/404；停用助手不可指定 400；他空间任务不出现在列表且 PATCH/DELETE/run/runs 均 404；删除 204、再删 404、非法 Origin 403；`limit` 0/101 400。
- [x] 场景 2（cron 解析与下次执行时间计算）：`cron.test.ts` 7 个用例——合法表达式解析与空白规范化、25 种非法表达式拒绝（含秒级、名称、`L/W/#/?`、越界、非法步长）、时区仅接受 `Asia/Shanghai`/`UTC`、`computeNextRunAt` 严格晚于 `after` 的分钟边界与步长、`Asia/Shanghai` 与 `UTC` 的 8 小时差异、周限定（0 与 7 均为周日）与日/周同时限定按「或」及闰年 2 月 29 日（`0 0 29 2 *` Asia/Shanghai → `2028-02-28T16:00:00.000Z`）、非法表达式与 8 年内无匹配返回 `null`；`scheduled-tasks-input.test.ts` 5 个用例覆盖名称/指令/投递/开关/分页/布尔校验。
- [x] 场景 3（手动触发与隔离会话）：`POST /api/scheduled-tasks/:id/run` 同步返回 `{ run, task }`，`run.status=success`、`trigger=manual`、摘要「已生成回复（16 字），已投递到收件箱」且不推进 `nextRunAt`；创建隔离会话（`isolated=true`、标题 `定时任务：每日简报`、消息 `[user 指令, assistant 回复]`）；上游请求 `stream=false`、`model='sched-model'`、带 `Authorization`、2 条消息含 `# 平台规则`/`# 当前助手：豆沙包`/`# 用户画像`、`tools === undefined`；`delivery=none` 不投递；隔离会话不出现在用户会话列表与整包导出（`summary.conversations === 1`）、按 id 读取 200；执行记录不含 Key 与上游地址。
- [x] 场景 4（定时调度 tick 自动执行与租约互斥）：`JobsSchedulerService.tick` 触发到期任务（`trigger=schedule`）并推进 `nextRunAt`；未开启自动填充时仍执行用户任务检查，定时任务检查异常不影响调度器（`jobs-scheduler.test.ts` 新增用例）；租约冲突记 `skipped`「任务正在执行，跳过」、保持原 `lockedUntil`、仍推进 `nextRunAt`；停用任务不执行；单条任务失败不影响其他任务照常成功；定时触发成功与失败均推进 `nextRunAt`，手动不推进。
- [x] 场景 5（投递站内收件箱与未读/已读）：`GET /api/inbox` 返回 `{ items, unreadCount }`、条目含 `taskName`、`unread=true` 只返未读、`limit` 校验；`GET /api/inbox/unread-count`；`POST /api/inbox/:id/read` 幂等；`POST /api/inbox/read-all` 返回 `{ updated, unreadCount: 0 }`；删除任务后收件箱条目保留且 `taskId`/`taskName` 为 null；未登录 401、他空间条目 404、非法 Origin 403；前端顶栏收件箱徽标与抽屉标为已读/全部已读由浏览器 E2E 8.59 覆盖。
- [x] 场景 6（失败与降级：未配置模型跳过、上游失败脱敏、不投递）：未配置模型记 `skipped`「未配置模型，已跳过」；上游 HTTP 500 记 `failed`、`error === '任务执行失败'` 且执行记录与响应不含 Key/上游地址/响应体、不投递收件箱；空回复记 `failed`、`error === '模型服务未返回内容'`；恢复后手动重试成功并投递。
- [x] 场景 7（内置任务手动触发）：`POST /api/jobs/daily_autofill/run` 成功执行并推进游标（`outcome.status=success`、`summary='新增 1 条共享事实'`、`jobRun.trigger='manual'`、共享文档 `auto-fill:shared` 更新）；重复触发 `skipped`「已处理 <date>，跳过」；`/api/jobs/memory_extract/run` 等其余类型 400 `VALIDATION_ERROR`；未登录 401、非法 Origin 403。
- [x] 场景 8（反向 / 边界）：空列表、非法 JSON/空体/非对象、cron 边界（`*/5`、`0 0 29 2 *`、8 年无匹配、周 7 与 0）、`limit` 越界、停用/启用/改调度重算、删除后重复删除 404、上游 500 与空回复、未配置模型跳过、租约冲突跳过、单条失败隔离；前端表单本地校验文案（名称/指令/调度/助手）与未读文案由 `task-types.test.ts` 覆盖。
- [x] 场景 9（越权 / 隔离与隐私）：全部端点未登录 401；写接口非法 Origin 403；他空间任务/收件箱条目 404 且不出现在列表；`agentId` 不可指定停用或他空间助手；隔离会话不进入用户会话列表与整包导出；执行记录与错误脱敏不含模型 Key、上游地址与响应体；收件箱按空间隔离。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| 本批范围 | P5 第一批：用户自定义定时任务 + 隔离会话执行 + 手动触发 + 站内收件箱 + 任务管理界面 | 上一批次收尾后用户「继续」，按建议推进 P5 定时任务与站内收件箱 | 按默认建议执行（2027-01-01「继续」） |
| 执行是否启用工具 | 不启用工具调用，仅助手人格 + 画像 + 记忆 + 技能上下文非流式生成 | 无人值守无法完成写入工具确认，避免绕过确认边界 | 按默认建议执行（2027-01-01「继续」） |
| 时区与 cron 范围 | 仅支持 `Asia/Shanghai` 与 `UTC`；5 字段 cron，不支持名称与 `L/W/#/?` | 单用户自托管场景足够；避免引入第三方 cron 依赖与复杂语义 | 按默认建议执行（2027-01-01「继续」） |
| 失败重试口径 | 失败记 `JobRun` 同级执行记录并脱敏，重试通过手动触发（`POST /api/scheduled-tasks/:id/run`）完成；不做自动重试 | 与 D-054 每日自动填充一致（失败不自动重试）；手动触发即重试入口 | 按默认建议执行（2027-01-01「继续」） |

## 实现与测试位置

- 代码：
  - 数据：`apps/api/prisma/schema.prisma`（`ScheduledTaskDelivery` 枚举、`ScheduledTask`/`ScheduledTaskRun`/`InboxItem`、`Conversation.isolated` 与索引、`Workspace`/`Agent` 关系）与迁移 `apps/api/prisma/migrations/20270101000000_scheduled_tasks_inbox/migration.sql`。
  - 后端：`apps/api/src/jobs/cron.ts`（5 字段 cron 解析、时区校验、`computeNextRunAt`）、`scheduled-tasks-input.ts`（名称/指令/投递/开关/分页/布尔校验）、`scheduled-tasks.service.ts`（`listTasks`/`createTask`/`updateTask`/`deleteTask`/`runTask`/`listRuns`/`runDueTasks`/`executeTask`、租约互斥、隔离会话与投递、脱敏错误）、`inbox.service.ts`（`list`/`unreadCount`/`markRead`/`markAllRead`）、`scheduled-tasks.controller.ts`、`inbox.controller.ts`、`jobs.controller.ts`（`POST :type/run`）、`jobs.service.ts`（`runBuiltInJob`）、`jobs-scheduler.service.ts`（始终启动定时器、`tick` 调用 `runDueTasks` 并隔离异常）、`chat/chat.service.ts`（`listConversations` 与 `exportAllConversations` 过滤 `isolated=false`）、`app.module.ts`（注册新控制器与服务）。
  - 前端：`apps/web/src/lib/task-types.ts`（类型、`TASK_DELIVERY_LABELS`/`TASK_RUN_STATUS_LABELS`/`TASK_TRIGGER_LABELS`、`formatTaskTime`/`formatTaskSchedule`/`describeTaskRun`/`describeUnread`/`validateTaskForm`）、`apps/web/src/app/manage/ScheduledTasksPanel.tsx`（任务列表、新建/编辑表单、启停、立即运行、删除确认、执行记录摘要）、`apps/web/src/app/manage/ManageDrawer.tsx`（第五标签页「定时任务」）、`apps/web/src/app/inbox/InboxDrawer.tsx`（收件箱抽屉）、`apps/web/src/app/HomeView.tsx`（顶栏收件箱按钮与未读徽标、`refreshUnread`、四抽屉互斥）、`apps/web/src/app/globals.css`（`.inbox-*`/`.task-run-status`/`.task-prompt-preview`）。
- 测试：
  - API 单元：`apps/api/test/unit/cron.test.ts`（7 用例）、`scheduled-tasks-input.test.ts`（5 用例）、`jobs-scheduler.test.ts`（新增 1 用例，共 4 用例）；API 单元合计 277。
  - Web 单元：`apps/web/test/task-types.test.ts`（5 用例）；Web 单元合计 33。
  - 集成：`apps/api/test/integration/scheduled-tasks.integration.test.ts`（5 用例，自带替身上游 `startFakeUpstream` 支持非流式成功与 HTTP 500、Key 脱敏断言）；集成合计 102。
  - 端到端：`apps/web/test/e2e.mjs` 5.1g 定时任务与站内收件箱 API（401、创建与校验、手动运行与摘要、隔离会话不进会话列表与导出、收件箱未读数/列表/标已读、停用/删除后条目保留、内置任务手动触发）；浏览器级：`apps/web/test/browser-e2e.mjs` 8.59（平台管理五标签页、新建定时任务、立即运行、收件箱徽标与抽屉、标为已读、焦点归还）。
- 文档更新：技术现状 / 旅程地图（新增 J-017）/ 决策台账（D-063）/ 术语表 / 设计文档（Agent平台设计、总体设计、隐私与信任设计、错误与降级矩阵、设计系统、界面用词表、AI交互模式）/ 交付索引 / 工作日志。

## 审查记录

- 需求审查：主会话自审通过；4 项待确认问题均按默认建议执行并写入「待确认问题」；P0/P1 为 0。
- 代码审查：主会话逐文件自审 + typecheck/lint/全量门禁，P0/P1 为 0；实现与测试中修复：① `cron.ts` 把 `*/n` 当作普通起始值解析导致 `*/5 * * * *` 被拒，改为 `startToken === '*'` 时仅接受 `*` 或 `*/n` 按步长遍历全范围；② 集成测试辅助 `createTask` 重复读取响应体报 `Body is unusable`，改为读取一次文本后 `JSON.parse`；③ 空回复断言与网关实际错误文案对齐为「模型服务未返回内容」；④ `jobs-scheduler.test.ts` 构造器新增依赖导致类型检查失败，补齐 mock 与用例；⑤ 首次全量门禁静态检查失败：集成测试 `scheduled-tasks.integration.test.ts` 场景 5 存在未使用变量 `main`，删除后 lint 通过并重跑全量门禁 11 阶段 PASS。
- 未运行或跳过的检查及原因：无；全量门禁（含集成、E2E、浏览器 E2E）与回填后快速门禁均已运行。

## 验证结果

- 证据等级（实测 / 文档核对 / 待核验）：`实测`（本机临时 PostgreSQL 16 容器 + 本机 Chrome，全量门禁 11 阶段与回填后快速门禁 8 阶段通过）。
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：全量 `gate-20270101T043344892Z.json`（API 单元 277、Web 单元 33、集成 102、E2E、浏览器 E2E）；回填后快速 `__QUICK_GATE__`。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：预登记 `5b5c58e`、骨架 `1c4745c`、实现与文档（见提交信息含 `REQ-20270101-scheduled-tasks`）、回填（见提交信息含 `REQ-20270101-scheduled-tasks`）。
