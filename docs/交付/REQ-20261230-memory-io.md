# REQ-20261230-memory-io P2 第四批 记忆 Markdown 导入导出（openclaw-workspace 迁移与备份）

状态：draft
类型：REQ
日期：2026-12-30
流程级别：A 级（新增导入导出模块与文件系统读取边界、跨四表幂等写入、分段与导出重建口径）

## 背景与目标

- 要解决的问题：记忆四表、检索注入与自动沉淀已落地（REQ-20261230-memory-context、REQ-20261230-ai-gateway、REQ-20261230-memory-autofill），但 openclaw-workspace 的历史记忆仍在 Markdown 文件里：7 个助手的 `MEMORY.md`（最大 162 KB）、613 篇每日日记（`memory/YYYY-MM-DD.md`，单篇最大 60 KB）、`shared/*.md`（`environment.md` 174 KB）、`wiki/shared/**` 61 个知识库页面与 `USER.md` 画像都没有进入数据库；D-045 确定的「DB 为主、Markdown 导入导出」只完成了 DB 侧，导出备份与迁移入口缺失。
- 目标结果：提供需登录、按空间隔离的导入（dry-run 报告 + 执行）与导出 API：只读源目录、白名单文件、以 `sourceKey` 幂等；长文档按字符上限分段存储并在导出时还原；每日日记与知识库页面保留原文与 frontmatter 字段；导出按 openclaw 兼容目录布局重建 Markdown 文件且不改变 DB。

## 范围

- 做：
  - 导入源与映射：`workspace/MEMORY.md`（→ main 私有记忆文档）、`workspace-<slug>/MEMORY.md`（→ 对应助手私有记忆文档）、`workspace-*/memory/YYYY-MM-DD.md`（→ 每日日记）、`workspace/USER.md`（→ 用户画像，仅 main 版本）、`shared/*.md`（→ 共享记忆文档）、`wiki/shared/**/*.md` 且带 frontmatter `pageType`（→ 知识库页面，保留 pageType/title/tags/status/sourceIds 与正文）。
  - 导入规则：只读源目录、拒绝符号链接、不跟随目录逃逸；白名单之外的文件/目录一律不读（`DREAMS.md`、`AGENTS.md`、`skills/`、`chat-log/`、`openclaw.json` 等不导入）；未知助手目录（如 `workspace-opencode`）与非 main 的 `USER.md` 只报告不导入；空文件、非法 frontmatter、非法日期文件跳过并计入报告。
  - 长内容与上限：记忆文档按行边界分段，每段 ≤ 18000 字符（低于 `MEMORY_DOCUMENT_CONTENT_MAX=20000`），`sourceKey=import:openclaw:<相对路径>`，第 2 段起追加 `#part-<n>`；同一源文件任一段已存在则整文件跳过（不覆盖人工编辑）；每日日记整篇写入（单篇上限 200000 字符，超出截断并告警）；知识库页面正文上限 500000 字符（超出截断并告警）。
  - API：`POST /api/memory/import/dry-run`（只出报告不写库）、`POST /api/memory/import`（执行并返回报告）、`GET /api/memory/export`（返回按 openclaw 目录布局组织的文件列表与内容，不写库）；需登录、按当前空间隔离、源目录参数非法 400 `VALIDATION_ERROR`、不新增错误码。
  - 导出布局：`workspace[-<slug>]/MEMORY.md`（按分段 `sourceKey` 合并还原）、`workspace[-<slug>]/memory/YYYY-MM-DD.md`（日记，缺 `# 日期` 标题时补上）、`workspace/USER.md`（用户画像）、`workspace[-<slug>]/AGENTS.md`（助手规则）、`shared/<文件名>.md`（共享文档合并还原）、`wiki/shared/<路径>.md`（知识库页面重建 frontmatter）。
  - 文档与台账：技术现状、旅程地图、决策台账（D-055）、术语表（导入报告）、记忆系统设计、交付索引与工作日志。
- 不做：
  - 不做记忆管理前端界面（下一批次）；不做知识库写入/列表 API；不做导入覆盖更新（已存在即跳过）；不做 zip 打包下载（本批导出返回 JSON 文件列表）。
  - 不导入凭据、ACP 会话库、`DREAMS.md`、cron 运行时数据、技能与自定义文档；不改数据模型与迁移；不新增环境变量。

## 口径与依据

