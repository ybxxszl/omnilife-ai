# REQ-20261230-memory-io P2 第四批 记忆 Markdown 导入导出（openclaw-workspace 迁移与备份）

状态：done
类型：REQ
日期：2026-12-30
流程级别：A 级（新增导入导出模块与文件系统读取边界、跨四表幂等写入、分段与导出重建口径）

## 背景与目标

- 要解决的问题：记忆四表、检索注入与自动沉淀已落地（REQ-20261230-memory-context、REQ-20261230-ai-gateway、REQ-20261230-memory-autofill），但 openclaw-workspace 的历史记忆仍在 Markdown 文件里：7 个助手的 `MEMORY.md`（最大 162 KB）、486 篇顶层每日日记（`memory/YYYY-MM-DD.md`，单篇最大 60 KB）、`shared/*.md`（`environment.md` 174 KB）、`wiki/shared/**` 61 个知识库页面与 `USER.md` 画像都没有进入数据库；D-045 确定的「DB 为主、Markdown 导入导出」只完成了 DB 侧，导出备份与迁移入口缺失。
- 目标结果：提供需登录、按空间隔离的导入（dry-run 报告 + 执行）与导出 API：只读源目录、白名单文件、以 `sourceKey` 幂等；长文档按字符上限分段存储并在导出时还原；每日日记与知识库页面保留原文与 frontmatter 字段；导出按 openclaw 兼容目录布局重建 Markdown 文件且不改变 DB。

## 范围

- 做：
  - 导入源与映射：`workspace/MEMORY.md`（→ main 私有记忆文档）、`workspace-<slug>/MEMORY.md`（→ 对应助手私有记忆文档）、`workspace-*/memory/YYYY-MM-DD.md`（→ 每日日记）、`workspace/USER.md`（→ 用户画像，仅 main 版本）、`shared/*.md`（→ 共享记忆文档）、`wiki/shared/**/*.md` 且带 frontmatter `pageType`（→ 知识库页面，保留 pageType/title/tags/status/sourceIds 与正文）。
  - 导入规则：只读源目录、拒绝符号链接、不跟随目录逃逸；白名单之外的文件/目录一律不读（`DREAMS.md`、`AGENTS.md`、`skills/`、`chat-log/`、`openclaw.json` 等不导入）；未知助手目录（如 `workspace-opencode`）与非 main 的 `USER.md` 只报告不导入；空文件、非法 frontmatter、非法日期文件跳过并计入报告。
  - 长内容与上限：记忆文档按行边界分段，每段 ≤ 18000 字符（低于 `MEMORY_DOCUMENT_CONTENT_MAX=20000`），`sourceKey=import:openclaw:<相对路径>`，第 2 段起追加 `#part-<n>`；同一源文件任一段已存在则整文件跳过（不覆盖人工编辑）；每日日记整篇写入（单篇上限 200000 字符，超出截断并告警）；知识库页面正文上限 500000 字符（超出截断并告警）。
  - API：`POST /api/memory/import/dry-run`（只出报告不写库）、`POST /api/memory/import`（执行并返回报告）、`GET /api/memory/export`（返回按 openclaw 目录布局组织的文件列表与内容，不写库）；需登录、按当前空间隔离、源目录参数非法 400 `VALIDATION_ERROR`、不新增错误码。
  - 导出布局：`workspace[-<slug>]/MEMORY.md`（按分段 `sourceKey` 合并还原）、`workspace[-<slug>]/memory/YYYY-MM-DD.md`（日记，缺 `# 日期` 标题时补上）、`workspace/USER.md`（用户画像）、`workspace[-<slug>]/AGENTS.md`（助手规则）、`shared/<文件名>.md`（共享文档合并还原）、`wiki/shared/<路径>.md`（知识库页面重建 frontmatter）。
  - 文档与台账：技术现状、旅程地图、决策台账（D-055）、术语表（导入报告、导出备份、用户画像）、记忆系统设计、交付索引与工作日志。
