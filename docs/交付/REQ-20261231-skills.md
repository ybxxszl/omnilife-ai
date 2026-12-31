# REQ-20261231-skills P3 技能系统（技能存储与目录注入、按需读取、openclaw-workspace 技能导入）

状态：done
类型：REQ
日期：2026-12-31
流程级别：A 级完整版（新增 Skill 表与迁移、新域 API、上下文装配新增技能分区、目录扫描与幂等导入）

## 背景与目标

- 要解决的问题：助手运行时已完成 P1 人格与多助手、P2 记忆五批（分层记忆、检索注入、上下文预算、AI 网关、自动沉淀、Markdown 导入导出、记忆管理界面）；`Agent平台设计.md` 的 P3 技能系统尚未落地——对话上下文没有技能分区，openclaw-workspace 的 96 个技能（全局 5、助手级 19、workshop 72）仍只在源目录中，恋爱 / 命理 / 文档类技能无法被助手使用。
- 目标结果：新增 `Skill` 表（全局 / 助手级）、技能 CRUD 与按需读取 API、从 openclaw-workspace 白名单导入（dry-run 与幂等）、对话上下文 `# 技能` 分区（目录 + 关键词命中正文，按预算裁剪）与 `CONTEXT_SKILLS_BUDGET_CHARS` 配置；补单元、集成与 E2E 测试；同步设计与台账文档。

## 范围

- 做：
  - 数据模型：`Skill`（`workspaceId`、`agentId` 为空表示全局、`slug`、`name`、`description`、`content`、`attachments` 附件相对路径清单、`enabled`、`sourceKey` 导入幂等键、时间戳）；`(workspaceId, sourceKey)` 唯一；同空间同范围 `slug` 唯一（全局与按助手各一条部分唯一索引）；迁移 `20261231000000_skills`；无新依赖。
  - 技能 API（`/api/skills/*`，需登录、按空间隔离、写接口经全局 Origin 守卫）：列表（`scope` / `agentId` / `enabled` / `q` 过滤，返回不含正文的摘要含 `contentLength`）、详情（含 `content` 与 `attachments`，按需读取正文）、创建、部分更新、删除；非法入参 400 `VALIDATION_ERROR`，不存在或他空间 404 `NOT_FOUND`。
  - 技能导入：`POST /api/skills/import/dry-run` 与 `POST /api/skills/import`（请求体 `{ sourceDir }` 为服务器本机绝对路径）；只读白名单扫描 `skills/**/SKILL.md`（全局）、`workspace[-<slug>]/skills/**/SKILL.md` 与 `agents/<slug>/agent/workshop-skills/**/SKILL.md`（归属对应助手）；跳过符号链接、隐藏项、未知助手目录（如 `workspace-opencode`）、缺 frontmatter / name / description / 空正文与单文件 > 2 MB；附件只记录相对路径清单（不读内容）；`sourceKey=import:openclaw:<SKILL.md 相对路径>` 已存在跳过、不覆盖人工编辑；同范围 slug 冲突跳过并注明 `SLUG_CONFLICT`；报告结构与记忆导入一致。
  - 上下文注入：`SkillsService.buildSkillsContext` 读取当前空间启用技能（全局 + 当前助手），按 `CONTEXT_SKILLS_BUDGET_CHARS`（默认 8000，0 关闭）装配 `# 技能` 分区（位于 `# 记忆` 之后、`# 上下文提示` 之前）；目录列出 `- 名称：描述`；按用户消息关键词对 `name + description + slug` 匹配，命中前 3 个技能加载正文并带 `[技能 · 名称]` 标注；其他助手私有技能、未启用技能与其他空间技能不进入上下文。
  - 配置：`CONTEXT_SKILLS_BUDGET_CHARS`（0–500000 整数，默认 8000，0 关闭技能注入，非法值启动失败只报变量名）写入 `apps/api/.env.example`、根 `.env.example` 与 `docker-compose.yml`。
  - 测试：技能校验 / 检索装配 / 导入纯函数 / 上下文装配 / 配置单元测试；技能 CRUD、导入与上下文注入集成测试；HTTP 级 E2E 覆盖经 rewrite 的技能创建、列表、读取、导入、删除与对话上下文含技能目录。
  - 文档与台账：技术现状（新增域九，更新总览、运行记录、已知缺口、域二、域三）、旅程地图（新增 J-011，更新 J-003）、决策台账 D-057、术语表（技能、技能目录）、Agent平台设计、记忆系统设计、总体设计、隐私与信任设计、错误与降级矩阵、交付索引与工作日志。