- 业务规则：D-045（DB 单一事实源、Markdown 只做导入导出、日记只增不改）、D-047（私有默认、共享显式）、D-051（记忆物理模型与 `/api/memory/*` 契约）；本批落地记录 D-055（导入导出白名单、幂等、分段与导出重建口径）。
- 设计依据：[记忆系统设计](../设计/记忆系统设计.md)「导入与导出（Markdown）」「隐私与安全」、[Agent平台设计](../设计/Agent平台设计.md)「迁移与导入（openclaw-workspace → DB）」、[隐私与信任设计](../设计/隐私与信任设计.md)「数据导出 / 备份」、[错误与降级矩阵](../设计/错误与降级矩阵.md)。
- 涉及术语：以[术语表](../台账/术语表.md)为准——长期记忆、共享记忆、每日日记、知识库页面、用户画像、导入报告（本批新增）。

## 验收场景

- [ ] 场景 1（解析与分段纯函数）：frontmatter 子集解析（标量、行内数组、多行列表、引号）、缺 title 时用 H1/文件名兜底、非法 frontmatter 跳过；记忆文档按行边界分段且段长 ≤ 18000、合并可还原原文、标题带 `（i/n）`；`sourceKey` 生成与解析可逆。
- [ ] 场景 2（dry-run 报告）：指向真实 openclaw 结构夹具目录，返回各表将创建/跳过数量与忽略原因（未知助手、非 main 的 USER.md、无 frontmatter 的知识页、子目录、策略排除文件）；不写任何表；对真实 `openclaw-workspace` 执行 dry-run 的报告与文件规模一致（`实测`）。
- [ ] 场景 3（导入执行与幂等）：执行导入后 `MemoryDocument`（私有/共享、分段、sourceKey）、`DailyNote`（按助手+日期）、`KnowledgePage`（pageType/title/tags/status/sourceIds/body）、`UserProfile`（main 的 USER.md）落库正确；再次 dry-run 全部为已存在；再次执行不新增行、不覆盖人工修改（日记与文档内容保持不变）。
- [ ] 场景 4（导出重建）：导出返回 `workspace/`、`workspace-<slug>/`、`shared/`、`wiki/shared/` 文件；分段记忆文档合并后与源文件一致；每日日记缺标题时补 `# 日期`、已有标题不重复；知识库页面 frontmatter 字段完整可再次导入（round-trip）；导出不修改数据库。
- [ ] 反向 / 边界：源目录不存在/非目录/相对路径/含空字符 → 400；符号链接与未知文件不读取；空文件、非法日期文件名、非法 frontmatter、无 pageType 页面跳过并计数；超长日记/知识页截断并告警；已存在任一分段的文件整文件跳过。
- [ ] 越权 / 隔离：未登录访问三个接口 401；导入只写入当前登录空间（他空间同名助手与数据不受影响）；导出只返回当前空间数据；缺少 Origin 的写请求按既有 Origin 守卫拒绝。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| 导入源目录如何提供 | 请求体传服务器本机绝对路径 `sourceDir`（单用户自托管，导入在 API 进程内只读扫描白名单文件） | 700+ 文件不适合逐文件上传；D-006 单用户自托管 | 按默认建议执行（2026-12-30「继续开发」） |
| 超出 `MEMORY_DOCUMENT_CONTENT_MAX` 的 `MEMORY.md` / `shared/*.md` 如何处理 | 按行边界分段为多篇文档（每段 ≤ 18000 字符，`sourceKey` 加 `#part-n`），导出时合并还原 | 保留原文、每段仍可编辑与校验；不提高既有校验上限 | 按默认建议执行（2026-12-30「继续开发」） |
| 重复导入是否覆盖已有内容 | 不覆盖：同一源文件任一段/页面/日记已存在即跳过，报告列出；需要更新时先手动删除或后续批次提供显式覆盖 | 日记只增不改（D-045）、避免覆盖人工编辑 | 按默认建议执行（2026-12-30「继续开发」） |
| 导出形态 | 本批返回 JSON（文件路径 + 内容列表），不做 zip 与前端下载界面 | 不引入新依赖；前端与下载入口随记忆管理界面批次 | 按默认建议执行（2026-12-30「继续开发」） |

## 实现与测试位置

- 代码：待填
- 测试：待填
- 文档更新：技术现状 / 旅程地图 / 决策台账（D-055）/ 术语表 / 记忆系统设计 / 交付索引 / 工作日志

## 审查记录

- 需求审查：待填
- 代码审查：待填
- 未运行或跳过的检查及原因：待填

## 验证结果

- 证据等级（实测 / 文档核对 / 待核验）：待填
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：待填
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：待填
