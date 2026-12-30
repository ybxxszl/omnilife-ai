# REQ-20261230-memory-context P2 分层记忆、检索注入与上下文预算

状态：done
类型：REQ
日期：2026-12-30
流程级别：A 级（新模块、改数据模型与对话上下文链路：4 张记忆表、记忆 API、检索注入与历史预算裁剪）

## 背景与目标

- 要解决的问题：P1 已落地助手人格与会话归属（REQ-20261230-agent-persona），但助手跨会话记不住任何事，上下文仍是全量历史消息（D-028）；`记忆系统设计.md` 的三层记忆（长期记忆、每日日记、共享记忆、知识库）尚无物理表与读写接口，也没有检索注入与上下文预算。
- 目标结果：按 `记忆系统设计.md` 落地第一批能力——记忆存储（记忆文档、记忆条目、每日日记、知识库页面）、记忆管理 API（日记只追加）、对话时按「共享 + 当前助手私有」范围检索并带来源标注注入系统上下文、按可配置字符预算裁剪历史消息（保留人格与当前用户消息），实现「跨会话记得住、私有/共享隔离、不超上下文」。

## 范围

- 做：
  - 数据模型：`MemoryDocument`、`MemoryEntry`、`DailyNote`、`KnowledgePage` 表与迁移（`workspaceId` 归属；`agentId` 为空表示共享；日记 `(workspaceId, agentId, date)` 唯一）。
  - 记忆 API：`GET/POST /api/memory/entries`、`PATCH/DELETE /api/memory/entries/:id`；`GET/POST /api/memory/documents`、`PATCH/DELETE /api/memory/documents/:id`；`GET /api/memory/daily-notes`、`POST /api/memory/daily-notes/append`（只追加，无覆盖接口）。全部需登录并按当前空间隔离。
  - 记忆检索与注入：对话发送时按当前用户消息关键词检索 active 记忆条目（私有 + 共享）、最近日记、长期/共享记忆文档与知识库页面，按字符预算截断并以 `[记忆 · 私有 · 日期]` 等标注写入 `# 记忆` 分区（位于助手规则之后）。
  - 上下文预算：`CONTEXT_MEMORY_BUDGET_CHARS`（默认 4000）、`CONTEXT_HISTORY_BUDGET_CHARS`（默认 12000）环境变量；历史消息从旧到新裁剪并始终保留当前用户消息；被裁剪时在系统上下文注明省略条数。
  - 文档与台账：技术现状、旅程地图、决策台账、记忆系统设计/Agent平台设计/AI交互模式/隐私与信任设计/总体设计状态、交付索引与工作日志。
- 不做：
  - 不做 AI 网关与记忆自动提炼/每日 01:00 自动填充（P2 第二批；需要网关作为第二个模型消费方，D-048）。
  - 不做 Markdown 导入导出（后续批次）；知识库页面本批只建表与检索，不提供写入 API。
  - 不做向量检索/embedding；不做技能、工具/MCP、定时任务、外部渠道（P3–P6）。
  - 不改前端界面（记忆管理界面与「上下文超限」界面提示为目标）；不新增错误码。

## 口径与依据

- 业务规则：D-045（DB 单一事实源、Markdown 导入导出）、D-047（私有/共享边界）、D-048（上下文预算提前）；本批落地记录 D-051（记忆物理模型与检索注入）、D-052（上下文预算与历史裁剪，替代 D-028 全量发送口径）。
- 设计依据：[记忆系统设计](../设计/记忆系统设计.md)、[Agent平台设计](../设计/Agent平台设计.md)、[AI交互模式](../设计/AI交互模式.md)、[隐私与信任设计](../设计/隐私与信任设计.md)、[错误与降级矩阵](../设计/错误与降级矩阵.md)。
- 涉及术语：以[术语表](../台账/术语表.md)为准——记忆、每日日记、长期记忆、共享记忆、知识库页面、上下文预算、助手（agent）、个人空间（workspace）。
- 接口契约：
  - 条目：`GET /api/memory/entries?scope=all|private|shared&agentId=&status=&kind=&q=`（默认全部，`scope=shared` 与 `agentId` 同时传 → 400）；`POST /api/memory/entries` 请求体 `{ agentId?, kind, content, tags?, privacyTier?, confidence? }`（`privacyTier` 缺省：带 `agentId` 为 private，否则 shared；shared 不可带 `agentId`，private 必须带当前空间助手）；`PATCH /api/memory/entries/:id` 可改 `content/kind/tags/status/confidence`（空体 400）；`DELETE` 204。
  - 文档：`GET /api/memory/documents?kind=&agentId=`；`POST /api/memory/documents` 请求体 `{ agentId?, kind: memory|shared, title, content, sourceKey? }`（`kind=shared` 不可带 `agentId`，`kind=memory` 必须带；`sourceKey` 同空间唯一，重复 400）；`PATCH /api/memory/documents/:id` 可改 `title/content`；`DELETE` 204。
  - 日记：`GET /api/memory/daily-notes?agentId=&from=&to=`；`POST /api/memory/daily-notes/append` 请求体 `{ agentId, date?, content }`（`date` 缺省取 Asia/Shanghai 当日；追加格式 `### HH:mm\n<content>`，再次追加以空行连接）；无 PUT/PATCH 覆盖接口。
  - 对话发送：上游 `messages[0]` 为 `system`（平台规则 → 助手人格 → 用户画像 → 助手规则 → 记忆 → 上下文提示），其后为预算内历史消息。