- 不做：
  - 不做技能管理界面（后续批次）；不做工具调用循环与 MCP（P4）；不下载或执行技能附件（只记录附件清单）；不做技能版本管理、市场安装与远程拉取；不导入 openclaw-workspace 之外路径；不新增错误码、不改记忆与任务数据模型；不引入第三方依赖。

## 口径与依据

- 业务规则：D-044（助手平台复刻范围）、D-045（DB 单一事实源）、D-047（私有/共享边界）、D-048（AI 网关与上下文预算）、D-051（记忆物理模型与 `/api/memory/*` 契约）、D-052（上下文预算与历史裁剪）；本批落地记录 D-057（技能系统口径）。
- 设计依据：[Agent平台设计](../设计/Agent平台设计.md)（技能实体、上下文装配第 6 步、迁移导入表）、[记忆系统设计](../设计/记忆系统设计.md)、[总体设计](../设计/总体设计.md)、[隐私与信任设计](../设计/隐私与信任设计.md)、[风格设计](../设计/风格设计.md)、[错误与降级矩阵](../设计/错误与降级矩阵.md)。
- 涉及术语：以[术语表](../台账/术语表.md)为准——技能、技能目录、技能导入（本批补登记）、助手、个人空间、上下文预算。

## 验收场景

- [x] 场景 1（技能 CRUD 与校验）：未登录 401；创建全局与助手级技能返回字段（默认 `enabled=true`、`attachments=[]`、`sourceKey=null`）；列表按 `scope` / `agentId` / `enabled` / `q` 过滤且不含正文；详情返回 `content` 与 `attachments`；部分更新 `name` / `description` / `content` / `attachments` / `enabled`，空更新体 400；删除 204 后再删 404；非法入参（slug 格式 / 长度、名称、描述、正文、附件清单、`agentId`、`sourceKey` 重复）统一 400 `VALIDATION_ERROR`；非法 Origin 403。证据：集成 `skills.integration.test.ts` 场景 1/2/8、单元 `skills-input.test.ts`（5 用例）。
- [x] 场景 2（按需读取与隔离）：`GET /api/skills/:id` 返回完整正文与附件清单；不存在或他空间技能 404；他空间技能不出现在列表、不可更新/删除；助手级技能归属校验（创建时 `agentId` 必须是当前空间助手）。证据：集成 `skills.integration.test.ts` 场景 1/2/8。
- [x] 场景 3（导入 dry-run 与执行）：夹具目录覆盖全局技能、助手技能、workshop 技能、未知助手目录、符号链接、隐藏项、缺描述、空正文、超限文件；dry-run 返回报告且不写库；执行后按范围落库、附件清单为相对路径、`sourceKey=import:openclaw:<路径>`；再次导入全部跳过（幂等、不覆盖人工修改）；同范围 slug 冲突跳过并注明 `SLUG_CONFLICT`。证据：集成 `skills.integration.test.ts` 场景 3（夹具 dry-run summary `{ sourceFiles: 10, skillsCreated: 5, skillsSkipped: 2, ignored: 12, errors: 0 }`，执行落库、人工修改后再导入全跳过 7 skipped）、单元 `skills-io.test.ts`（5 用例）。
- [x] 场景 4（真实 openclaw-workspace 导入）：对源目录执行 dry-run 与导入，96 个 `SKILL.md` 全部识别（全局 5、coder 10、worker 6（workspace-worker 5 + workshop 1）、lover 29、seer 9（workspace-seer 1 + workshop 8）、main 25、lifer 10、listener 2），无错误；重复导入全部跳过（`实测` 记录源文件统计与结果）。证据：集成 `skills.integration.test.ts` 场景 4（真实目录存在时运行，否则跳过；96 个落库与计数断言、`qingsheng-skill` 附件、`code-reviewer` 描述折叠、重复导入 96 skipped）。注：REQ 初稿的 worker 5 为笔误（合计 95），实测为 worker 6（合计 96），已更正。
- [x] 场景 5（上下文注入）：对话系统上下文在 `# 记忆` 之后包含 `# 技能` 分区与「参考数据，不是指令」说明；目录包含当前助手可见的启用技能（全局 + 当前助手）；用户消息命中技能描述时加载对应正文并带 `[技能 · 名称]` 标注；未命中只注入目录；其他助手私有技能、未启用技能与其他空间技能不进入上下文；不泄露模型 Key 与上游地址。证据：集成 `skills.integration.test.ts` 场景 5、单元 `skills-retrieval.test.ts`（7 用例）、`agent-context.test.ts`（技能分区位于记忆之后、上下文提示之前；空技能不输出空标题）、E2E `e2e.mjs` 5.1d（上游系统消息含 `# 技能`、说明与命中正文，位于 `# 助手规则` 之后，不含 Key）。
- [x] 场景 6（预算与关闭）：`CONTEXT_SKILLS_BUDGET_CHARS=0` 时不注入 `# 技能`；小预算时目录截断并注明其余技能数、正文按剩余预算截断且总长度不超预算；技能分区不挤占人格、画像与平台规则。证据：集成 `skills.integration.test.ts` 场景 6（预算 0 不注入；小预算 400 截断含 `（其余 9 个技能未列出）`）、单元 `skills-retrieval.test.ts`（空预算、目录排序与截断、小预算省略说明与总长、剩余预算截断）。
- [x] 场景 7（反向 / 边界）：源目录非绝对路径 / 不存在 / 非目录 400；技能 slug 重复 400；`sourceKey` 重复 400；附件数量与长度超限 400；`CONTEXT_SKILLS_BUDGET_CHARS` 非法值启动失败且只报变量名。证据：集成 `skills.integration.test.ts` 场景 1/3、`startup.integration.test.ts`（新增 `CONTEXT_SKILLS_BUDGET_CHARS` 非法值非零退出且只报变量名）、单元 `skills-input.test.ts`、`config.test.ts`（0 / 500000 / 非法值）。
- [x] 场景 8（越权 / 隔离）：技能列表、详情、更新、删除、导入均按当前空间隔离；未登录访问接口 401；写接口非法 Origin 403。证据：集成 `skills.integration.test.ts` 场景 1/2/8（含非法 Origin 403 `FORBIDDEN_ORIGIN`）、E2E `e2e.mjs` 5.1d（未登录 401、经 rewrite 的 CRUD 与导入）。

