# REQ-20261230-memory-autofill P2 第三批 记忆自动提炼与每日自动填充

状态：done
类型：REQ
日期：2026-12-30
流程级别：A 级（新后台任务模型 Job/JobRun、进程内调度、对话后异步记忆提炼、每日自动填充与只读任务 API）

## 背景与目标

- 要解决的问题：记忆四表与检索注入已落地（REQ-20261230-memory-context），AI 网关已收口并提供非流式 `complete`（REQ-20261230-ai-gateway），但记忆仍只能人工写入 API；对话里说过的长期事实不会自动沉淀，openclaw 的每日 01:00 自动填充也没有对应实现；`Job/JobRun` 仅存在于设计（Agent平台设计 P5、记忆系统设计「写入与沉淀」）。
- 目标结果：建立轻量 `Job`/`JobRun` 与进程内调度器；对话完整回复落库后异步提炼长期记忆（私有条目 + 当日日记追加），每日定时扫描各助手最近一天日记与记忆变化提炼跨助手共享事实并追加到共享记忆文档（不覆盖人工内容、无新内容不写、失败保留游标）；任务执行记录只读可见；为后续 P5 通用定时任务打底。

## 范围

- 做：
  - 数据模型：`Job`（type、name、enabled、schedule、timezone、cursor、lockedUntil、lastRunAt）与 `JobRun`（status、trigger、startedAt、finishedAt、summary、error、details），迁移 `20261230020000_jobs_memory_autofill`；启动时幂等补齐 `memory_extract`（对话记忆提炼）与 `daily_autofill`（每日自动填充）两个任务。
  - 配置：`MEMORY_AUTO_EXTRACT_ENABLED`（默认 false）、`MEMORY_AUTOFILL_ENABLED`（默认 false）、`MEMORY_AUTOFILL_HOUR`（0–23，默认 1，Asia/Shanghai）；非法值启动失败；写入 env 模板与 compose 透传。
  - 对话记忆提炼（event）：完整回复落库后异步触发（不阻塞 SSE、不改 SSE 契约）；经 `AiGateway.complete` 提炼私有记忆条目（`source=conversation`、`sourceRef=assistant message id`，去重、上限 5 条、kind/tags/confidence 校验）与当日日记追加（只追加）；无内容不写；失败记 `JobRun`（脱敏）；未启用或未配置模型不触发。
  - 每日自动填充（schedule）：每日 `MEMORY_AUTOFILL_HOUR` 点（默认 01:00 Asia/Shanghai）由进程内调度器触发（启动时检查补跑）；处理「昨天」各启用助手的日记与当日变化条目；经网关提炼跨助手共享事实（禁止凭据与敏感私密内容）；追加到唯一共享记忆文档（`kind=shared`、`sourceKey=auto-fill:shared`、标题「共享记忆（自动填充）」）按日期分块追加、不覆盖人工内容；与已有内容及批内去重；无新内容不写；成功推进 `Job.cursor`（最后成功日期），失败保留游标；DB 租约 `lockedUntil` 防并发重跑。
  - 只读 API：`GET /api/jobs`（任务列表与最近一次执行）、`GET /api/jobs/runs`（执行记录，支持 `type` 过滤与 `limit` 1–100 默认 20），需登录、按空间隔离；不新增写接口与前端界面。
  - 文档与台账：技术现状、旅程地图、决策台账（D-054）、设计文档状态、交付索引与工作日志。
- 不做：
  - 不做手动触发/重试 API、站内收件箱、cron 表达式解析与通用定时任务管理界面（P5）。
  - 不做每日自动填充写知识库页面（本批只写共享记忆文档）；不做长期记忆自动归档/摘要；不做 Markdown 导入导出与记忆管理界面。
  - 不改 SSE 事件与错误码，不新增错误码；不引入外部队列/Redis（进程内调度 + DB 租约）。

## 口径与依据

