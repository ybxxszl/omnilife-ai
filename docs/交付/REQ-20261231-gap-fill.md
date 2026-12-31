# REQ-20261231-gap-fill 剩余小缺口补齐（共享/知识库写入工具、用户画像编辑、导入覆盖更新、会话导出、工具调用历史回放）

状态：done
类型：REQ
日期：2026-12-31
流程级别：A 完整（含后端 API 与工具、前端界面、单元/集成/E2E/浏览器 E2E 与文档同步）

## 背景与目标

- 要解决的问题：助手运行时主体能力与平台管理界面已齐，但仍有五处已知缺口：① 写入工具只有当前助手私有记忆与今日日记，缺共享记忆与知识库页面写入；② 用户画像只有导入与对话上下文注入，没有编辑界面与 API；③ 记忆与技能导入遇到已存在项只跳过不覆盖，源文件更新后无法同步；④ 会话只能查看/重命名/删除，不能导出；⑤ 工具调用过程不落库，刷新或重新打开会话后看不到历史工具调用与确认结果。
- 目标结果：新增内置写入工具 `save_shared_memory` 与 `save_knowledge_page`（默认拒绝、须显式授权并每次确认）；新增用户画像读取与更新 API 及记忆管理抽屉「用户画像」标签页；记忆与技能导入支持可选 `overwrite` 覆盖更新（日记仍只增不改）；新增单会话 Markdown 导出与全部会话导出 API 及对话抽屉导出入口；新增 `ToolCallRecord` 表持久化工具调用记录，会话详情与导出中回放历史工具状态（只读）；补单元、集成、E2E 与浏览器 E2E 测试；同步设计、现状、台账与交付文档。

## 范围

