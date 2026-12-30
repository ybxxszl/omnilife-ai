# REQ-20261230-agent-persona P1 助手人格与多助手对话

状态：done
类型：REQ
日期：2026-12-30
流程级别：A 级（新模块、改数据模型与对话链路：Agent/UserProfile 表、Conversation.agentId、上下文装配、界面助手选择器）

## 背景与目标

- 要解决的问题：P0 设计（[Agent平台设计](../设计/Agent平台设计.md)、[记忆系统设计](../设计/记忆系统设计.md)，CR-20261230-agent-runtime-design）已落盘，助手运行时尚未实现；当前对话没有助手归属与人格，也没有任何系统上下文，无法复刻 `openclaw-workspace` 的 7 个助手。
- 目标结果：个人空间内置 7 个助手（main / coder / listener / lifer / worker / lover / seer，main 为默认助手），各自带人格与用户画像；会话归属助手且创建后不可变；每轮对话由服务端装配系统上下文；对话抽屉可选择助手，切换助手新建会话、旧会话保留。

## 范围

- 做：
  - 数据模型：`Agent`、`UserProfile` 表；`Conversation.agentId` 必填外键；迁移把历史会话归默认助手 `main`。
  - 7 个助手种子与用户画像：启动时幂等补齐（缺失或占位空人格才写入，不覆盖已有修改）；内容来自 `openclaw-workspace` 的 IDENTITY / SOUL / USER 与 AGENTS 摘要（人工审校，去掉 openclaw 环境专属的文件路径与工具细节）。
  - 上下文装配：平台规则 → 助手人格（名称/定位/IDENTITY/SOUL）→ 用户画像 → 助手规则；作为 `system` 消息置于历史消息之前发给上游。
  - 接口：`GET /api/agents` 返回启用助手列表（不含人格正文）；`POST /api/conversations` 接受可选 `agentId`（缺省默认助手）；`GET /api/conversations` 支持 `agentId` 过滤并返回会话归属；会话视图带 `agentId` 与 `agent: { id, slug, name, emoji }`。
  - 前端：首页与 `/chat` 预取助手列表；对话抽屉顶部助手选择器（emoji + 名称），切换助手新建会话；会话列表与对话头部展示所属助手。
  - 文档与台账：技术现状、旅程地图、决策台账、交付索引、工作日志。
- 不做：
  - 不做记忆、知识库、技能、工具/MCP、定时任务、外部渠道（P2–P6）。
  - 不做助手管理界面（新增/停用/编辑人格）、模型覆盖、上下文预算与截断（P2）。
  - 不做旧会话更换助手（会话归属创建后不可变，D-046）。
  - 不改域一认证与登录逻辑；不新增错误码。

## 口径与依据

- 业务规则：D-044（Web 优先、首批 7 助手）、D-045（DB 为主、Markdown 导入导出）、D-046（Agent 实体与会话归属）、D-047（私有/共享记忆边界）、D-048（AI 网关与上下文预算提前）；本批落地记录 D-049（种子与人格导入）、D-050（会话归属与上下文装配）。
- 设计依据：[Agent平台设计](../设计/Agent平台设计.md)、[AI交互模式](../设计/AI交互模式.md)、[界面用词表](../设计/界面用词表.md)、[隐私与信任设计](../设计/隐私与信任设计.md)。
- 涉及术语：以[术语表](../台账/术语表.md)为准——助手（agent）、人格（persona）、会话（conversation）、个人空间（workspace）。
- 接口契约：
  - `GET /api/agents` → 200 `{ agents: [{ id, slug, name, emoji, theme, isDefault }] }`（启用、按 `sortOrder` 升序；需登录；不含 `identity`/`soul`/`rules`）。
  - `POST /api/conversations` 请求体 `{ title?, agentId? }`：`agentId` 缺省取默认启用助手（默认标记优先，其次排序第一）；不存在/停用/他空间/非法值 → 400 `VALIDATION_ERROR`。
  - `GET /api/conversations?agentId=`：按助手过滤（非法值 400）；会话视图新增 `agentId` 与 `agent: { id, slug, name, emoji }`。
  - 发送消息：上游 `messages[0]` 为 `{ role: 'system', content }`，其后为全量历史（含当前用户消息）。
- 校验与顺序：`agentId` 去首尾空白后 1–100 字符、无控制字符；不校验 UUID 形态，由归属查询判定存在性。发送消息仍沿用既有顺序：内容校验 → 模型配置 → 会话归属 → 生成锁。