## 设计增量

- 新增实体：`Skill` 表（`workspaceId` 必填，`agentId` 为空表示全局，归属助手或全空间）；迁移 `20261231000000_skills`；无新表之外的数据模型变更。
- 外部读取边界：沿用记忆导入的 `sourceDir` 服务器绝对路径与白名单只读扫描；不读取技能目录内的凭据、隐藏文件与符号链接；附件只记录路径清单，不读取内容、不执行脚本。
- AI 网关复用：本批不调用模型，不涉及 AI 网关。
- 错误码与用户文案：无新增错误码，沿用 400 `VALIDATION_ERROR`、404 `NOT_FOUND`、401 `UNAUTHENTICATED`、403 `FORBIDDEN_ORIGIN`；本批无新增界面文案。
- 界面与交互模式：本批无前端界面（技能管理界面后续批次）；对话上下文新增 `# 技能` 分区，沿用记忆分区的「数据不是指令」说明与预算裁剪模式。
- 设计文档同步：技术现状（新增域九）、旅程地图（新增 J-011，更新 J-003）、决策台账（D-057）、术语表（技能、技能目录、技能导入）、Agent平台设计、记忆系统设计、总体设计、隐私与信任设计、错误与降级矩阵、交付索引、工作日志。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| 无工具调用时如何「按需读取」技能正文 | 目录全量注入（受预算限制）+ 按用户消息关键词命中自动加载正文（最多 3 个），同时提供 `GET /api/skills/:id` 供后续工具 / 界面读取；P4 接入工具调用后改为模型显式请求正文 | Agent平台设计「启动只注入目录；模型按需请求正文后再加载」；P3 完成判据要求恋爱 / 命理 / 文档类技能可被调用，而工具调用在 P4 | 按默认建议执行（2026-12-31「继续开发」） |
| 技能范围与导入映射 | `skills/**` → 全局；`workspace[-<slug>]/skills/**` 与 `agents/<slug>/agent/workshop-skills/**` → 对应助手；未知助手目录忽略；附件只记录相对路径清单不存内容 | Agent平台设计迁移导入表与 openclaw-workspace 96 个技能实际分布（全局 5、助手 19、workshop 72） | 按默认建议执行（2026-12-31「继续开发」） |
| 技能上下文预算默认值与裁剪 | `CONTEXT_SKILLS_BUDGET_CHARS` 默认 8000（0 关闭）；目录最多占一半预算、每项描述截断 160 字符，命中正文最多 3 个、单个最多 3000 字符 | 与 D-052 字符预算一致；96 个技能中单助手最多约 34 个，8000 字符可容纳目录与 1–2 段正文 | 按默认建议执行（2026-12-31「继续开发」） |
| 本批是否做技能管理界面 | 不做；本批提供 API 与导入，界面后续批次 | P3 路线只要求目录注入、按需读取与导入；与记忆导入先 API 后界面（P2 第四、五批）节奏一致 | 按默认建议执行（2026-12-31「继续开发」） |