- 做：
  - 写入工具扩展：内置写入工具新增 `save_shared_memory`（`content` 1–1000 字符、可选 `kind` 为 `fact|preference|lesson|decision` 默认 `fact`；写 `MemoryEntry`：`agentId=null`、`privacyTier=shared`、`source=tool`、`tags=[]`、`confidence=1`、`status=active`）与 `save_knowledge_page`（`title` 1–200 字符、`body` 1–20000 字符、可选 `pageType` 为 `concept|entity|source|synthesis|report` 默认 `synthesis`、可选 `tags` 去重后 ≤32 个且单个 1–32 字符；写 `KnowledgePage`：`status=active`、`sourceIds=[]`、`sourceKey=null`）；两者 `kind=write`、默认拒绝、须显式列入 `allow` 且未 `deny`，每次调用复用 `tool_confirmation` 确认流；内置工具总数 7 个（3 只读 + 4 写入）。
  - 用户画像编辑：`GET /api/memory/profile` 返回 `{ profile: { content, updatedAt } }`（无记录时 `content=''`、`updatedAt=null`）；`PUT /api/memory/profile`（body `{ content }`，允许空串清空、≤20000 字符、允许换行与制表、拒绝其他控制字符）upsert `UserProfile` 并返回同结构；需登录、按空间隔离、写接口经全局 Origin 守卫、不新增错误码；前端记忆管理抽屉新增「用户画像」标签页（六个标签页），编辑保存并展示字数与提示，保存后对话上下文注入立即使用新画像。
  - 导入覆盖更新：记忆导入 `POST /api/memory/import/dry-run` 与 `POST /api/memory/import` body 增加可选 `overwrite` 布尔（默认 `false`，非布尔 400 `VALIDATION_ERROR`）；`overwrite=true` 时记忆文档按源文件分段覆盖更新已有分段、创建新增分段、删除源文件变短后多余的旧分段；知识页按 `sourceKey` 覆盖更新 `pageType`/`title`/`tags`/`status`/`body`/`sourceIds`；每日日记仍只增不改（已存在跳过）；用户画像已有覆盖逻辑不变；报告 `summary` 增加 `documentsUpdated`、`documentsDeleted`、`knowledgePagesUpdated`，明细动作新增 `delete`。技能导入 `POST /api/skills/import/dry-run` 与 `POST /api/skills/import` 同样增加可选 `overwrite` 布尔：`overwrite=true` 时同 `sourceKey` 已存在则覆盖更新 `name`/`description`/`content`/`attachments`（保留 `slug`、`agentId` 与 `enabled`），报告 `summary` 增加 `skillsUpdated`。前端记忆导入导出面板与技能导入区增加覆盖更新勾选框与摘要展示。
  - 会话导出：新增 `GET /api/conversations/:id/export` 返回 `{ conversation, exportedAt, filename, markdown }`（单会话 Markdown，含标题、助手、时间、逐条消息与历史工具调用回放）；新增 `GET /api/conversations/export` 返回 `{ generatedAt, summary: { conversations, messages }, files: [{ path, content, bytes }] }`（全部会话各一个 Markdown 文件）；需登录、按空间隔离、不存在或他空间 404 `NOT_FOUND`、不新增错误码；对话抽屉头部新增「导出会话」按钮（本地 Blob 下载 Markdown 并展示状态提示）与会话列表区「导出全部会话」按钮（下载整包 JSON）。
  - 工具调用历史回放：新增 `ToolCallRecord` 表（`workspaceId`、`conversationId`、`messageId`、`toolCallId`、`toolName`、`kind`（`read|write`）、`arguments`、`status`（`done|failed|denied|timeout`）、`summary`、`createdAt`；级联空间、会话与消息）与迁移；`ChatService.streamReply` 在流式过程中收集工具事件并在保存助手消息后写入记录（中止保留部分时同样写入；无助手消息时不写）；`GET /api/conversations/:id` 的助手消息附 `toolCalls`（非空时）；SSE `done` 的 `message` 同样附 `toolCalls`；对话抽屉对历史消息只读回放工具状态（已完成/失败/已拒绝/确认超时 + 工具标签 + 摘要 + 参数预览，不显示允许/拒绝按钮）；会话导出包含工具调用回放。
  - 测试：单元 `memory-input.test.ts`（用户画像校验）、`memory-io.test.ts`（覆盖更新计划）、`skills-io.test.ts`（技能覆盖计划）、`tools-service.test.ts`（新写入工具）、`conversation-export.test.ts`（Markdown 与全部导出）；集成 `profile.integration.test.ts`（用户画像 API 与上下文注入）、`memory-io.integration.test.ts`（覆盖更新与日记不覆盖）、`skills.integration.test.ts`（技能覆盖更新）、`chat.integration.test.ts`（会话导出）、`tools.integration.test.ts`（共享/知识库写入工具与工具记录持久化/回放/拒绝/超时/失败）；Web 单元；`e2e.mjs` 与 `browser-e2e.mjs` 覆盖新接口与界面关键路径。
  - 文档与台账：技术现状、旅程地图、决策台账 D-062、术语表、Agent平台设计、总体设计、隐私与信任设计、错误与降级矩阵、设计系统、界面用词表、交付索引与工作日志。
- 不做：
  - 不做工具级审批与工具调用重试/重放执行（历史回放只读展示）；不做共享记忆/知识库写入的批量接口与撤销；不做用户画像多语言/结构化字段拆分；不做导入删除源文件对应的库内条目（仅记忆文档多余分段随覆盖删除）；不做会话导出 PDF/Word 或后台异步导出；不做站内收件箱与定时任务管理界面（P5）；不新增环境变量与错误码；不引入第三方前端依赖。

## 口径与依据