## 数据模型约定（Prisma 迁移 `apps/api/prisma/migrations/20261230000000_agent_persona`）

- `Agent`：`id`（uuid）、`workspaceId`（外键 → `Workspace.id`，级联删除）、`slug`、`name`、`emoji`、`theme`、`identity`、`soul`、`rules`（默认空串）、`isDefault`、`enabled`、`sortOrder`、`createdAt`、`updatedAt`；唯一索引 `[workspaceId, slug]`、普通索引 `[workspaceId, sortOrder]`。
- `UserProfile`：`workspaceId`（主键，外键 → `Workspace.id`，级联删除）、`content`、`updatedAt`。
- `Conversation.agentId`：必填外键 → `Agent.id`（`onDelete: Restrict`）；索引 `[workspaceId, agentId, updatedAt]`。
- 升级回填：为每个已有空间插入空人格 `main` 占位，历史会话统一归 `main`；占位人格正文由启动时 `ensureAgentsInitialized` 补齐（不覆盖已有内容）。不提供 down 迁移脚本（沿用 Prisma 前向迁移约定）。

## 验收场景

- [x] 场景 1（种子与幂等）：空库启动后存在 7 个助手，main 为默认且排序第一；重复启动不重复创建、不覆盖人工修改；历史占位空人格会被种子补齐。（验证：集成 `agent.integration.test.ts` 场景 1；单元 `agent-seed.test.ts`）
- [x] 场景 2（助手列表接口）：未登录 401；登录后返回 7 个启用助手（id/slug/name/emoji/theme/isDefault），不含人格正文；停用助手不返回且其历史会话仍可读；他空间助手不返回。（验证：集成 `agent.integration.test.ts` 场景 2；E2E 5.0；单元 `agent-seed.test.ts`）
- [x] 场景 3（会话归属）：不传 `agentId` 创建会话归默认助手 main；传合法 `agentId` 归对应助手；非法/停用/他空间助手 → 400 `VALIDATION_ERROR`；列表支持 `agentId` 过滤且带归属字段；详情与重命名带归属字段；他空间会话不可见不可读。（验证：集成 `agent.integration.test.ts` 场景 3；单元 `chat-input.test.ts`（`validateAgentId`）；E2E 5.1）
- [x] 场景 4（上下文装配）：发送消息时上游首条为 `system` 消息，顺序为平台规则 → 助手人格 → 用户画像 → 助手规则；不同助手人格不同；历史消息在系统消息之后；系统消息不含 API Key 与 Base URL。（验证：集成 `agent.integration.test.ts` 场景 4、`chat.integration.test.ts` 场景 5；单元 `agent-context.test.ts`；E2E 5.1；浏览器 E2E 8.5）
- [x] 场景 5（前端助手切换）：抽屉顶部展示 7 个助手且默认选中当前/默认助手；点击其他助手新建该助手会话并切换头部展示；旧会话保留在列表；会话列表项带助手标识；生成中禁用切换。（验证：浏览器 E2E 8.5；E2E 5.1 `/chat?c=` SSR 断言助手选择器、助手标识且不再展示技术标签；单元 `apps/web/test/server-api.test.ts`）
- [x] 反向 / 边界：空人格/空画像/空规则不产生空段（单元 `agent-context.test.ts`）；`agentId` 非字符串/空串/超长/控制字符 → 400（单元 `chat-input.test.ts`、集成场景 3）；停用助手历史会话仍可读（集成场景 2）。
- [x] 越权 / 隔离：他空间助手不可用于创建会话（集成场景 3）；他空间会话列表不出现、详情 404（集成场景 3、`chat.integration.test.ts` 场景 9）。

## 设计增量

- 新增实体：`Agent`、`UserProfile`；`Conversation.agentId`。
- AI 网关复用：本批仍沿用 `chat/upstream.ts`，仅扩展 `system` 角色；网关收口在 P2。
- 错误码：无新增；助手不可用沿用 `VALIDATION_ERROR`。
- 复用的界面与交互模式：对话抽屉、`AI交互模式` 的「助手选择与切换（P1）」；界面用词沿用助手/会话/个人空间。

## 实现与测试位置