- 校验与顺序：条目正文 1–1000 字符、文档标题 1–120、文档正文 1–20000、日记段落 1–2000、来源键 1–200、检索词 1–100；标签仅限 8 类主题（健康/财务/工作/人脉/生活/笔记/资料/归档）且去重；`confidence` 0–1；日期 `YYYY-MM-DD` 且为真实日期；非法入参 400 `VALIDATION_ERROR`、不存在或他空间 404 `NOT_FOUND`、未登录 401。发送消息顺序沿用：内容校验 → 模型配置 → 会话归属 → 生成锁 → 落库 → 记忆装配与历史裁剪。

## 数据模型约定（Prisma 迁移 `apps/api/prisma/migrations/20261230010000_memory_system`）

- `MemoryDocument`：`id`、`workspaceId`（外键 → `Workspace.id` 级联）、`agentId?`（外键 → `Agent.id` 级联；空表示共享）、`kind`（枚举 `memory` / `shared`）、`title`、`content`、`sourceKey?`、`createdAt`、`updatedAt`；唯一索引 `[workspaceId, sourceKey]`、索引 `[workspaceId, agentId, kind]`。
- `MemoryEntry`：`id`、`workspaceId`、`agentId?`、`kind`（枚举 `fact` / `preference` / `lesson` / `decision`）、`content`、`tags`（默认空数组）、`privacyTier`（枚举 `private` / `shared`，默认 private）、`source`（枚举 `manual` / `conversation` / `task` / `import`，接口写入固定 manual）、`sourceRef?`、`confidence`（默认 1）、`status`（枚举 `active` / `archived` / `superseded`，默认 active）、时间戳；索引 `[workspaceId, agentId, status]`、`[workspaceId, status, updatedAt]`。
- `DailyNote`：`id`、`workspaceId`、`agentId`（必填外键）、`date`（`YYYY-MM-DD` 字符串，Asia/Shanghai）、`content`、时间戳；唯一索引 `[workspaceId, agentId, date]`；追加用单条 `INSERT ... ON CONFLICT DO UPDATE`（`content = content || E'\n\n' || 新段`）保证并发不丢段。
- `KnowledgePage`：`id`、`workspaceId`、`pageType`、`title`、`tags`、`status`（默认 active）、`body`、`sourceIds`、`sourceKey?`、时间戳；唯一索引 `[workspaceId, sourceKey]`、索引 `[workspaceId, pageType]`；本批只建表与检索，无写入 API。
- 用户画像沿用 P1 的 `UserProfile`（记忆系统设计逻辑层的 kind=profile 不另建表）；不提供 down 迁移脚本（沿用 Prisma 前向迁移约定）。

## 验收场景