- 不做：
  - 不做记忆管理前端界面（下一批次）；不做知识库写入/列表 API；不做导入覆盖更新（已存在即跳过）；不做 zip 打包下载（本批导出返回 JSON 文件列表）。
  - 不导入凭据、ACP 会话库、`DREAMS.md`、cron 运行时数据、技能与自定义文档；不改数据模型与迁移；不新增环境变量。

## 口径与依据

- 业务规则：D-045（DB 单一事实源、Markdown 只做导入导出、日记只增不改）、D-047（私有默认、共享显式）、D-051（记忆物理模型与 `/api/memory/*` 契约）；本批落地记录 D-055（导入导出白名单、幂等、分段与导出重建口径）。
- 设计依据：[记忆系统设计](../设计/记忆系统设计.md)「导入与导出（Markdown）」「隐私与安全」、[Agent平台设计](../设计/Agent平台设计.md)「迁移与导入（openclaw-workspace → DB）」、[隐私与信任设计](../设计/隐私与信任设计.md)「数据导出 / 备份」、[错误与降级矩阵](../设计/错误与降级矩阵.md)。
- 涉及术语：以[术语表](../台账/术语表.md)为准——长期记忆、共享记忆、每日日记、知识库页面、用户画像（本批补登记）、导入报告（本批新增）、导出备份（本批新增）。

## 验收场景

- [x] 场景 1（解析与分段纯函数）：frontmatter 子集解析（标量、行内数组、多行列表、引号与转义）、缺 title 时用 H1/文件名兜底、非法 frontmatter 跳过；记忆文档按行边界分段且段长 ≤ 18000、合并可还原原文、标题带 `（i/n）`；`sourceKey` 生成与解析可逆。（验证：单元 `memory-io.test.ts` 前 4 个用例：frontmatter 标量/行内数组/多行列表/引号/未闭合；知识页字段清洗与兜底及三种失败原因；分段短文本/长文本还原/超长单行硬切/标题不超 120；来源键可逆与非法分段号返回 null）
- [x] 场景 2（dry-run 报告）：指向 openclaw 结构夹具目录，返回各表将创建/跳过数量与忽略原因（未知助手、非 main 的 USER.md、无 frontmatter 的知识页、缺 pageType、子目录、策略排除文件、符号链接）；不写任何表；对真实 `openclaw-workspace` 执行 dry-run 的报告与文件规模一致（`实测`）。（验证：集成 `memory-io.integration.test.ts` 场景 1：未登录 401、非法源目录 7 种入参 400、非法 Origin 403；夹具 dry-run 汇总 `sourceFiles=12, documentsCreated=5, dailyNotesCreated=3, knowledgePagesCreated=2, userProfile=update, ignored=14, errors=0`，忽略项含 `UNKNOWN_AGENT`/`USER_PROFILE_MAIN_ONLY`/`EXCLUDED_BY_POLICY`/`SYMLINK_SKIPPED`/`NOT_KNOWLEDGE_PAGE`/`MISSING_PAGE_TYPE` 等，四表计数为 0；真实源 dry-run `实测`：`sourceFiles=572, documentsCreated=33, dailyNotesCreated=486, knowledgePagesCreated=61, userProfile=update, ignored=84, errors=0`，耗时约 1 秒，与源目录 14 个记忆文档文件、486 篇顶层日期日记、61 个带 frontmatter 知识页一致）
- [x] 场景 3（导入执行与幂等）：执行导入后 `MemoryDocument`（私有/共享、分段、sourceKey）、`DailyNote`（按助手+日期）、`KnowledgePage`（pageType/title/tags/status/sourceIds/body）、`UserProfile`（main 的 USER.md）落库正确；白名单外内容不入库；再次 dry-run 全部为已存在；再次执行不新增行、不覆盖人工修改。（验证：集成 `memory-io.integration.test.ts` 场景 2：main `MEMORY.md` 分 2 段（`（1/2）`/`（2/2）`、`#part-2`、每段 ≤ 18000、合并等于原文）、coder 1 段、共享 2 篇；3 篇日记含 seer 风格标题原文；2 个知识页字段与正文精确匹配；画像等于 main 的 USER.md；`DREAMS`/未知助手/符号链接目标/私有 wiki/聊天记录均未入库；重复 dry-run 全部 skipped 且画像 unchanged；人工改写文档与日记后再次执行行数不变、内容保持人工修改）
- [x] 场景 4（导出重建）：导出返回 `workspace/`、`workspace-<slug>/`、`shared/`、`wiki/shared/` 文件；分段记忆文档合并后与源文件一致；每日日记缺标题时补 `# 日期`、已有标题不重复；知识库页面 frontmatter 字段完整可再次导入（round-trip）；导出不修改数据库。（验证：集成 `memory-io.integration.test.ts` 场景 3：合并后的 `workspace/MEMORY.md` 等于源文；已有标题不重复、API 追加的无标题日记补 `# 2026-12-30`；知识页重建 frontmatter 再经 `parseKnowledgePage` 解析字段一致；忽略文件不导出；导出前后四表计数与 `updatedAt` 不变；导出文件写入临时目录再 dry-run 全部 skipped/unchanged；单元 `memory-io.test.ts` 导出 2 个用例覆盖分段合并、非导入文档独立路径、自动填充共享文档路径、`AGENTS.md`/`USER.md` 与 frontmatter 转义 round-trip）
- [x] 反向 / 边界：源目录不存在/非目录/相对路径/含空字符 → 400；符号链接与未知文件不读取；空文件、非法日期文件名、非法 frontmatter、无 pageType 页面跳过并计数；超长日记/知识页截断并告警；已存在任一分段的文件整文件跳过。（验证：集成场景 1 的参数校验与符号链接/未知文件；单元 `memory-io.test.ts` 导入计划 3 个用例：已存在 `#part-2` 整文件跳过、空文件/缺助手/非法日期忽略、超长日记与知识页截断并产生 2 条 `TRUNCATED` 告警）
- [x] 越权 / 隔离：未登录访问三个接口 401；导入只写入当前登录空间（他空间同名助手与数据不受影响）；导出只返回当前空间数据；非法 Origin 的写请求 403。（验证：集成场景 1 未登录 401 与非法 Origin 403；场景 4：他空间同名 `main` 助手与文档/日记/知识页在导入后原样保留，导入文档归属当前空间助手 id，导出内容不含他空间文档/日记/知识页）

