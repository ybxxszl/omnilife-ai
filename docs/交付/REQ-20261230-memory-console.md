# REQ-20261230-memory-console P2 第五批 记忆管理界面与知识库 API（浏览编辑、导入预览确认与导出下载）

状态：done
类型：REQ
日期：2026-12-30
流程级别：A 级（新增知识库写入/列表 API、前端记忆管理抽屉与导入导出交互、跨前后端文案与 E2E 覆盖）

## 背景与目标

- 要解决的问题：记忆四表、检索注入、自动沉淀与 Markdown 导入导出 API 已落地（REQ-20261230-memory-context、REQ-20261230-memory-autofill、REQ-20261230-memory-io），但用户仍只能通过接口或直接改库使用记忆：没有前端入口查看与编辑记忆条目、文档、每日日记和知识库，也没有导入 dry-run 预览确认与导出下载界面；知识库页面只有导入/导出与检索，缺少写入/列表 API。
- 目标结果：补齐知识库页面 CRUD API（`/api/memory/knowledge-pages`）；新增右侧「记忆管理」抽屉（首页入口与 `/memory` 直达，五个标签页：条目、文档、日记、知识库、导入导出），支持浏览、筛选、新建、编辑、删除（日记只追加）、导入 dry-run 预览与确认执行、导出备份查看与下载；复用既有错误码与设计系统，补单元、集成、端到端与浏览器级测试。

## 范围

- 做：
  - 知识库 API：`GET/POST /api/memory/knowledge-pages`、`PATCH/DELETE /api/memory/knowledge-pages/:id`，需登录、按空间隔离；`pageType` 限 `source|entity|concept|synthesis|report`、`status` 限 `active|draft|archived`（默认 `active`）、`title` 1–200 字符、`body` 1–500000 字符、`tags` 最多 32 个（单个 1–32 字符）、`sourceIds` 最多 100 个（单个 1–200 字符）、可选 `sourceKey`（同空间唯一，创建后不可改）；列表支持 `pageType`/`status`/`q` 过滤（`q` 匹配标题、正文或标签）按更新时间倒序，最多 200 条；非法入参 400 `VALIDATION_ERROR`、不存在或他空间 404 `NOT_FOUND`。
  - 前端记忆管理界面：首页顶栏「记忆管理」按钮与 04 卡片入口；`/memory` 直达自动展开；右侧抽屉（`role="dialog"`、`aria-modal`、焦点圈闭、Esc/遮罩关闭、焦点归还）；五个标签页：
    - 记忆条目：范围/状态/类型/关键词筛选，新建、编辑（正文、类型、范围、标签、状态、置信度）、删除确认。
    - 记忆文档：类型/助手筛选，新建、编辑（标题、正文）、删除确认。
    - 每日日记：按助手与日期范围筛选、按日期查看，追加当日/指定日期段落（说明只增不改，无覆盖/删除）。
    - 知识库：类型/状态/关键词筛选，新建、编辑、删除确认（页面类型、标题、标签、状态、来源 ID、正文）。
    - 导入导出：输入服务器绝对路径 → 预览导入（dry-run 报告摘要、忽略/告警、明细）→ 确认执行导入；导出 Markdown 备份（摘要、文件列表、单文件下载与整包 JSON 下载）。
  - 测试：知识库校验单元测试、知识库 API 集成测试（含检索注入与导出衔接）、Web 纯函数单元测试、HTTP 级 E2E 与浏览器级 E2E 覆盖记忆管理入口与关键交互。
  - 文档与台账：技术现状、旅程地图、决策台账（D-056）、术语表、界面用词表、设计系统、错误与降级矩阵、记忆系统设计、Agent平台设计、总体设计、隐私与信任设计、交付索引与工作日志。
- 不做：
  - 不做导入覆盖更新（仍为已存在跳过）；不做 zip 打包（导出整包为 JSON 文件）；不做用户画像编辑界面；不做助手管理、技能、工具/MCP、定时任务与收件箱（后续批次）；不改数据模型与迁移；不新增环境变量与错误码；不引入前端组件库或第三方依赖。

## 口径与依据

- 业务规则：D-045（DB 单一事实源）、D-047（私有默认、共享显式）、D-051（记忆物理模型与 `/api/memory/*` 契约）、D-055（导入导出白名单、幂等与导出布局）；本批落地记录 D-056（记忆管理界面与知识库 API 口径）。
- 设计依据：[记忆系统设计](../设计/记忆系统设计.md)、[Agent平台设计](../设计/Agent平台设计.md)、[风格设计](../设计/风格设计.md)、[界面用词表](../设计/界面用词表.md)、[设计系统](../设计/设计系统.md)、[错误与降级矩阵](../设计/错误与降级矩阵.md)、[隐私与信任设计](../设计/隐私与信任设计.md)。
- 涉及术语：以[术语表](../台账/术语表.md)为准——记忆条目、记忆文档、每日日记、知识库页面、导入预览（本批补登记）、导出备份、用户画像、记忆管理（本批补登记）。