- 业务规则：D-043（隐私与信任承诺）、D-045（DB 单一事实源）、D-047（私有/共享边界）、D-051（记忆物理模型与 `/api/memory/*` 契约）、D-055（记忆导入导出口径）、D-056（记忆管理界面口径）、D-057（技能系统口径）、D-058（工具调用框架与策略口径）、D-059（写入工具与确认交互口径）、D-060（MCP 客户端与外部工具口径）、D-061（平台管理界面口径）；本批落地记录 D-062（剩余小缺口补齐口径）。
- 设计依据：[Agent平台设计](../设计/Agent平台设计.md)（工具与 MCP、迁移与导入）、[记忆系统设计](../设计/记忆系统设计.md)、[总体设计](../设计/总体设计.md)、[设计系统](../设计/设计系统.md)、[风格设计](../设计/风格设计.md)、[界面用词表](../设计/界面用词表.md)、[隐私与信任设计](../设计/隐私与信任设计.md)、[错误与降级矩阵](../设计/错误与降级矩阵.md)。
- 涉及术语：以[术语表](../台账/术语表.md)为准——共享记忆、知识库页面、用户画像、导入报告、工具调用、工具确认（本批补登记：工具调用记录、导入覆盖更新）。

## 验收场景

- [x] 场景 1（共享记忆与知识库写入工具）：`GET /api/tools` 返回 7 个内置工具（新增 `save_shared_memory`、`save_knowledge_page`，均 `kind=write`）；默认策略下两者不可用且不触发确认；显式 `allow` 后模型调用先产出 `tool_confirmation`，允许后 `save_shared_memory` 写入 `agentId=null, privacyTier=shared, source=tool` 的共享记忆条目（其他助手 `search_memory` 与上下文可见），`save_knowledge_page` 写入 `status=active` 的知识页（默认 `pageType=synthesis`）；拒绝/超时不写入；参数非法返回 `ok:false` 且不写库。
- [x] 场景 2（用户画像 API 与界面）：`GET /api/memory/profile` 未登录 401、初始返回空画像；`PUT /api/memory/profile` 保存后回读一致、再保存覆盖、空串可清空、超长/非字符串/控制字符 400 `VALIDATION_ERROR`、非法 Origin 403、按空间隔离；保存后对话系统上下文包含新画像；记忆管理抽屉「用户画像」标签页可编辑、保存并显示成功提示与字数，刷新后回读一致。
- [x] 场景 3（记忆导入覆盖更新）：`overwrite` 缺省或 `false` 保持既有跳过行为；`overwrite=true` 时 dry-run 报告动作含 `update`/`delete` 且不写库；执行后已存在的记忆文档分段按源文件覆盖更新、源文件变短时删除多余旧分段、新增分段创建，知识页按 `sourceKey` 覆盖更新，每日日记已存在仍跳过（只增不改），用户画像有变化则覆盖；摘要计数 `documentsUpdated`/`documentsDeleted`/`knowledgePagesUpdated` 正确；`overwrite` 非布尔 400。
- [x] 场景 4（技能导入覆盖更新）：`overwrite=true` 时同 `sourceKey` 已存在的技能按源文件覆盖更新名称/描述/正文/附件清单（保留 `slug`、`agentId`、`enabled`），报告动作 `update` 且 `skillsUpdated` 计数正确；缺省或 `false` 仍跳过；`overwrite` 非布尔 400；技能管理抽屉导入区有覆盖更新勾选框。
- [x] 场景 5（会话导出）：`GET /api/conversations/:id/export` 未登录 401、不存在或他空间 404、本空间返回 Markdown 含标题、助手名、全部消息与历史工具调用回放；`GET /api/conversations/export` 返回当前空间全部会话文件列表且不含他空间数据；对话抽屉「导出会话」与「导出全部会话」按钮可点击并展示状态提示，下载内容为 Markdown / JSON。
- [x] 场景 6（工具调用历史回放）：工具调用（只读完成、写入允许完成、用户拒绝、确认超时、工具不可用/失败）在助手消息保存后落库 `ToolCallRecord`，`GET /api/conversations/:id` 的助手消息 `toolCalls` 按发生顺序返回工具名、类型、状态、参数与摘要；SSE `done` 的 `message` 同样含 `toolCalls`；刷新/重新打开会话后对话抽屉只读展示历史工具状态且不显示允许/拒绝按钮；用户消息无 `toolCalls`；跨空间隔离。
- [x] 场景 7（会话导出含工具回放）：导出 Markdown 包含工具调用状态、工具名与摘要；全部会话导出同样包含。
- [x] 场景 8（反向 / 边界）：用户画像超长、非法控制字符、空体 400；导入 `overwrite` 非布尔 400；工具参数非法（缺 `title`/`body` 超长/`pageType` 非法/`tags` 非法）返回 `ok:false` 且不写库；导出空会话（无消息）仍返回合法 Markdown；工具调用记录保存失败不影响助手回复落库与 `done`（记录写入失败仅记日志）。
- [x] 场景 9（越权 / 隔离与隐私）：用户画像、导入覆盖、会话导出、工具调用记录均按当前空间隔离；未登录 401、写接口非法 Origin 403；导出内容不含模型 Key、MCP 令牌与系统提示词；历史工具记录仅存参数与摘要，不存工具完整返回内容。