## 设计增量

- 新增实体：无新表、无迁移、无新环境变量；导入映射复用 `MemoryDocument`（`kind=memory|shared`、`sourceKey=import:openclaw:<相对路径>`，分段追加 `#part-n`）、`DailyNote`（`(workspaceId, agentId, date)` 唯一）、`KnowledgePage`（`sourceKey=import:openclaw:<相对路径>`）与 `UserProfile`。
- 外部读取边界：导入源目录由请求体 `sourceDir` 提供（服务器本机绝对路径）；只枚举白名单目录/文件名并只读普通文件，拒绝符号链接、控制字符路径、目录逃逸与超过 2 MB 的单文件；不读取凭据、ACP 会话库、`DREAMS.md`、`AGENTS.md`、技能与聊天记录。
- AI 网关复用：本批不调用模型，不涉及 AI 网关。
- 错误码与用户文案：无新增错误码；未登录沿用 401 `UNAUTHENTICATED`，非法 Origin 沿用 403 `FORBIDDEN_ORIGIN`，源目录参数缺失/非绝对路径/不存在/非目录与 `sourceDir` 非法统一 400 `VALIDATION_ERROR`；导入执行中单文件读取失败/过大只记入报告 `errors`，不使整次导入失败。
- 界面与交互模式：本批无前端界面；导入报告与导出文件列表为 JSON，供下一批次记忆管理界面消费；导出为只读显式操作，不自动外发。
- 设计文档同步：记忆系统设计（实现状态、导入导出规则落地口径）、Agent平台设计（P2 进度、迁移导入落地）、总体设计（领域模型现状、横向演进数据导出）、隐私与信任设计（导出能力现状）、决策台账（D-055）、术语表（导入报告、导出备份、用户画像）、技术现状（新增域七并更新总览/域三/域四/运行记录/已知缺口）、旅程地图（新增 J-009 并更新 J-006）、交付索引。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| 导入源目录如何提供 | 请求体传服务器本机绝对路径 `sourceDir`（单用户自托管，导入在 API 进程内只读扫描白名单文件） | 700+ 文件不适合逐文件上传；D-006 单用户自托管 | 按默认建议执行（2026-12-30「继续开发」） |
| 超出 `MEMORY_DOCUMENT_CONTENT_MAX` 的 `MEMORY.md` / `shared/*.md` 如何处理 | 按行边界分段为多篇文档（每段 ≤ 18000 字符，`sourceKey` 加 `#part-n`），导出时合并还原 | 保留原文、每段仍可编辑与校验；不提高既有校验上限 | 按默认建议执行（2026-12-30「继续开发」） |
| 重复导入是否覆盖已有内容 | 不覆盖：同一源文件任一段/页面/日记已存在即跳过，报告列出；需要更新时先手动删除或后续批次提供显式覆盖 | 日记只增不改（D-045）、避免覆盖人工编辑 | 按默认建议执行（2026-12-30「继续开发」） |
| 导出形态 | 本批返回 JSON（文件路径 + 内容列表），不做 zip 与前端下载界面 | 不引入新依赖；前端与下载入口随记忆管理界面批次 | 按默认建议执行（2026-12-30「继续开发」） |