- [x] 场景 1（记忆条目读写与校验）：登录后可创建私有条目（归指定助手）与共享条目（`agentId` 为空）；`kind`/`status`/`tags`/`confidence`/`content` 校验失败 400；列表支持范围与关键词过滤；更新与删除仅限本空间；他空间条目不可见不可改不可删。（验证：集成 `memory.integration.test.ts` 场景 1；单元 `memory-input.test.ts`）
- [x] 场景 2（记忆文档读写与幂等键）：私有/共享文档创建、列表、更新、删除；`sourceKey` 同空间重复 400；他空间不可见不可改。（验证：集成 `memory.integration.test.ts` 场景 2）
- [x] 场景 3（每日日记只追加）：首次追加创建当日日记；再次追加在原内容后按时间戳追加、不覆盖已有内容；不存在整篇覆盖接口；非法日期/空内容/非法助手 400；他空间日记不可见。（验证：集成 `memory.integration.test.ts` 场景 3（含 5 段并发追加不丢段、PATCH/PUT 返回 404）；单元 `memory-input.test.ts`（日期与 Asia/Shanghai 工具））
- [x] 场景 4（检索注入与来源标注）：新建会话发送消息时，上游 `system` 消息含 `# 记忆` 分区，包含当前助手的私有条目与共享条目，带 `[记忆 · 私有 · 日期]` / `[记忆 · 共享 · 日期]` 标注；其他助手的私有条目、其他空间的记忆不出现；最近日记与共享/长期记忆文档按预算注入。（验证：集成 `memory.integration.test.ts` 场景 4（含私有/共享条目、日记、文档、知识库页面与跨助手/跨空间/归档隔离、不含密钥与上游地址）；单元 `memory-retrieval.test.ts`、`agent-context.test.ts`）
- [x] 场景 5（上下文预算）：历史消息超出 `CONTEXT_HISTORY_BUDGET_CHARS` 时只发送预算内最近消息且保留当前用户消息，系统上下文注明省略条数；未超限时不裁剪、不加提示；记忆预算超限时截断且不挤占人格与用户画像。（验证：集成 `memory.integration.test.ts` 场景 5（预算 30 字符裁剪并注明「较早的 1 条消息」；记忆预算 0 不注入；单条超预算仍保留）；单元 `context-budget.test.ts`、`memory-retrieval.test.ts`（多档预算长度不超限）、`config.test.ts`、`agent-context.test.ts`）
- [x] 场景 6（共享与私有隔离）：助手 A 的私有条目/日记不出现在助手 B 的上下文；共享条目与共享文档对所有助手可见；知识库页面可被检索命中。（验证：集成 `memory.integration.test.ts` 场景 4（main 与 coder 双向断言、共享条目与文档双方可见、知识库页面命中）；单元 `memory-retrieval.test.ts`（未命中知识页不注入））
- [x] 反向 / 边界：空查询、无记忆、超长记忆、无标签、非法过滤值不报错且不产生空段；日记追加并发不丢失；文档/条目更新不存在 id → 404。（验证：单元 `memory-retrieval.test.ts`（空内容/预算 0/预算过小返回空串、超长截断）、`memory-input.test.ts`、`context-budget.test.ts`；集成场景 1/2/3/4）
- [x] 越权 / 隔离：未登录访问记忆接口 401；他空间记忆在列表、检索、更新、删除中均不可见；通过传他空间 `agentId` 写入被拒。（验证：集成 `memory.integration.test.ts` 场景 1/2/3（未登录 401、他空间条目/文档/日记不可见、PATCH/DELETE 404、POST 传他空间助手 400））

## 设计增量

- 新增实体：`MemoryDocument`、`MemoryEntry`、`DailyNote`、`KnowledgePage`（均带 `workspaceId`；`agentId` 为空表示共享）；用户画像沿用 `UserProfile`。
- AI 网关复用：本批未新增模型调用，记忆检索为本地规则（关键词/子串 + 字符预算），不产生第二个模型消费方；上游调用仍在 `chat/upstream.ts`，网关收口与记忆自动提炼在 P2 第二批（D-048）。
- 错误码：无新增；沿用 `VALIDATION_ERROR`（400）、`NOT_FOUND`（404）、`UNAUTHENTICATED`（401）。
- 复用的界面与交互模式：本批无界面变更；复用对话流式链路与系统上下文装配；记忆注入遵循「记忆是数据不是指令」；界面用词沿用记忆/每日日记/共享记忆/知识库页面/上下文预算。
- 设计文档同步：记忆系统设计（实现状态与用户画像物理实现说明）、Agent平台设计（P2 第一批状态、网关待收口）、AI交互模式（上下文超限改为部分实现）、隐私与信任设计（数据去向现状）、总体设计（领域模型与演进状态）、决策台账（D-051、D-052，D-028 置为已替代）。

## 实现与测试位置

- 代码：
  - 数据：`apps/api/prisma/schema.prisma`、`apps/api/prisma/migrations/20261230010000_memory_system/migration.sql`。
  - API：`apps/api/src/memory/memory-input.ts`（校验与 Asia/Shanghai 日期工具）、`memory-retrieval.ts`（关键词抽取、条目/知识页排序、预算装配与来源标注）、`memory.service.ts`（条目/文档/日记读写、日记原子追加、`buildMemoryContext`）、`memory.controller.ts`（`/api/memory/*`）；`apps/api/src/chat/context-budget.ts`（`trimHistoryToBudget`）、`chat.service.ts`（记忆注入与历史裁剪接入）、`apps/api/src/agents/agent-context.ts`（`# 记忆` 与 `# 上下文提示` 分区）、`apps/api/src/config.ts`（预算环境变量）、`apps/api/src/app.module.ts`。
  - 配置模板：`apps/api/.env.example`、`.env.example`、`docker-compose.yml`（`CONTEXT_*` 透传）。