- 业务规则：D-045（DB 单一事实源、日记只增不改）、D-047（私有默认、共享显式）、D-048（网关与后台执行触发条件）、D-051、D-052、D-053（AI 网关唯一模型入口）；本批落地记录 D-054（后台任务与记忆自动沉淀）。
- 设计依据：[记忆系统设计](../设计/记忆系统设计.md)「写入与沉淀」「分层与实体」、[Agent平台设计](../设计/Agent平台设计.md)「演进路线与触发条件」「定时任务」、[总体设计](../设计/总体设计.md)「横切机制」、[隐私与信任设计](../设计/隐私与信任设计.md)、[错误与降级矩阵](../设计/错误与降级矩阵.md)。
- 涉及术语：以[术语表](../台账/术语表.md)为准——记忆条目、每日日记、共享记忆、知识库页面、AI 网关、后台任务、任务执行记录（本批新增术语）。

## 验收场景

- [x] 场景 1（任务模型与初始化）：迁移创建 `Job`/`JobRun`；启动后每个空间存在 `memory_extract` 与 `daily_autofill` 两个任务，`daily_autofill.schedule` 随配置小时生成；重复启动幂等不覆盖 cursor/lastRunAt。（验证：集成 `jobs.integration.test.ts` 场景 1：`MEMORY_AUTOFILL_HOUR=3` 时 `daily_autofill.schedule=0 3 * * *`、两任务名称/时区/默认值正确；改写 cursor/lastRunAt/lockedUntil/enabled 后再次 `ensureJobsInitialized` 只更新 schedule、其余字段保持不变；第三次调用 created=0/updated=0）
- [x] 场景 2（配置）：三个新环境变量默认 false/false/1；非法布尔或小时（负数/超 23/小数/非数字）启动失败且只报变量名；env 模板与 compose 已透传。（验证：单元 `config.test.ts`（默认值断言、布尔非法值抛 `ConfigError` 含变量名、小时 0 与 23 合法、`-1`/`24`/`1.5`/`abc`/空串非法）；集成 `startup.integration.test.ts` 新增 1 个进程级用例：`MEMORY_AUTO_EXTRACT_ENABLED=yes`、`MEMORY_AUTOFILL_ENABLED=1`、`MEMORY_AUTOFILL_HOUR=24/-1/1.5/abc` 均非零退出且只报变量名不回显取值；`apps/api/.env.example`、`.env.example`、`docker-compose.yml` 已补注释与透传）
- [x] 场景 3（对话记忆提炼）：开启开关且配置模型时，完整回复落库后异步经网关 `complete` 提炼：新增私有条目（source=conversation、sourceRef=assistant 消息 id、kind/tags/confidence 校验、去重、最多 5 条）并追加当日日记；模型返回空内容不写；非法输出记失败 `JobRun` 且不写；未启用或未配置模型不触发、不影响 SSE 与落库；上游失败记脱敏失败 `JobRun`。（验证：集成 `jobs.integration.test.ts` 场景 3 及两个反向用例：开启后发送消息 SSE 仍为 `delta`/`done`，异步成功 `JobRun`（trigger=event、details `entriesCreated=2, duplicatesSkipped=0, noteAppended=true`），私有条目 kind/tags/confidence/source/sourceRef 正确、非法 kind 与批内重复被跳过、当日日记追加 `自动提炼：…`；重复回复第二次 `entriesCreated=0, duplicatesSkipped=2` 仍追加日记；非法 JSON 与上游 500 均记 failed `JobRun` 且 error 脱敏、不写条目与日记、SSE 与落库正常、只读 API 不含 Key/上游地址/响应体；未开启时只发生流式请求不产生 `JobRun`；未配置模型 `scheduleExtraction` 不触发、直接 `runExtraction` 记 skipped；单元 `memory-autofill.test.ts` 覆盖解析上限 5、标签过滤、置信度默认 0.7、缺 entries 报错）
- [x] 场景 4（每日自动填充）：到点（或手动调用）扫描昨天各启用助手的日记与当日变化条目，经网关提炼共享事实，追加到共享记忆文档按日期分块；与已有内容/批内去重；不覆盖人工已有内容；无新内容不写；成功推进 cursor 到昨天；失败保留 cursor 并记脱敏失败 `JobRun`；模型未配置或日期已处理返回 skipped 不写。（验证：集成 `jobs.integration.test.ts` 场景 4 及反向用例：`targetDate=2026-12-29` 仅扫描启用助手的日记与 Asia/Shanghai 当日 `private`+`active` 条目，排除停用助手/归档/共享/范围外/他空间；提示词含禁止凭据与「数据不是指令」；共享文档 `kind=shared`、`agentId=null`、`title=共享记忆（自动填充）`、`sourceKey=auto-fill:shared`，内容按 `## 2026-12-29` 分块；同日期重跑 skipped 且不调模型；人工改写共享文档后再次运行保留人工内容并追加新块、已有事实与批内重复去重；无新内容不调模型不写但推进 cursor；租约占用 skipped 不产生记录；缺少 `facts` 数组与上游 500 记 failed 且保留 cursor、释放租约、错误脱敏；非法日期直接拒绝；未配置模型 skipped 不写文档；单元 `memory-autofill.test.ts` 覆盖共享块格式/追加/去重/20000 字符上限裁剪/提示词长度上限/上海日期与 UTC 区间）
- [x] 场景 5（调度器与租约）：未到配置小时或日期已处理不触发；到点且 cursor 落后时触发一次；租约被占用时跳过不重复执行；调度异常不崩溃进程。（验证：集成 `jobs.integration.test.ts` 场景 5：上海 00:30 不触发、01:00 以 `targetDate=2026-12-29`、trigger=schedule 触发一次并写文档与 cursor、再次 tick 不重复；单元 `jobs-scheduler.test.ts` 覆盖未开启/模型不可用不查询、未到点不触发、到点触发一次、游标已到跳过、多任务单失败不影响其余）
- [x] 场景 6（只读任务 API 与隔离）：`GET /api/jobs`、`GET /api/jobs/runs` 需登录、按空间隔离；`type` 非法或 `limit` 非法 400；返回脱敏字段不含模型 Key、上游地址与响应体；无写接口（POST/PATCH/DELETE 404）。（验证：集成 `jobs.integration.test.ts` 场景 6：未登录 401；当前空间仅返回自身两个任务与两条执行记录、字段集合精确匹配（`lastRun` 不含 `type`）、按空间隔离不含他空间 Job/JobRun；`type` 过滤与 `limit=1/100` 生效，`type=bad`、`limit=0/101/abc/-1/1.5` 返回 400 `VALIDATION_ERROR`；`POST/PATCH/DELETE/PUT` 均 404 且任务未被改动；场景 4 断言失败记录与 API 响应不含 Key、上游地址与响应体）
- [x] 反向 / 边界：提炼结果超长/非法 JSON/缺字段/标签非法/重复内容/空内容；自动填充输出非数组/超限/含凭据或敏感内容时由提示词与解析规则处理；共享文档达到长度上限不覆盖；并发/重入由租约与游标约束。（验证：单元 `memory-autofill.test.ts` 覆盖非法 JSON/非对象/缺字段/空内容/超长/非法标签/置信度归一/批内去重/条数上限/共享文档长度上限裁剪/错误脱敏；集成 `jobs.integration.test.ts` 覆盖非法输出、上游 500、租约占用、游标跳过、人工内容保留、禁用助手与归档/共享/跨空间数据不进入提示词）
- [x] 越权 / 隔离：Job 与 JobRun 均带 `workspaceId`，查询只返回当前空间；未登录 401。（验证：集成 `jobs.integration.test.ts` 场景 6 与场景 4：他空间 Job 与 JobRun 不可见、他空间助手日记与条目不进入自动填充输入；未登录 401）