## 实现与测试位置

- 代码：
  - 纯函数：`apps/api/src/memory/memory-io.ts`（frontmatter 子集解析与 `unquote`、`parseKnowledgePage`、`chunkMarkdown`/`mergeChunks`、`buildImportSourceKey`/`parseImportSourceKey`、`deriveDocumentTitle`/`buildPartTitle`、`buildImportPlan`、`buildExportPayload`、`workspaceDirForSlug` 与上限/前缀常量）。
  - 服务：`apps/api/src/memory/memory-io.service.ts`（`parseSourceDir` 参数校验、`dryRunImport`/`executeImport` 目录白名单扫描（`scanSourceDir`/`scanAgentDir`/`scanSharedDir`/`scanWikiDir`/`scanWikiSubdir`，跳过符号链接/隐藏项/未知助手/策略排除项）、四表 `createMany({ skipDuplicates: true })` 与 `userProfile.upsert` 单事务写入、`exportWorkspace` 只读查询）。
  - 控制器与注册：`apps/api/src/memory/memory-io.controller.ts`（`POST /api/memory/import/dry-run`、`POST /api/memory/import`、`GET /api/memory/export`，`@HttpCode(200)`，`requireWorkspace` 收口）、`apps/api/src/app.module.ts`（注册 `MemoryIoController` 与 `MemoryIoService`）。
- 测试：
  - 单元：`apps/api/test/unit/memory-io.test.ts`（9 个用例：frontmatter、知识页解析、分段与标题、来源键、导入计划创建/跳过/截断、导出重建与 round-trip）。
  - 集成：`apps/api/test/integration/memory-io.integration.test.ts`（4 个用例：鉴权/参数/dry-run 不写库、执行与幂等/不覆盖人工修改、导出重建与再导入、空间隔离）；临时目录夹具覆盖 7 个真实助手中的 main/coder、未知助手 `workspace-opencode`、`shared/`、`wiki/shared/`、`wiki/agents/`、符号链接与根目录凭据文件。
  - 端到端：既有 E2E 与浏览器 E2E 全部通过，无前端改动。
- 文档更新：技术现状（总览目录/运行记录/已知缺口、域三/域四、新增域七）、旅程地图（新增 J-009、更新 J-006）、决策台账（D-055）、术语表（导入报告、导出备份、用户画像）、记忆系统设计、Agent平台设计、总体设计、隐私与信任设计、交付索引、工作日志。
- 检查策略评估：本批未新增 Markdown 路径（REQ 已预登记）；`docs/设计`、`docs/现状`、`docs/台账`、`docs/交付` 已在 `doc-policy.json` 扫描范围，无需新增扫描规则（`实测`：`check-doc-policy.mjs` 通过）。

