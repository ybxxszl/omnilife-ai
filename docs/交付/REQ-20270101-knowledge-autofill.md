# REQ-20270101-knowledge-autofill 知识库自动写入（每日自动填充提炼并写入知识库页面）

状态：done
类型：REQ
日期：2027-01-01
流程级别：B 标准（后台任务提示词与解析、知识页写入事务与去重、单元/集成/E2E 与文档同步；不新增数据表、迁移、环境变量与错误码）

## 背景与目标

- 要解决的问题：设计约定每日自动填充「扫描各助手最近一天的日记与长期记忆变化 → 提炼跨助手共享事实 → 写共享文档或知识库」，但当前 `runDailyAutofill` 只写共享记忆文档（`auto-fill:shared`），不写知识库页面；技术现状（域六、域八）、记忆系统设计与旅程地图 J-008 均把「知识库自动写入」列为已知缺口。
- 目标结果：每日自动填充在一次模型调用中同时提炼共享事实与知识库页面（`pageType` 仅 `concept`/`synthesis`，最多 3 篇，标题 ≤100 字、正文 ≤2000 字、标签 ≤8 个），写入 `KnowledgePage`（`status=active`、`sourceIds=[]`、`sourceKey=auto-fill:knowledge:<日期>:<序号>`）；同空间已有同标题页面（含人工页面）或同 `sourceKey` 时跳过、不覆盖不更新；共享文档与知识页在同一事务写入；`AutofillOutcome` 与 `JobRun.details` 增加 `pagesWritten`/`pagesSkipped`/`pagesCandidate` 并更新摘要文案；兼容模型只返回 `facts` 的旧输出；补单元、集成、E2E 测试并同步文档。

## 范围

- 做：
  - 提示词与解析：`apps/api/src/jobs/memory-autofill.ts` 扩展 `buildAutofillMessages` 输出 `{"facts":[...],"knowledgePages":[{pageType,title,body,tags}]}`；`parseAutofillResult` 返回 `{ facts, pages }`（`knowledgePages` 可省略按空数组，出现但非数组抛 `ModelOutputError`；逐项校验并跳过非法项，批内按标题去重限 3 篇）；新增 `filterNewPages` 与 `formatAutofillSummary`。
  - 任务执行：`apps/api/src/jobs/jobs.service.ts` 的 `runDailyAutofill` 提高 `maxTokens` 至 1600，查询已有知识页标题与 `sourceKey`，在单事务内写共享文档与知识页（`createMany skipDuplicates`），更新 `AutofillOutcome`（`pagesWritten`/`pagesSkipped`）、`JobRun.details` 与摘要文案；`apps/api/src/jobs/job-definitions.ts` 新增 `AUTO_KNOWLEDGE_SOURCE_KEY_PREFIX` 与 `autoKnowledgeSourceKey(date, index)`。
  - 测试：API 单元 `memory-autofill.test.ts`（解析/过滤/摘要）、`jobs-scheduler.test.ts`（桩补齐字段）；集成 `jobs.integration.test.ts`（场景 3 扩展知识页写入、去重、不覆盖人工页与 API 读回）与 `scheduled-tasks.integration.test.ts`（旧输出兼容）；端到端 `e2e.mjs` 5.1g（追加昨日日记 → 手动触发自动填充 → 写入知识页并读回/删除）。
  - 文档与台账：技术现状、旅程地图（J-008/J-010）、决策台账 D-070、术语表（知识库自动写入）、记忆系统设计、Agent平台设计、总体设计、隐私与信任设计、交付索引与工作日志。
- 不做：
  - 不做知识页更新/覆盖已有页面、不做跨日期补跑、不做自动归档或去重合并、不做向量检索、不做知识页与共享条目的关联引用（`sourceIds` 恒为空）；不新增错误码、数据表、迁移、环境变量与第三方依赖。

## 口径与依据

- 业务规则：D-045（记忆事实源与存储形态）、D-047（私有默认共享显式）、D-054（自动提炼与每日自动填充）、D-056（知识库页面 CRUD 口径）；本批落地记录 D-070。
- 设计依据：[记忆系统设计](../设计/记忆系统设计.md)、[Agent平台设计](../设计/Agent平台设计.md)、[总体设计](../设计/总体设计.md)、[隐私与信任设计](../设计/隐私与信任设计.md)。
- 涉及术语：以[术语表](../台账/术语表.md)为准——知识库页面、每日自动填充、知识库自动写入（本批新增）。

## 验收场景