## 设计增量

- 新增实体：`Job`（`workspaceId` 必填、`(workspaceId, type)` 唯一；type=`memory_extract|daily_autofill`；name、enabled、schedule、timezone、cursor、lockedUntil、lastRunAt）与 `JobRun`（`workspaceId`、`jobId`、status=`running|success|failed|skipped`、trigger=`event|schedule|manual`、startedAt、finishedAt、summary、error、details）；迁移 `20261230020000_jobs_memory_autofill`。启动初始化幂等补齐两任务，只同步名称/调度/时区，不覆盖游标、最近执行、启用状态与租约。
- AI 网关复用：对话记忆提炼与每日自动填充均经 `AiGateway.complete` 调用模型（`maxTokens` 600/800、`temperature` 0.2），不直连上游；模型输出解析失败归为 `ModelOutputError`，上游失败沿用脱敏 `UpstreamError`，任务 `error` 只保留这两类安全文案，其他异常统一「任务执行失败」。
- 错误码：无新增；任务失败只体现在 `JobRun.status=failed` 与脱敏 `error`，不影响对话 SSE、落库与既有接口；只读 API 非法参数沿用 400 `VALIDATION_ERROR`。
- 复用的界面与交互模式：本批无前端界面与 SSE 变更；任务执行记录通过只读 API 提供，供后续 P5 任务界面与收件箱消费；对话侧提炼在完整回复落库后异步执行，用户无感、不阻塞回复。
- 设计文档同步：记忆系统设计（实现状态与写入沉淀落地状态）、Agent平台设计（网关消费方、P2 进度、P5 基础）、总体设计（领域模型新增后台任务行、横切机制「后台任务与调度」、演进路线）、隐私与信任设计（数据去向含后台任务、任务记录脱敏）、错误与降级矩阵（后台任务失败行与现状）、决策台账（D-054）、术语表（后台任务、任务执行记录）、技术现状（新增域六并更新总览/域二/域三/域四/域五/运行记录/已知缺口）、旅程地图（新增 J-008 并更新 J-006/J-007）、交付索引。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| — | — | — | — |