## 审查记录

- 需求审查（自检，2026-12-30）：按[审查清单](../规则/审查清单.md)逐项核对——口径对齐 D-045/D-047/D-051 与本批 D-055；范围明确区分「导入映射/白名单/分段/幂等/导出/不导入项」，验收覆盖 dry-run 不写库、执行幂等与不覆盖人工修改、导出 round-trip 与不改库、参数校验、符号链接/未知文件/超长截断、未登录与空间隔离；待确认问题给出默认建议并记录用户「继续开发」按默认执行；设计增量写明无新表、外部读取边界、无新增错误码与文档同步范围。结论：通过。
- 代码审查（自检，2026-12-30）：核对 `memory-io.ts` 为纯函数，无 fs/DB 依赖；`parseSourceDir` 仅接受绝对路径且拒绝控制字符/超长，`runImport` 以 `realpath` 为根、`scanSourceDir` 仅按白名单枚举并跳过符号链接与隐藏项，`readSourceFile` 用 `lstat` 确认普通文件、校验路径前缀与 2 MB 上限，凭据文件（`openclaw.json` 等）不在任何读取分支；`executeImport` 以 `createMany({ skipDuplicates: true })` + 单事务写入，唯一约束（`sourceKey`、`(workspaceId, agentId, date)`）保证并发幂等，摘要按实际插入数回报；导入计划对同一源文件任一分段已存在即整文件跳过，不覆盖人工编辑；导出只读查询、按 `sourceKey` 前缀合并分段并排序，`addFile` 处理重名，`withTrailingNewline`/`dailyNoteFileContent` 避免重复标题，知识页 frontmatter 经 `JSON.stringify`/`yamlScalar` 转义并可被 `parseKnowledgePage` 还原；控制器经 `requireWorkspace` 收口、写接口有全局 Origin 守卫与登录守卫；报告不返回绝对源路径之外的文件内容（`sourceDir` 为规范化真实路径），无新增日志输出。结论：通过（P0/P1 为 0）。
- 未运行或跳过的检查及原因：无（快速门禁 8 阶段与全量门禁 11 阶段均已运行，见下）。

## 验证结果

- 证据等级：`实测`（2026-12-30 本机 Node 22 / pnpm 10 / PostgreSQL 16 临时容器 + 本机 Chrome；`TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test`）。
- 验收对照：见上方验收场景逐条标注的实现与测试位置。
- 真实数据 dry-run（`实测`）：以 `MemoryIoService.dryRunImport` 指向 `/Users/wangjunyan/CodeWorkspace/openclaw-workspace`（7 个助手 + `shared/` + `wiki/shared/`）——`sourceFiles=572`、`documentsCreated=33`（14 个源文件分段，含 `MEMORY.md` 162 KB 与 `environment.md` 174 KB）、`dailyNotesCreated=486`、`knowledgePagesCreated=61`、`userProfile=update`、`ignored=84`（隐藏项 12、范围外 46、`DREAMS.md` 7、子目录 2、非 main `USER.md` 6、未知助手 1、非知识页 10）、`errors=0`、`warnings=0`，耗时约 1 秒；未写库。
- 门禁运行记录：
  - 实现与测试后快速门禁 8 阶段全 PASS（`gate-20261230T091457732Z.json`：预登记后复验；API 单元 154、Web 单元 14）。
  - 实现完成后全量门禁 11 阶段全 PASS（`gate-20261230T093109129Z.json`：API 单元 163、Web 单元 14、集成 55（auth 12 + chat 11 + startup 8 + agent 4 + memory 5 + gateway 3 + jobs 8 + memory-io 4）、E2E、浏览器 E2E；临时 PostgreSQL 16 容器提供测试库，结束后已删除；`实测`）。
  - 回填提交哈希后复跑快速门禁 8 阶段全 PASS（报告名与结果见回填提交）；全量门禁未复跑（本批收尾仅改文档，推送后由 CI 执行）。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：预登记 `9238f8d`、骨架 `e77728d`、实现与文档（见提交信息含 `REQ-20261230-memory-io`）。