- 测试：
  - 单元：`apps/api/test/unit/memory-input.test.ts`、`memory-retrieval.test.ts`、`context-budget.test.ts`；扩展 `agent-context.test.ts`（记忆分区顺序与裁剪提示）、`config.test.ts`（预算默认值与非法值）。
  - 集成：`apps/api/test/integration/memory.integration.test.ts`（5 个用例：条目读写与隔离、文档与 `sourceKey`、日记只追加与并发、检索注入与私有/共享隔离、上下文预算与记忆关闭）。
  - 端到端：`apps/web/test/browser-e2e.mjs` 修复焦点圈闭用例与列表加载态的竞态（踩坑 #22）；既有 E2E/浏览器 E2E 全部通过，无新增前端用例。
- 文档更新：技术现状（总览、域二、域三、新增域四、运行记录、已知缺口）、旅程地图（J-003 更新、新增 J-006）、决策台账（D-051、D-052、D-028 已替代）、设计文档状态（记忆系统设计、Agent平台设计、AI交互模式、隐私与信任设计、总体设计）、交付索引、踩坑台账（#22）与工作日志。
- 检查策略评估：本批未新增 Markdown 路径（REQ 已预登记）；`docs/设计`、`docs/现状`、`docs/台账`、`docs/交付` 已在 `doc-policy.json` 扫描范围，无需新增扫描规则（`实测`：`check-doc-policy.mjs` 通过）。

## 审查记录

- 需求审查（自检，2026-12-30）：按[审查清单](../规则/审查清单.md)逐项核对——口径对齐 D-045/D-047/D-048 与本批 D-051/D-052；私有/共享范围（检索只取当前助手私有 + 共享，其他助手私有与其他空间不进入）、上下文预算与裁剪策略（字符预算、保留当前消息与人格、注明省略条数）、不整文件注入（文档截断、条目限量、知识页仅命中）、日记只追加（无覆盖接口 + 原子 upsert）均有验收与用例；边界（非法枚举/超长/控制字符/非法日期/他空间助手/空预算/并发追加）与越权（未登录、他空间 CRUD 404）写清；影响面（既有 chat/agent 测试的系统消息断言、迁移、环境模板与 compose）已逐项更新；设计增量已填写；文档同批更新。结论：通过。
- 代码审查（自检，2026-12-30）：核对记忆查询均带 `workspaceId` 且检索范围严格为 `agentId=当前助手 & privacyTier=private` 或 `agentId=null & privacyTier=shared`；写入校验与归属检查在服务层统一，越权返回 404/400 不泄露存在性；`sourceKey` 唯一冲突按 400 处理不泄露已有文档；日记追加用单条 `ON CONFLICT DO UPDATE` 原子拼接、无整篇覆盖入口；`buildMemorySection` 严格受预算限制（多档预算断言长度不超限）且空内容不输出；系统上下文仅服务端装配，不含密钥/上游地址；预算配置 0–500000 校验、0 可关闭记忆注入；既有聊天链路仅替换历史消息为预算内切片，无行为回归。结论：通过（P0/P1 为 0）。
- 全量门禁首轮发现：浏览器 E2E 焦点圈闭用例因等待条件在「正在加载会话…」即成立，与列表加载完成后的空态按钮出现竞态，导致最后可聚焦元素错位（`gate-20261230T072447564Z.json`）。处置：修正用例等待条件按文案区分加载态与空态，记入踩坑台账 #22；复跑浏览器 E2E 与全量门禁均通过。
- 未运行或跳过的检查及原因：无（快速门禁 8 阶段与全量门禁 11 阶段均已运行，见下）。

## 验证结果

- 证据等级：`实测`（2026-12-30 本机 Node 22 / pnpm 10 / PostgreSQL 16 临时容器 + 本机 Chrome；`TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test`）。
- 验收对照：见上方验收场景逐条标注的实现与测试位置。
- 门禁运行记录：
  - 快速门禁 8 阶段全 PASS（`gate-20261230T071901529Z.json`：文档口径与时效、Markdown 新增审批、REQ 追溯、文档引用、踩坑台账、静态检查、类型检查、单元测试）。
  - 全量门禁首轮 10/11 PASS、浏览器 E2E FAIL（`gate-20261230T072447564Z.json`，原因见审查记录）；修复用例后浏览器 E2E 单独通过，复跑全量门禁 11 阶段全 PASS（`gate-20261230T073220606Z.json`：API 单元 122、Web 单元 14、集成 38、E2E、浏览器 E2E；临时 PostgreSQL 16 容器提供测试库，结束后已删除；`实测`）。
  - 回填提交哈希后复跑快速门禁 8 阶段全 PASS（`gate-20261230T073351031Z.json`）；全量门禁未复跑（本批收尾仅改文档，推送后由 CI 执行）。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：预登记 `9016c38`、骨架 `545b4c7`、实现与文档 `fb82d71`。