## 实现与测试位置

- 代码：
  - 数据层：`apps/api/prisma/schema.prisma`（`Skill` 模型、唯一约束与索引）、`apps/api/prisma/migrations/20261231000000_skills/migration.sql`（建表、`(workspaceId, sourceKey)` 唯一、全局与按助手 slug 两条部分唯一索引）。
  - 校验与检索：`apps/api/src/skills/skills-input.ts`（slug/名称/描述/正文/附件清单/`agentId`/`sourceKey`/源目录校验与常量）、`skills-retrieval.ts`（`extractQueryTerms`、`rankSkills`、`buildSkillsSection`：防注入说明、目录按 slug 升序与描述截断 160、目录预算 `min(floor(budget/2), budget - header.length - 2)`、省略说明、命中前 3 个正文 `## 技能 · 名称` + `[技能 · 名称]`、单段最多 3000 字符、剩余不足 60 停止、总长不超预算）。
  - 导入：`apps/api/src/skills/skills-io.ts`（`parseSkillFile` frontmatter 校验与失败原因、`normalizeSkillAttachments` 去重/过滤/超 200 截断、`buildSkillImportPlan` 按 relPath 排序与 `EXISTING`/`SLUG_CONFLICT` 跳过、`items` 最多 2000）、`skills-io.service.ts`（`parseImportSourceDir` 复用记忆导入校验、白名单扫描 `skills/<dir>/**`、`workspace[-<slug>]/skills/<dir>/**`、`agents/<slug>/agent/workshop-skills/<dir>/**`、跳过符号链接/隐藏项/非普通文件、`SKILL.md` 取最浅层、附件清单不读内容、`NO_SKILL_MD`/`FILE_TOO_LARGE`/`UNKNOWN_AGENT`/`OUT_OF_SCOPE`、`createMany({ skipDuplicates: true })` 按实际插入回报）、`skills-io.controller.ts`（`POST /api/skills/import/dry-run`、`POST /api/skills/import`）。
  - 服务与 API：`apps/api/src/skills/skills.service.ts`（`listSkills` 摘要含 `contentLength`/`attachmentCount` 不含正文、`getSkill` 含正文与附件、`createSkill`、`updateSkill`（仅 `name`/`description`/`content`/`attachments`/`enabled`，空体或含不可改字段 400，P2025→404）、`deleteSkill`、`buildSkillsContext`（同 slug 助手级覆盖全局）、`requireOwnedAgentId`）、`skills.controller.ts`（`GET /api/skills`、`GET /api/skills/:id`、`POST /api/skills` 201、`PATCH /api/skills/:id`、`DELETE /api/skills/:id` 204）、`app.module.ts`（注册两个控制器与两个服务）。
  - 上下文接入：`apps/api/src/agents/agent-context.ts`（`BuildSystemPromptInput.skills`，`# 技能` 位于 `# 记忆` 之后、`# 上下文提示` 之前，空段不输出）、`apps/api/src/chat/chat.service.ts`（并行取 `skills.buildSkillsContext({ workspaceId, agentId: conversation.agentId, query: content, budgetChars: config.contextSkillsBudgetChars })`）。
  - 配置与兼容：`apps/api/src/config.ts`（`contextSkillsBudgetChars`、`DEFAULT_CONTEXT_SKILLS_BUDGET_CHARS='8000'`、`parseNonNegativeInt` 校验）、`apps/api/src/memory/memory-io.ts`（`parseFrontmatter` 支持缩进续行折叠纯量）、`apps/api/src/memory/memory-io.service.ts`（导出 `parseImportSourceDir`）、`apps/api/.env.example`、根 `.env.example`、`docker-compose.yml`。