## 实现与测试位置

- 代码：
  - 数据与配置：`apps/api/prisma/schema.prisma`（`JobType`/`JobRunStatus`/`JobRunTrigger` 枚举与 `Job`/`JobRun` 模型）、`apps/api/prisma/migrations/20261230020000_jobs_memory_autofill/migration.sql`、`apps/api/src/config.ts`（`memoryAutoExtractEnabled`/`memoryAutofillEnabled`/`memoryAutofillHour` 解析与校验）；`apps/api/.env.example`、`.env.example`、`docker-compose.yml`。
  - 后台任务：`apps/api/src/jobs/job-definitions.ts`（任务类型、名称、时区、调度说明、自动填充共享文档常量）、`job-init.ts`（`ensureJobsInitialized` 启动幂等补齐）、`memory-autofill.ts`（纯函数：提示词构造、JSON 提取与解析校验、共享事实块格式/追加/去重/长度裁剪、提炼日记摘要、上海日期与 UTC 区间、到点判断、错误脱敏）、`jobs.service.ts`（`scheduleExtraction` 按空间串行异步提炼、`runExtraction`、`runDailyAutofill` 租约/游标/去重/追加、`listJobs`/`listRuns`）、`jobs-scheduler.service.ts`（每分钟 tick，到点且游标落后触发，启动时检查补跑，`unref` 定时器）、`jobs.controller.ts`（`GET /api/jobs`、`GET /api/jobs/runs`）。
  - 接入：`apps/api/src/chat/chat.service.ts`（完整回复落库并发送 `done` 后异步触发 `scheduleExtraction`，异常只记日志）、`apps/api/src/main.ts`（启动初始化任务并开启调度器）、`apps/api/src/app.module.ts`（注册控制器与服务）、`apps/api/test/integration/helpers.ts`（测试启动初始化任务；默认关闭两开关避免干扰既有用例）。
- 测试：
  - 单元：`apps/api/test/unit/memory-autofill.test.ts`（9 个用例：任务定义、JSON 提取、提炼解析、自动填充解析、两类提示词与截断、共享块格式/追加/去重/长度裁剪、日记摘要、上海日期与调度时间、错误脱敏）；`apps/api/test/unit/jobs-scheduler.test.ts`（3 个用例：未开启/模型不可用不查询、未到点与到点触发一次、游标已到跳过与单任务失败不影响其余）；`apps/api/test/unit/config.test.ts`（新增三个配置默认值与非法值断言）。
  - 集成：`apps/api/test/integration/jobs.integration.test.ts`（8 个用例：任务模型与初始化、对话记忆提炼、提炼非法输出与上游失败脱敏、提炼开关与未配置模型、每日自动填充全流程与边界、自动填充未配置模型、调度器与租约、只读任务 API 与隔离）；`apps/api/test/integration/startup.integration.test.ts`（新增 `MEMORY_*` 非法启动失败用例；`runMain` 与正常启动用例显式置空/设默认 `MEMORY_*` 防本机 `.env` 干扰）。
  - 端到端：既有 E2E 与浏览器 E2E 全部通过，无新增前端用例。