## 设计增量

- 新增实体/字段：`ToolCallRecord` 表与迁移（`workspaceId`、`conversationId`、`messageId`、`toolCallId`、`toolName`、`kind`、`arguments`、`status`、`summary`、`createdAt`）；无其他表结构变更。
- 外部读取边界：不新增外部调用；写入工具只写当前空间数据库（共享记忆条目、知识库页面）；导出只读当前空间数据库、不写磁盘。
- AI 网关复用：新写入工具复用既有 `AiGateway.streamChatWithTools` 确认流（`shouldConfirm` / `createConfirmation` / `waitForConfirmation`），网关协议无需改动。
- 错误码与用户文案：不新增错误码，沿用 400 `VALIDATION_ERROR`、404 `NOT_FOUND`、401 `UNAUTHENTICATED`、403 `FORBIDDEN_ORIGIN`；新增界面文案：用户画像保存提示、导出提示、导入覆盖更新勾选与摘要标签、工具记录状态沿用「已完成/失败/已拒绝/确认超时」。
- 界面与交互模式：记忆管理抽屉新增「用户画像」标签页（复用 `.mem-form` / `.mem-textarea` 与 `.notice--ok`）；导入导出面板与技能导入区增加覆盖更新勾选；对话抽屉头部导出按钮与历史工具状态列表复用 `.tool-status` 样式（只读，无确认按钮）。
- 设计文档同步：技术现状、旅程地图（更新 J-003/J-006/J-009/J-011/J-012/J-013/J-014/J-015 并新增 J-016）、决策台账 D-062、术语表、Agent平台设计、记忆系统设计、总体设计、隐私与信任设计、错误与降级矩阵、设计系统、界面用词表、交付索引与工作日志。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| 本批范围 | 一批补齐 5 项小缺口：共享记忆/知识库写入工具、用户画像编辑界面、导入覆盖更新、会话导出、工具调用历史回放 | 用户选择「全部小缺口一批补齐（推荐）」（2026-12-31「补缺口」） | 按默认建议执行（2026-12-31「补缺口」） |
| 共享记忆与知识库写入工具口径 | 新增 `save_shared_memory` 与 `save_knowledge_page` 两个内置写入工具，均默认拒绝、须显式授权并每次确认；知识页正文工具侧上限 20000 字符，`pageType` 默认 `synthesis` | 与现有写入工具一致（D-059）；共享记忆为全局可见数据需保守确认；20000 字符避免确认预览与工具参数过大 | 按默认建议执行（2026-12-31「补缺口」） |
| 导入覆盖更新范围 | 记忆导入（文档分段覆盖/删除多余分段、知识页覆盖）与技能导入（按 `sourceKey` 覆盖名称/描述/正文/附件）均支持可选 `overwrite`；每日日记仍只增不改；默认 `false` 保持原行为 | 日记只增不改是 D-045/D-051 不变量；`overwrite` 显式开启避免误覆盖人工编辑 | 按默认建议执行（2026-12-31「补缺口」） |
| 工具调用历史回放口径 | 新增 `ToolCallRecord` 持久化工具名、类型、参数、状态与摘要；会话详情与导出回放只读展示，不提供重新执行与工具级审批 | 回放解决刷新丢失；不存完整工具返回内容控制体积与隐私；重新执行会绕过确认边界 | 按默认建议执行（2026-12-31「补缺口」） |