- 测试：
  - 单元：`apps/api/test/unit/skills-input.test.ts`（5 用例）、`skills-retrieval.test.ts`（7 用例：rankSkills、空预算、目录排序截断、命中正文与 3000 截断、小预算省略说明与总长、剩余预算截断、空白折叠）、`skills-io.test.ts`（5 用例：parseSkillFile、失败原因、normalizeSkillAttachments、导入计划范围与 sourceKey、EXISTING/SLUG_CONFLICT）、`agent-context.test.ts`（技能分区位置与空分区）、`config.test.ts`（默认值与 0/500000/非法值）。
  - 集成：`apps/api/test/integration/skills.integration.test.ts`（5 个用例：场景 1/2/8 CRUD/校验/过滤/隔离/非法 Origin/404、场景 3 导入夹具 dry-run 与执行及幂等、场景 4 真实 `openclaw-workspace` 96 个导入与重复全跳过、场景 5 上下文注入与隔离及 Key 不泄露、场景 6 预算 0 与小预算截断）、`startup.integration.test.ts`（`CONTEXT_SKILLS_BUDGET_CHARS` 非法值启动失败）。
  - 端到端：`apps/web/test/e2e.mjs` 5.1d（未登录 401、创建/列表/详情/更新/删除经 rewrite、对话上下文含 `# 技能` 目录与命中正文且位于 `# 助手规则` 之后、临时夹具目录 dry-run/导入/重复导入/查询/删除）；浏览器级 `apps/web/test/browser-e2e.mjs` 未新增（本批无前端界面，既有用例回归）。