- [x] 场景 1（知识页解析与校验）：`knowledgePages` 省略或空数组合法；非数组抛 `ModelOutputError`；`pageType` 仅 `concept`/`synthesis`，非法跳过；标题去空白 1–100 字符无控制字符；正文去首尾空白 1–2000 字符（允许换行与制表、拒绝其他控制字符，超长截断加 `…`）；标签去重单个 1–32 字符最多 8 个；批内按标题归一化去重限 3 篇；`memory-autofill.test.ts` 覆盖。
- [x] 场景 2（写入与去重）：自动填充为有效知识页创建 `KnowledgePage`（`workspaceId` 当前空间、`status=active`、`sourceIds=[]`、`sourceKey=auto-fill:knowledge:<日期>:<序号>`、`tags` 校验后写入）；同标题已存在（含人工页面）或同 `sourceKey` 已存在时跳过且不修改已有页面；非法项跳过；`jobs.integration.test.ts` 覆盖。
- [x] 场景 3（兼容与计数）：模型只返回 `{"facts":[...]}` 时 `pages` 为空、摘要与既有行为不变；同时有事实与知识页时摘要为「新增 N 条共享事实、M 篇知识页」；`AutofillOutcome` 与 `JobRun.details` 含 `pagesWritten`/`pagesSkipped`/`pagesCandidate`；共享文档与知识页同事务写入，失败不写且保留游标；`jobs.integration.test.ts`、`scheduled-tasks.integration.test.ts` 覆盖。
- [x] 场景 4（读回与端到端）：写入的知识页可经 `GET /api/memory/knowledge-pages` 读回并在检索注入范围（`status=active`）；端到端 `e2e.mjs` 5.1g 经 rewrite 手动触发自动填充写入知识页、读回并清理；既有全部回归通过。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| 本批范围 | 每日自动填充同时提炼共享事实与知识库页面 | 用户「除 P6 外完成剩余可推进项」，按建议推进记忆域剩余缺口 | 按默认建议执行（2027-01-01「除 P6 外 完成剩余可推进项」） |
| 知识页口径 | 单次模型调用同时输出 `facts` 与 `knowledgePages`；`pageType` 仅 `concept`/`synthesis`，最多 3 篇，标题 ≤100 字、正文 ≤2000 字、标签 ≤8 个；`status=active`、`sourceIds=[]` | 复用既有非流式补全与提示词边界；只自动沉淀有长期复用价值的主题知识；正文与标签受控避免污染知识库 | 按默认建议执行（2027-01-01「除 P6 外 完成剩余可推进项」） |
| 去重与人工优先 | 同空间已有同标题页面（含人工页面）或同 `sourceKey=auto-fill:knowledge:<日期>:<序号>` 即跳过，不更新不覆盖；共享文档与知识页单事务写入 | 人工维护优先（记忆系统设计「不覆盖人工块」）；幂等重跑不重复写 | 按默认建议执行（2027-01-01「除 P6 外 完成剩余可推进项」） |

## 实现与测试位置

- 代码：
  - 提示词与解析：`apps/api/src/jobs/memory-autofill.ts`（`AUTOFILL_MAX_PAGES`、`AUTOFILL_PAGE_*`、`parseAutofillResult`、`filterNewPages`、`formatAutofillSummary`）。
  - 任务定义：`apps/api/src/jobs/job-definitions.ts`（`AUTO_KNOWLEDGE_SOURCE_KEY_PREFIX`、`autoKnowledgeSourceKey`）。
  - 任务执行：`apps/api/src/jobs/jobs.service.ts`（`runDailyAutofill` 知识页查询/去重/事务写入、`AutofillOutcome` 字段与 `details`）。
- 测试：
  - API 单元：`apps/api/test/unit/memory-autofill.test.ts`、`apps/api/test/unit/jobs-scheduler.test.ts`。
  - API 集成：`apps/api/test/integration/jobs.integration.test.ts`、`apps/api/test/integration/scheduled-tasks.integration.test.ts`。
  - 端到端：`apps/web/test/e2e.mjs` 5.1g。
  - 浏览器 E2E：无界面改动，既有 `browser-e2e.mjs` 全量回归。
- 文档更新：技术现状 / 旅程地图（J-008、J-010） / 决策台账（D-070） / 术语表（知识库自动写入） / 设计文档（记忆系统设计、Agent平台设计、总体设计、隐私与信任设计） / 交付索引 / 工作日志

## 审查记录

- 需求审查：范围、口径与 3 项待确认问题均在批次骨架中按默认建议一次确认；不新增错误码、数据表、迁移、环境变量与第三方依赖；知识页类型限定 `concept`/`synthesis`、最多 3 篇且校验标题/正文/标签，避免自动写入污染人工知识库；同标题（含人工页面）与同来源键跳过，不更新不覆盖人工页面。
- 代码审查：自审通过；`parseAutofillResult` 保持 `facts` 缺失仍抛 `ModelOutputError`，`knowledgePages` 省略兼容旧输出、出现但非数组抛格式错误，逐项校验并跳过非法项、批内按标题归一化去重限 3 篇，正文超长截断加 `…`；`filterNewPages` 按同空间已有标题（忽略大小写与空白）与来源键 `auto-fill:knowledge:<日期>:<序号>` 去重，键按输入序号生成保证重跑幂等；`runDailyAutofill` 在同一事务写共享文档与知识页（`createMany skipDuplicates`），失败不写且保留游标，`AutofillOutcome` 与 `JobRun.details` 增加知识页计数，摘要经 `formatAutofillSummary` 统一生成；无前端改动。
- 未运行或跳过的检查及原因：无（全量门禁 11 阶段已运行）。

## 验证结果

- 证据等级（实测 / 文档核对 / 待核验）：`实测`（单元、集成、E2E 与全量门禁本机实际运行通过；临时 PostgreSQL 16 测试库 `omnilife-test-pg` + 本机 Chrome）。
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：全量门禁 11 阶段 PASS `gate-20270101T141029631Z.json`（API 单元 295、Web 单元 44、集成 118、E2E、浏览器 E2E）；回填后快速门禁 `gate-20270101T141216126Z.json`。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：预登记 `c446bdd`（`scripts/markdown-policy.json`，已推 origin/main）、骨架 `6745580`、实现与文档 `76e9b1a`、回填（本批）。