## 实现与测试位置

- 代码：后端 `apps/api/src/tools/tool-registry.ts`（新增 `save_shared_memory`/`save_knowledge_page` 定义与 JSON Schema，内置工具 7 个）、`tools.service.ts`（两写入工具执行与参数校验、`isWriteTool(name)` 按内置定义与 `mcp__` 前缀判定写入类）、`chat/chat.service.ts`（流式收集工具事件并在助手消息保存后写入 `ToolCallRecord`，中止保留部分同样写入、记录写入失败仅记日志；`getConversation` 助手消息与 SSE `done.message` 附 `toolCalls`；`exportConversation`/`exportAllConversations`）、`chat/conversation-export.ts`（单会话 Markdown 与整包文件列表重建）、`chat/chat.controller.ts`（`GET /api/conversations/:id/export`、`GET /api/conversations/export`）、`memory/memory-input.ts`（用户画像内容校验：允许空串、≤20000 字符、允许换行与制表、拒绝其他控制字符）、`memory/memory.service.ts` / `memory.controller.ts`（`getUserProfile`/`updateUserProfile` 与 `GET/PUT /api/memory/profile`）、`memory/memory-io.ts` / `memory-io.service.ts`（`overwrite` 布尔与覆盖计划：记忆文档分段更新/新增/删除多余分段、知识页覆盖，日记仍只增不改，报告新增 `documentsUpdated`/`documentsDeleted`/`knowledgePagesUpdated` 与 `delete` 动作）、`skills/skills-io.ts` / `skills-io.service.ts`（技能 `overwrite` 覆盖计划：按 `sourceKey` 覆盖 `name`/`description`/`content`/`attachments` 并保留 `slug`/`agentId`/`enabled`，报告新增 `skillsUpdated`）、`prisma/schema.prisma` 与迁移 `20261231040000_tool_call_records`（`ToolCallRecord` 表与索引、级联外键）；前端 `apps/web/src/app/memory/ProfilePanel.tsx`（用户画像编辑/保存/清空/字数与提示）、`memory/MemoryDrawer.tsx`（六标签页）、`memory/ImportExportPanel.tsx`（覆盖更新勾选与摘要）、`manage/SkillsPanel.tsx`（覆盖更新勾选与摘要）、`chat/ChatDrawer.tsx`（历史工具调用只读回放 `.tool-status--history`、导出会话/导出全部会话按钮与状态提示）、`lib/memory-types.ts`（`IMPORT_ACTION_LABELS.delete`/`IMPORT_IGNORE_REASON_LABELS.EXTRA_PART`/`ImportSummary` 新字段/`UserProfileResponse`）、`lib/manage-types.ts`（`SKILL_IMPORT_ACTION_LABELS.update`）、`lib/server-api.ts`、`app/globals.css`（导出提示与历史回放样式）。
- 测试：单元 `apps/api/test/unit/conversation-export.test.ts`（4 个用例：Markdown 结构/空会话/工具状态行/整包文件与字节数）、`memory-input.test.ts`（用户画像校验）、`memory-io.test.ts`（覆盖更新计划与多余分段删除）、`skills-io.test.ts`（技能覆盖计划与保留字段）、`tools-service.test.ts`（`save_shared_memory`/`save_knowledge_page` 写入、校验与默认策略不可用）；集成 `apps/api/test/integration/profile.integration.test.ts`（场景 2：401、初始/清空、保存覆盖、校验 8 种非法、非法 Origin 403、空间隔离与对话上下文注入）、`memory-io.integration.test.ts`（场景 3 覆盖更新与 `overwrite` 非布尔 400、日记不覆盖）、`skills.integration.test.ts`（场景 4 覆盖更新、保留字段、`overwrite` 非布尔 400）、`chat.integration.test.ts`（场景 5 + 7 会话导出：401、单会话/空会话/404/他空间隔离、全部导出与不改库）、`tools.integration.test.ts`（缺口场景 1：共享记忆与知识库写入工具默认不可用、显式授权确认流、拒绝/非法参数不写库、其他助手可见；缺口场景 6 + 7：5 种状态落库、`done.toolCalls`、详情回放、用户消息无、导出与全部导出、空间隔离、记录写入失败不影响 `done`）；Web 单元 `apps/web/test/memory-types.test.ts`（3 个用例）、`manage-types.test.ts`（技能导入 `update` 标签）；端到端 `apps/web/test/e2e.mjs`（5.1b 用户画像标签、5.1c 用户画像 API、5.1d 技能覆盖更新、5.1e 工具清单 7 项与工具历史回放/导出、5.1f 注册表 7 项）；浏览器级 `apps/web/test/browser-e2e.mjs`（8.6 六标签页、用户画像编辑保存与重开回读、覆盖导入预览与执行；8.56 历史工具调用只读回放、导出单会话 Markdown 与全部会话 JSON 下载）。
- 文档更新：技术现状（新增 D-062 相关能力描述并更新总览目录结构/运行记录/已知缺口与域二~域十一证据与缺口）、旅程地图（更新 J-003/J-006/J-009/J-010/J-011/J-012/J-013/J-015，新增 J-016）、决策台账 D-062、术语表（新增工具调用记录/导入覆盖更新/会话导出，更新工具/工具调用/用户画像/导入报告/记忆管理/导入预览）、记忆系统设计、Agent平台设计、总体设计、隐私与信任设计、错误与降级矩阵、AI交互模式、设计系统、界面用词表、交付索引与工作日志。