## 验收场景

- [x] 场景 1（知识库 API）：未登录 401；创建合法页面返回字段（默认 `status=active`、`tags=[]`、`sourceIds=[]`、`sourceKey=null`）；列表按 `pageType`/`status`/`q` 过滤并按更新时间倒序；更新部分字段；删除 204 后再删 404；非法入参（类型/状态/标题/正文/标签/来源 ID/控制字符/重复 `sourceKey`）统一 400；不存在或他空间 404；他空间数据不混入列表。（验证：单元 `memory-input.test.ts` 新增「知识库页面校验」用例；集成 `knowledge.integration.test.ts` 场景 1：19 种非法创建入参、重复 `sourceKey`、非法 Origin 403、7 种过滤参数与更新参数非法、他空间列表/更新/删除均不可见、删除 204 后再删 404）
- [x] 场景 2（知识库与记忆链路衔接）：经 API 创建的知识页出现在 `GET /api/memory/export` 的 `wiki/shared/` 文件中（frontmatter 可再解析）；对话发送时命中的知识页进入系统上下文 `# 记忆` 分区并带 `[知识库 · 类型 · 标题]` 来源标注。（验证：集成 `knowledge.integration.test.ts` 场景 2：导出文件经 `parseKnowledgePage` 解析字段一致；对话系统上下文包含 `[知识库 · concept · 咖啡因耐受] …`；`draft` 状态知识页不注入；响应不含模型 Key 与上游地址）
- [x] 场景 3（前端记忆管理入口与抽屉）：首页顶栏与 04 卡片可打开记忆管理抽屉，`/memory` 直达自动展开；抽屉为 `role="dialog"` + `aria-modal`，初始焦点在关闭按钮，Tab 焦点圈闭，Esc 关闭并归还焦点，打开时锁定背景滚动；标签页切换加载各自数据；`/memory` 未登录重定向登录并保留回跳。（验证：HTTP 级 `e2e.mjs` 5.1b：首页含记忆管理入口且默认不渲染抽屉、`/memory` SSR 含五个标签页与关闭按钮、不展开对话抽屉、悬浮对话按钮隐藏、未登录回跳 `/memory`；浏览器级 `browser-e2e.mjs` 8.6：顶栏入口打开、`role="dialog"`/`aria-modal`、初始焦点关闭按钮、`aria-expanded`、五个标签页、Esc 关闭后焦点归还记忆管理按钮）
- [x] 场景 4（条目/文档/知识库编辑与日记追加）：在界面新建、编辑、删除记忆条目/文档/知识页并反映到列表与接口；日记仅追加并按日期展示；非法输入显示可读错误且保留输入；服务故障显示「服务暂时不可用」类提示并可重试。（验证：浏览器级 `browser-e2e.mjs` 8.6：新建并删除记忆条目（确认框）、新建知识页并出现在列表；`memory-client.ts` 统一错误映射与 401 跳登录；各面板表单本地校验与 `notice--error` 内联提示；`memory-format.test.ts` 6 个用例覆盖展示辅助；HTTP 级 `e2e.mjs` 5.1c 经 rewrite 校验知识页创建/筛选/更新/删除）
- [x] 场景 5（导入预览与导出下载）：输入服务器绝对路径预览导入，展示摘要、忽略/告警与明细且不写库；确认执行后摘要更新为已创建并再次预览全部跳过；导出显示文件数与文件列表，可下载整包 JSON 与单个文件（内容与接口返回一致）。（验证：浏览器级 `browser-e2e.mjs` 8.6：夹具目录预览显示「预览结果」与「创建 1 · 跳过 0」、确认执行后显示「导入结果」与「创建 1 · 跳过 0」、导出文件列表含 `workspace/MEMORY.md` 与「下载整包（JSON）」；导出接口与重建由集成 `memory-io.integration.test.ts` 与 `knowledge.integration.test.ts` 覆盖）
- [x] 反向 / 边界：`sourceKey` 重复 400；知识页标签/来源 ID 超限 400；空正文/超长标题 400；源目录非法 400 显示可读提示；未预览直接执行时给出确认；导出空空间时文件列表为空且不报错。（验证：集成 `knowledge.integration.test.ts` 场景 1 的非法入参矩阵；`memory-client.ts` 将 400 映射为可读文案、`ImportExportPanel.tsx` 对空路径与非绝对路径本地提示且执行前 `window.confirm`；导出空列表在面板显示空态提示）
- [x] 越权 / 隔离：知识库 CRUD 与导出/导入均按当前空间隔离；非法 Origin 的写请求 403；未登录访问 `/memory` 与接口 401。（验证：集成 `knowledge.integration.test.ts` 场景 1：未登录 401、非法 Origin 403、他空间页面列表不可见且更新/删除 404；HTTP 级 `e2e.mjs`：未登录 `/memory` 重定向、未登录知识库接口 401）