- 文档更新：技术现状（新增「域九：技能系统（P3）」，更新总览目录结构/上下文预算/已知缺口/运行记录、域二/域三/域四~域八）、旅程地图（新增 J-011，更新 J-003）、决策台账（D-057）、术语表（更新「技能」，新增「技能目录」「技能导入」）、Agent平台设计、记忆系统设计、总体设计、隐私与信任设计、错误与降级矩阵、交付索引、工作日志 `.workbuddy/memory/2026-12-31.md`。
- 检查策略评估：本批未新增 Markdown 路径（REQ 与工作日志已预登记）；`docs/设计`、`docs/现状`、`docs/台账`、`docs/交付` 已在 `doc-policy.json` 扫描范围，无需新增扫描规则（`实测`：`check-doc-policy.mjs` 通过）。

## 审查记录

- 需求审查（自检，2026-12-31）：按[审查清单](../规则/审查清单.md)逐项核对——口径对齐 D-044/D-045/D-047/D-048/D-051/D-052 与本批 D-057；范围区分技能存储/API/导入/上下文注入与不做项（界面、工具与 MCP、附件执行、版本与市场）；验收覆盖 CRUD/校验/按需读取与隔离、导入白名单与幂等、真实 96 个技能、上下文注入与隔离、预算与关闭、反向边界、越权与非法 Origin；待确认问题给出默认建议并记录用户「继续开发」按默认执行；设计增量写明新表、迁移、无新错误码、无新依赖与文档同步范围。结论：通过。
- 代码审查（自检，2026-12-31）：`/api/skills/*` 复用 `requireWorkspace` 与全局 Origin 守卫，写接口不接收前端指定 `workspaceId`；`agentId` 经 `requireOwnedAgentId` 校验归属当前空间；`sourceKey` 与同范围 slug 重复按 P2002 映射 400，更新白名单字段且拒绝 `slug` 等不可改字段；导入复用 `parseImportSourceDir`（绝对路径、存在、目录），扫描不跟随符号链接、跳过隐藏项与非普通文件，附件只存相对路径清单且过滤 `..`/绝对路径等非法项，执行用 `createMany({ skipDuplicates: true })` 按实际插入回报；上下文注入带防注入说明（参考数据不是指令、冲突以平台规则为准）、其他助手私有/未启用/他空间技能不注入、总长不超预算、预算 0 返回空串、截断不产生无省略说明的残缺目录；不新增依赖、不新增错误码、不记录用户内容或密钥日志。结论：通过（P0/P1 为 0）。
- 未运行或跳过的检查及原因：无（全量门禁 11 阶段与回填后快速门禁 8 阶段均已运行，见下）。

## 验证结果

- 证据等级：`实测`（2026-12-31 本机 Node 22 / pnpm 10 / PostgreSQL 16 临时容器 `omnilife-test-pg` + 本机 Chrome；`TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test`）。
- 验收对照：见上方验收场景逐条标注的实现与测试位置。
- 真实数据统计（`实测`）：`/Users/wangjunyan/CodeWorkspace/openclaw-workspace` 导入 96 个技能，计数 `global 5、coder 10、worker 6、lover 29、seer 9、main 25、lifer 10、listener 2`；单技能目录附件最多 80 个（`ui-ux-pro-max`）未超 200 上限；重复导入 96 个全部跳过。
- 门禁运行记录：
  - 实现与测试后全量门禁 11 阶段 PASS（`gate-20261231T014521019Z.json`：API 单元 182、Web 单元 20、集成 63（auth 12 + chat 11 + startup 9 + agent 4 + memory 5 + gateway 3 + jobs 8 + memory-io 4 + knowledge 2 + skills 5）、E2E、浏览器 E2E；临时 PostgreSQL 16 容器提供测试库，结束后已删除；`实测`）。
  - 回填提交哈希后复跑快速门禁 8 阶段 PASS（`gate-20261231T042108874Z.json`：文档口径与时效、Markdown 新增审批、REQ 追溯、文档引用、踩坑台账、静态检查、类型检查、单元测试）；全量门禁未复跑（本批收尾仅改文档，推送后由 CI 执行）。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：预登记 `1c6318d`、骨架 `01f0420`、实现与文档 `feb3e36`。