## 审查记录

- 需求审查：主会话自审通过（待确认 4 项按默认建议执行，2026-12-31「补缺口」选择「全部小缺口一批补齐（推荐）」），验收场景 9 项与批次范围一致；无 P0/P1。
- 代码审查：主会话逐文件自审 + typecheck/lint/全量门禁，P0/P1 为 0；实现与测试中修复：① `chat.service.ts` 原按当前助手可用工具集合判定 `kind`，未授权工具被强行调用时记为 `read`，改为 `ToolsService.isWriteTool`（内置定义 + `mcp__` 前缀）判定；② 工具调用记录用例的拒绝提示词含「不允许」导致导出断言误命中，改为不含该词；③ 浏览器 E2E 用户画像输入未清空原内容导致保存为拼接文本，`cdp.fill` 增加 `replace` 全选替换；④ 历史工具回放复用 `.tool-status` 类名使实时状态清除断言误判，断言改为 `.tool-status[aria-label="工具调用"]`；⑤ 抽屉重开入场动画期间点击偏移，增加动画结束等待。
- 未运行或跳过的检查及原因：无（全量门禁 11 阶段与快速门禁全部运行并通过）。

## 验证结果

- 证据等级（实测 / 文档核对 / 待核验）：`实测`（2026-12-31 本机全量门禁 11 阶段 PASS：API 单元 264、Web 单元 28、集成 97、E2E、浏览器 E2E；临时 PostgreSQL 16 测试库 + 本机 Chrome）。
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：全量 `gate-20261231T154006939Z.json`（11 阶段 PASS）；回填后快速门禁 `__QUICK_GATE__`（8 阶段 PASS）。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：预登记 `695381f`、骨架 `e050552`、实现与文档（见提交信息含 `REQ-20261231-gap-fill`）、回填（见提交信息含 `REQ-20261231-gap-fill`）。