## 设计增量

- 新增实体：无新表、无迁移、无新环境变量；知识库 API 复用 `KnowledgePage` 表与 `(workspaceId, sourceKey)` 唯一约束。
- 外部读取边界：沿用导入的 `sourceDir` 服务器绝对路径与白名单只读扫描（D-055）；前端仅展示导入报告与导出文件列表，不接触服务器文件系统；导出下载在浏览器本地生成 Blob 文件，不自动外发。
- AI 网关复用：本批不调用模型，不涉及 AI 网关。
- 错误码与用户文案：无新增错误码；前端新增记忆管理文案映射（`apps/web/src/lib/memory-types.ts` 的 `MEMORY_ERROR_TEXT` 与 `memory-client.ts`），覆盖 `VALIDATION_ERROR`/`NOT_FOUND`/`UNAUTHENTICATED`/`FORBIDDEN_ORIGIN`/服务不可用/网络错误；错误提示保留用户输入；沿用 400 `VALIDATION_ERROR`、404 `NOT_FOUND`、401 `UNAUTHENTICATED`、403 `FORBIDDEN_ORIGIN`。
- 界面与交互模式：新增右侧记忆管理抽屉（宽 `min(920px, 100vw)`，五个标签页）与首页顶栏入口、04 卡片；沿用对话抽屉的焦点圈闭、Esc/遮罩关闭、窄屏适配与减少动效；空态=现状+动作，加载=说正在做什么，成功=轻确认；删除使用确认对话框说清后果；导入执行前确认「已存在跳过、不覆盖人工编辑」。
- 设计文档同步：技术现状（新增域八并更新总览/域四/域七/运行记录/已知缺口）、旅程地图（新增 J-010 并更新 J-006/J-009）、决策台账（D-056）、术语表（记忆管理、导入预览，更新导出备份）、界面用词表（记忆管理相关界面用词）、设计系统（组件清单）、错误与降级矩阵（现状）、记忆系统设计、Agent平台设计、总体设计、隐私与信任设计、交付索引。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| 记忆管理界面形态 | 复用对话抽屉模式的右侧「记忆管理」抽屉，首页顶栏与 04 卡片入口、`/memory` 直达自动展开；五个标签页（条目/文档/日记/知识库/导入导出） | 风格设计「新域走壳 + 面板」、与对话中心一致、避免首页仪表盘化 | 按默认建议执行（2026-12-30「继续开发」） |
| 知识库页面类型与状态取值 | `pageType` 限 `source|entity|concept|synthesis|report`、`status` 限 `active|draft|archived`（默认 `active`）；`sourceKey` 创建后不可改 | 与记忆系统设计分层表、openclaw-workspace 真实数据一致；检索只注入 `active` | 按默认建议执行（2026-12-30「继续开发」） |
| 导出下载形态 | 整包为 JSON 文件（不引入 zip 依赖），并支持逐文件下载 Markdown；导出前展示摘要与文件列表 | D-055 导出返回 JSON 文件列表；不自造 zip 实现 | 按默认建议执行（2026-12-30「继续开发」） |
| 导入执行前是否强制先 dry-run | 不强制，但界面在执行前弹确认说明「已存在会跳过、不覆盖人工编辑」；预览报告与执行报告同结构 | D-055 幂等口径；减少多一步操作 | 按默认建议执行（2026-12-30「继续开发」） |

## 实现与测试位置

- 代码：
  - 知识库 API：`apps/api/src/memory/memory-input.ts`（`KNOWLEDGE_PAGE_TYPES`/`KNOWLEDGE_PAGE_STATUSES` 与标题/正文/标签/来源 ID 校验）、`memory.service.ts`（`listKnowledgePages`/`createKnowledgePage`/`updateKnowledgePage`/`deleteKnowledgePage` 与 `KnowledgePageView`）、`memory.controller.ts`（`GET/POST /api/memory/knowledge-pages`、`PATCH/DELETE /api/memory/knowledge-pages/:id`）。
  - 记忆管理前端：`apps/web/src/app/memory/page.tsx`（`/memory` 直达与登录校验）、`MemoryDrawer.tsx`（抽屉壳、五标签页、焦点圈闭与键盘切换）、`EntriesPanel.tsx`、`DocumentsPanel.tsx`、`DailyNotesPanel.tsx`、`KnowledgePanel.tsx`、`ImportExportPanel.tsx`；`apps/web/src/lib/memory-types.ts`（类型、选项、文案映射）、`memory-client.ts`（统一请求与错误映射、401 跳登录）、`memory-format.ts`（字节/时间/标签/文件名/预览纯函数）；`apps/web/src/app/HomeView.tsx`（顶栏「记忆管理」、04 卡片、抽屉互斥与焦点归还、悬浮按钮隐藏）、`apps/web/src/app/globals.css`（记忆管理抽屉样式）。