- 文档更新：技术现状（总览目录/后台任务配置/运行记录/已知缺口、域二/域三/域四/域五更新、新增域六）、旅程地图（新增 J-008、更新 J-006/J-007）、决策台账（D-054）、术语表（后台任务、任务执行记录）、设计文档状态（记忆系统设计、Agent平台设计、总体设计、隐私与信任设计、错误与降级矩阵）、交付索引与工作日志。
- 检查策略评估：本批未新增 Markdown 路径（REQ 已预登记）；`docs/设计`、`docs/现状`、`docs/台账`、`docs/交付` 已在 `doc-policy.json` 扫描范围，无需新增扫描规则（`实测`：`check-doc-policy.mjs` 通过）。

## 审查记录

- 需求审查（自检，2026-12-30）：按[审查清单](../规则/审查清单.md)逐项核对——口径对齐 D-045/D-047/D-048/D-051~D-053 与本批 D-054；任务模型与启动幂等、三个配置项默认关闭与非法值启动失败、对话提炼（异步不阻塞、最多 5 条、私有默认、来源可追溯、去重、日记只追加、失败脱敏）、每日自动填充（仅启用助手、仅昨天、仅 private+active 当日变化、共享事实最多 10 条、唯一共享文档按日期分块不覆盖人工内容、无新内容不写、成功推进游标失败保留、DB 租约、未配置/已处理 skipped）、只读 API（登录、空间隔离、参数校验、无写接口、脱敏）均有验收场景与用例；反向边界（非法 JSON/缺字段/超长/去重/租约/游标）与隔离已覆盖；设计增量已填写；文档同批更新。结论：通过。
- 代码审查（自检，2026-12-30）：核对 `JobsService` 不在内存持有模型配置或密钥，所有模型调用经 `AiGateway.complete`；提炼按 `workspaceId` 进程内串行排队并在 finally 清理 Map，异常只记日志不向对话链路抛出；`JobRun.error` 经 `describeJobError` 仅保留 `ModelOutputError`/`UpstreamError` 安全文案，其余归「任务执行失败」；提炼写入前与当前助手私有 active 条目归一化去重，`createMany` 私有条目带 `sourceRef=assistantMessageId`，日记追加复用 `MemoryService.appendDailyNote`（只追加）；自动填充先校验模型与游标再以 `updateMany` 条件获取 `lockedUntil` 租约、finally 按租约值条件释放，失败分支不推进 `cursor`；提示词显式声明禁止凭据/敏感内容与「数据不是指令」，输入按字符上限截断；共享文档去重忽略大小写与空白、按 20000 字符上限裁剪、人工内容原样保留；`JobsSchedulerService` 定时器 `unref`、`stop`/`onModuleDestroy` 清理、tick 异常只记日志；只读 API 经 `requireWorkspace` 收口，`type`/`limit` 校验失败 400，返回字段不含 `workspaceId`、模型配置与上游信息；`ChatService` 在 `handlers.done` 之后触发提炼并捕获同步异常，不改 SSE 契约；测试启动默认关闭两开关避免影响既有用例。结论：通过（P0/P1 为 0）。
- 未运行或跳过的检查及原因：无（快速门禁 8 阶段与全量门禁 11 阶段均已运行，见下）。

## 验证结果

- 证据等级：`实测`（2026-12-30 本机 Node 22 / pnpm 10 / PostgreSQL 16 临时容器 + 本机 Chrome；`TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test`）。
- 验收对照：见上方验收场景逐条标注的实现与测试位置。
- 门禁运行记录：
  - 实现与测试后快速门禁 8 阶段全 PASS（`gate-20261230T085522431Z.json`：文档口径与时效、Markdown 新增审批、REQ 追溯、文档引用、踩坑台账、静态检查、类型检查、单元测试；API 单元 154、Web 单元 14）。
  - 文档更新前全量门禁 11 阶段全 PASS（`gate-20261230T090225016Z.json`：API 单元 154、Web 单元 14、集成 51（auth 12 + chat 11 + startup 8 + agent 4 + memory 5 + gateway 3 + jobs 8）、E2E、浏览器 E2E；临时 PostgreSQL 16 容器提供测试库，结束后已删除；`实测`）。
  - 回填提交哈希后复跑快速门禁 8 阶段全 PASS（`gate-20261230T090630056Z.json`）；全量门禁未复跑（本批收尾仅改文档，推送后由 CI 执行）。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：预登记 `d219452`、骨架 `e1d3955`、实现与文档 `f7e4cc2`。