- 代码：
  - 数据：`apps/api/prisma/schema.prisma`、`apps/api/prisma/migrations/20261230000000_agent_persona/migration.sql`。
  - API：`apps/api/src/agents/agent-seed.ts`（7 助手人格与默认画像）、`agent-init.ts`（启动幂等初始化）、`agent-context.ts`（平台规则与上下文装配）、`agent.service.ts`、`agent.controller.ts`；`apps/api/src/chat/chat.service.ts`（归属校验、过滤、系统消息）、`chat-input.ts`（`validateAgentId`）、`chat.controller.ts`（`agentId` 查询参数）、`upstream.ts`（`system` 角色）；`apps/api/src/app.module.ts`、`apps/api/src/main.ts`。
  - Web：`apps/web/src/lib/server-api.ts`（`AgentSummary`、`ConversationSummary.agent`、`fetchAgents`）、`apps/web/src/app/page.tsx`、`apps/web/src/app/chat/page.tsx`、`apps/web/src/app/HomeView.tsx`、`apps/web/src/app/chat/ChatDrawer.tsx`（助手选择器、会话标识、头部助手标签）、`apps/web/src/app/globals.css`。
- 测试：
  - 单元：`apps/api/test/unit/agent-context.test.ts`、`agent-seed.test.ts`、`chat-input.test.ts`（新增 `validateAgentId`）；`apps/web/test/server-api.test.ts`（`fetchAgents`）。
  - 集成：`apps/api/test/integration/agent.integration.test.ts`（4 个用例：种子幂等、助手列表、会话归属与隔离、上下文装配）；更新 `chat.integration.test.ts`（系统消息断言、他空间构造）、`helpers.ts`（启动初始化助手）。
  - 端到端：`apps/web/test/e2e.mjs`（5.0 `/api/agents`、默认 main 系统消息、按 coder 创建会话与人格、按助手过滤、SSR 助手选择器与助手标签）；`apps/web/test/browser-e2e.mjs`（8.5 助手选择器、切换代码助手新建会话、上游系统消息人格）。
- 文档更新：技术现状（总览、域二、新增域三、已知缺口）、旅程地图（J-003/J-004 更新、新增 J-005）、决策台账（D-049、D-050）、隐私与信任设计（数据去向现状）、AI交互模式（助手选择与切换已实现）、Agent平台设计（P0/P1 状态）、交付索引与工作日志。
- 检查策略评估：本批未新增 Markdown 路径（REQ 已预登记）；`docs/设计` 已在 `doc-policy.json` 扫描范围，无需新增扫描规则（`实测`：`check-doc-policy.mjs` 通过）。

## 审查记录

- 需求审查（自检，2026-12-30）：按[审查清单](../规则/审查清单.md)逐项核对——口径对齐 D-044~D-048 与本批 D-049/D-050；边界（非法/停用/他空间助手、空人格段、停用助手历史可读）均有验收与用例；影响面（迁移回填、既有会话/消息测试、E2E 上游消息断言、前端 SSR props）已逐项更新；设计增量已填写（新实体、无新错误码、复用抽屉与模式）；文档同批更新。结论：通过。
- 代码审查（自检，2026-12-30）：核对系统上下文只由服务端装配且不泄露人格正文到列表接口；`agentId` 归属查询带 `workspaceId` 条件；迁移先建表/回填/再设 NOT NULL 与外键；`ensureAgentsInitialized` 只补缺失与空人格占位、不覆盖修改；前端切换助手新建会话且生成中禁用；浏览器 E2E 覆盖真实点击链路。结论：通过（P0/P1 为 0）。
- 未运行或跳过的检查及原因：无（快速门禁 8 阶段与全量门禁 11 阶段均已运行，见下）。

## 验证结果

- 证据等级：`实测`（2026-12-30 本机 Node 22 / pnpm 10 / PostgreSQL 16 临时容器 + 本机 Chrome；`TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test`）。
- 验收对照：见上方验收场景逐条标注的实现与测试位置。
- 门禁运行记录：
  - 快速门禁 8 阶段全 PASS（`gate-20261230T065630332Z.json`：文档口径与时效、Markdown 新增审批、REQ 追溯、文档引用、踩坑台账、静态检查、类型检查、单元测试）。
  - 全量门禁 11 阶段全 PASS（`gate-20261230T070035987Z.json`：API 单元 99、Web 单元 14、集成 33、E2E、浏览器 E2E；临时 PostgreSQL 16 容器提供测试库，结束后已删除；`实测`）。
  - 回填提交哈希后复跑快速门禁 8 阶段全 PASS（`gate-20261230T070506478Z.json`）；全量门禁未复跑（本批收尾仅改文档，推送后由 CI 执行）。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：预登记 `2bf3202`、骨架 `25bdca0`、实现与文档 `dc688ce`。