- 测试：
  - 单元：`apps/api/test/unit/memory-input.test.ts`（新增知识库校验用例）、`apps/web/test/memory-format.test.ts`（6 个用例）。
  - 集成：`apps/api/test/integration/knowledge.integration.test.ts`（2 个用例：知识库 CRUD/校验/过滤/隔离；导出重建与对话检索注入、草稿不注入）。
  - 端到端：`apps/web/test/e2e.mjs`（5.1b `/memory` SSR 与未登录回跳、首页入口；5.1c 知识库 API 经 rewrite 与导出衔接）；浏览器级 `apps/web/test/browser-e2e.mjs`（8.6 记忆管理抽屉：入口、ARIA/焦点、标签页、新建/删除条目、新建知识页、导入预览与执行、导出、关闭归还焦点）。
- 文档更新：技术现状（总览/运行记录/已知缺口、域四/域七、新增域八）、旅程地图（新增 J-010，更新 J-006/J-009）、决策台账（D-056）、术语表（记忆管理、导入预览、导出备份）、界面用词表、设计系统、错误与降级矩阵、记忆系统设计、Agent平台设计、总体设计、隐私与信任设计、交付索引、工作日志。
- 检查策略评估：本批未新增 Markdown 路径（REQ 已预登记）；`docs/设计`、`docs/现状`、`docs/台账`、`docs/交付` 已在 `doc-policy.json` 扫描范围，无需新增扫描规则（`实测`：`check-doc-policy.mjs` 通过）。

## 审查记录

- 需求审查（自检，2026-12-30）：按[审查清单](../规则/审查清单.md)逐项核对——口径对齐 D-045/D-047/D-051/D-055 与本批 D-056；范围明确区分知识库 API、五标签页界面、导入预览确认与导出下载、不做项；验收覆盖 CRUD/校验/过滤/隔离、检索注入与导出衔接、抽屉无障碍与焦点归还、表单错误与保留输入、导入执行确认、越权与非法 Origin；待确认问题给出默认建议并记录用户「继续开发」按默认执行；设计增量写明无新表、无新错误码、无新依赖与文档同步范围。结论：通过。
- 代码审查（自检，2026-12-30）：知识库 API 复用 `validateTrimmedText` 与列表校验，统一 400 `VALIDATION_ERROR`/404 `NOT_FOUND`，`sourceKey` 重复按 P2002 映射 400、更新不修改 `sourceKey`，`requireWorkspace` 收口且写接口有全局 Origin 守卫；前端 `memory-client.ts` 统一 401 跳登录与错误码文案，不暴露服务端原始 `message`；`MemoryDrawer` 复用对话抽屉的焦点圈闭、Esc/遮罩关闭、背景滚动锁定与焦点归还，标签页支持方向键/Home/End；各面板加载/空/错误/保存态齐全，表单错误保留输入，删除二次确认说清后果，长正文列表用 `previewText` 截断避免渲染超大文档，导出下载用本地 Blob 不自动外发；未新增依赖、未写死主题颜色（仅使用 `:root` 令牌）、未记录用户内容日志。结论：通过（P0/P1 为 0）。
- 未运行或跳过的检查及原因：无（快速门禁 8 阶段与全量门禁 11 阶段均已运行，见下）。

## 验证结果

- 证据等级：`实测`（2026-12-30 本机 Node 22 / pnpm 10 / PostgreSQL 16 临时容器 + 本机 Chrome；`TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test`）。
- 验收对照：见上方验收场景逐条标注的实现与测试位置。
- 门禁运行记录：
  - 实现与测试后全量门禁 11 阶段全 PASS（`gate-20261230T100341360Z.json`：API 单元 164、Web 单元 20、集成 57（auth 12 + chat 11 + startup 8 + agent 4 + memory 5 + gateway 3 + jobs 8 + memory-io 4 + knowledge 2）、E2E、浏览器 E2E；临时 PostgreSQL 16 容器提供测试库，结束后已删除；`实测`）。
  - 回填提交哈希后复跑快速门禁 8 阶段全 PASS（`gate-20261230T100707531Z.json`：文档口径与时效、Markdown 新增审批、REQ 追溯、文档引用、踩坑台账、静态检查、类型检查、单元测试）；全量门禁未复跑（本批收尾仅改文档，推送后由 CI 执行）。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：预登记 `1de44e2`、骨架 `cd59cee`、实现与文档 `20a76b4`。
