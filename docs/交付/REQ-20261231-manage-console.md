# REQ-20261231-manage-console 管理界面缺口补齐（平台管理抽屉与助手管理 API）

状态：done
类型：REQ
日期：2026-12-31
流程级别：A 完整（含后端 API、前端抽屉、单元/集成/E2E/浏览器 E2E 与文档同步）

## 背景与目标

- 要解决的问题：助手运行时（P1 人格与多助手、P2 记忆管理界面、P3 技能系统、P4 工具调用与 MCP 外部工具）的后端能力已齐，但助手管理、技能管理、工具授权与 MCP 服务配置都只有 API，界面上没有入口——首页只有「对话中心」与「记忆管理」；助手的新增/停用/编辑人格、技能的新建/启停/删除/导入、按助手工具授权、MCP 服务增删改与探测都只能靠命令行调接口。
- 目标结果：新增右侧「平台管理」抽屉（`/manage` 直达、首页顶栏与 05 卡片入口，与对话/记忆抽屉互斥），四个标签页——助手（含停用助手、新建/编辑人格、启停）、技能（过滤、查看/新建/编辑/启停/删除、从目录预览导入与执行）、工具授权（按助手选择默认策略或自定义勾选工具）、MCP 服务（增删改、启停、探测工具、令牌只写不读）；补齐助手管理 API（含停用助手列表、详情、创建、部分更新）；工具策略查询返回当前空间全部可注册工具供勾选；补单元、集成、E2E 与浏览器 E2E 测试；同步设计、现状、台账与交付文档。

## 范围

- 做：
  - 助手管理 API：`GET /api/agents/manage`（当前空间全部助手含停用，摘要含 `enabled`、`sortOrder`、人格字数与更新时间，不含人格正文）、`GET /api/agents/:id`（详情含 `identity`/`soul`/`rules`）、`POST /api/agents`（创建自定义助手，默认非默认、`enabled` 默认 `true`）、`PATCH /api/agents/:id`（改 `name`/`emoji`/`theme`/`identity`/`soul`/`rules`/`enabled`/`sortOrder`；默认助手不可停用；`slug`/`isDefault` 等不可改字段 400）；不做硬删除（停用不硬删，保留会话与记忆）。
  - 工具授权辅助接口：新增 `GET /api/tools/registered`（当前空间可注册工具清单：内置工具 + `MCP_ENABLED=true` 时已启用 MCP 服务的外部工具；`GET /api/tools` 与 `GET/PATCH /api/agents/:id/tool-policy` 契约不变）。
  - 平台管理前端：`/manage` 页面、`ManageDrawer`（复用记忆管理抽屉的焦点圈闭、Esc/遮罩关闭、背景滚动锁定、焦点归还与互斥逻辑）、`AgentsPanel`、`SkillsPanel`、`ToolPolicyPanel`、`McpPanel`；首页顶栏「平台管理」按钮与 05 卡片入口；助手变更后刷新对话/记忆抽屉使用的启用助手列表。
  - 错误文案：`UPSTREAM_ERROR` 映射为可读文案（MCP 探测失败时展示），其余沿用既有 `memory-client.ts` 映射（401 跳登录保留回跳）。
  - 测试：`agent-input.test.ts` 单元；`agent.integration.test.ts` 助手管理 API 场景；`tools-service.test.ts` 与 `tools.integration.test.ts` 补 `GET /api/tools/registered` 用例；`manage-types.test.ts` Web 单元；`e2e.mjs` 5.1f 助手管理与注册表段；`browser-e2e.mjs` 8.58 平台管理抽屉交互（助手、技能、工具授权、MCP 服务四个标签页的关键路径与清理）。
  - 文档与台账：技术现状（总览目录结构/已知缺口/各域证据与缺口）、旅程地图（更新 J-005/J-011/J-012/J-013/J-014，新增 J-015）、决策台账 D-061、术语表（平台管理、工具授权等）、Agent平台设计、总体设计、隐私与信任设计、错误与降级矩阵、设计系统、界面用词表、交付索引与工作日志。
- 不做：
  - 不做助手硬删除、模型覆盖、助手排序拖拽界面；不做用户画像编辑界面、导入覆盖更新、会话导出；不做定时任务管理界面与站内收件箱（P5）；不做工具调用历史回放与工具级审批；不改数据模型与迁移；不新增环境变量与错误码；不引入前端组件库或第三方依赖。

## 口径与依据

- 业务规则：D-044（助手平台复刻范围）、D-045（DB 单一事实源）、D-047（私有/共享边界）、D-051（记忆物理模型与 `/api/memory/*` 契约）、D-056（记忆管理界面口径）、D-057（技能系统口径）、D-058（工具调用框架与策略口径）、D-059（写入工具与确认交互口径）、D-060（MCP 客户端与外部工具口径）；本批落地记录 D-061（管理界面缺口补齐口径）。
- 设计依据：[Agent平台设计](../设计/Agent平台设计.md)（助手实体不变量、技能/工具边界、管理界面缺口）、[总体设计](../设计/总体设计.md)、[设计系统](../设计/设计系统.md)、[风格设计](../设计/风格设计.md)、[界面用词表](../设计/界面用词表.md)、[隐私与信任设计](../设计/隐私与信任设计.md)、[错误与降级矩阵](../设计/错误与降级矩阵.md)。
- 涉及术语：以[术语表](../台账/术语表.md)为准——助手、技能、工具、工具策略、外部工具、平台管理（本批补登记）。

## 验收场景

- [x] 场景 1（助手管理 API 与校验）：未登录 401；`GET /api/agents/manage` 返回当前空间全部助手（含停用、按排序）且不含人格正文；`GET /api/agents/:id` 返回人格三段；创建自定义助手返回 201（默认 `enabled=true`、`isDefault=false`、`sortOrder` 递增），非法入参（slug 格式/长度、名称、emoji、主题、人格长度、`sortOrder`）400 `VALIDATION_ERROR`，同空间 slug 重复 400；部分更新可改字段、空体 400、含 `slug`/`isDefault` 等不可改字段 400；默认助手停用 400；停用后不出现在 `GET /api/agents` 但仍在 `GET /api/agents/manage`；不存在或他空间 404 `NOT_FOUND`；非法 Origin 403。
- [x] 场景 2（工具授权注册表）：`GET /api/tools/registered` 返回 `enabled`/`mcpEnabled` 与 `tools`（内置 5 个工具；`MCP_ENABLED=true` 时含已启用 MCP 服务的外部工具，发现失败的服务跳过）；按清单勾选保存 `allow` 后生效 `tools` 与勾选一致；恢复默认策略 `allow=null, deny=[]` 后只读工具可用、写入与外部工具不可用。
- [x] 场景 3（平台管理抽屉与入口）：首页顶栏「平台管理」按钮与 05 卡片打开 `#manage-drawer`（`role="dialog"`、`aria-modal`、焦点圈闭、Esc/遮罩关闭、焦点归还）；`/manage` 直达自动展开（未登录跳登录保留回跳）；与对话/记忆抽屉互斥；四个标签页可切换。
- [x] 场景 4（助手标签页）：列出 7 个内置助手（默认助手有标记）；新建助手后出现在助手列表与对话助手选择器；编辑名称/人格并保存后详情回读一致；停用后从对话助手选择器消失、仍可在平台管理看到并可重新启用；默认助手的停用入口不可用或提示原因。
- [x] 场景 5（技能标签页）：列表按范围/助手/启用/关键词过滤；新建技能（全局/助手级）后出现在列表；查看详情加载正文；编辑名称/描述/正文/附件并保存；启停切换；删除需确认且删除后不再出现；从目录预览导入不写库、执行导入后新增计数正确。
- [x] 场景 6（工具授权标签页）：选择助手后展示默认策略/自定义模式与工具勾选（含只读/写入/外部工具说明）；默认策略下只读勾选、写入未勾选且不可编辑；切换自定义勾选写入工具并保存后生效；切回默认策略恢复只读默认。
- [x] 场景 7（MCP 服务标签页）：列表展示服务名/地址/启用/令牌有无且不回显令牌；新建服务（含令牌）后列表显示「已保存令牌」；编辑时留空保持令牌、勾选清除后变为无令牌；探测显示工具清单（`mcp__…` 名称与说明），探测失败展示可读错误且不泄露令牌；启停切换；删除需确认。
- [x] 场景 8（反向 / 边界）：表单本地校验（必填、长度、slug 格式）给出可读提示并保留输入；401 跳登录并保留回跳；服务不可用显示服务不可用文案；MCP 开关未开启时显示提示说明配置暂不参与对话；工具调用开关未开启时显示提示说明授权保存后待开启生效。
- [x] 场景 9（越权 / 隔离）：助手管理、技能、工具授权、MCP 服务接口均按当前空间隔离（他空间数据 404/不可见）；未登录 401；写接口非法 Origin 403；MCP 令牌不出现在任何接口响应、页面 HTML 与日志中。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| 管理界面形态 | 新增右侧「平台管理」抽屉（`/manage` 直达、首页顶栏按钮与 05 卡片），四个标签页：助手 / 技能 / 工具授权 / MCP 服务 | 与记忆管理抽屉一致（D-056）；风格设计「新域走壳 + 面板，首页保持安静」 | 按默认建议执行（2026-12-31「补齐管理界面缺口」） |
| 助手管理是否支持硬删除 | 不做硬删除；只支持停用（保留会话与记忆），默认助手不可停用；新增/编辑人格与排序号 | Agent平台设计「停用不硬删（保留会话与记忆）」「默认助手不可停用」 | 按默认建议执行（2026-12-31「补齐管理界面缺口」） |
| 工具授权界面如何映射 allow/deny | 简化为两种模式：默认策略（`allow=null, deny=[]`，只读可用）与自定义（勾选的工具即 `allow` 清单，`deny=[]`）；不提供单独的 deny 勾选 | 策略 API 语义中 `allow` 非空即白名单，`deny` 仅用于默认策略下排除只读工具；界面以可用性勾选最直观 | 按默认建议执行（2026-12-31「补齐管理界面缺口」） |
| 技能导入是否进界面 | 进技能标签页：填服务器绝对路径，先预览（dry-run）再确认执行，展示摘要与告警 | 记忆管理界面已有同类导入交互（D-056）；技能导入 API 已就绪（D-057） | 按默认建议执行（2026-12-31「补齐管理界面缺口」） |

## 实现与测试位置

- 代码：后端 `apps/api/src/agents/agent-input.ts`（管理入参校验常量与函数：`validateAgentSlug`/`validateAgentName`/`validateAgentEmoji`/`validateAgentTheme`/`validateAgentPersona`/`validateAgentEnabled`/`validateAgentSortOrder`、`validateAgentCreate`、`validateAgentPatch`；slug `^[a-z][a-z0-9_-]*$` 1–24、名称 1–24、emoji 1–8 码点、主题 1–200、人格 ≤8000、`sortOrder` 0–1000 整数，`slug`/`isDefault`/`toolPolicy` 等不可改字段 400）、`apps/api/src/agents/agent.service.ts`（`AgentManageView`/`AgentDetailView`、`listManageAgents` 含停用不含正文、`getAgent`、`createAgent` 自动 `sortOrder` 最大值 +1 且 `isDefault=false`、`updateAgent` 默认助手停用 400、P2002→400、P2025→404）、`apps/api/src/agents/agent.controller.ts`（路由顺序 `GET /api/agents`、`GET /api/agents/manage`、`GET/PATCH /api/agents/:id/tool-policy`、`GET /api/agents/:id`、`POST /api/agents`、`PATCH /api/agents/:id`）、`apps/api/src/tools/tools.service.ts`（`toToolInfoView`、`listRegisteredTools`：`MCP_ENABLED=false` 只内置工具，开启后并入已启用 MCP 服务外部工具、发现失败跳过）、`apps/api/src/tools/tools.controller.ts`（`GET /api/tools/registered`，`GET /api/tools` 与策略响应契约不变）；前端 `apps/web/src/lib/manage-types.ts`（管理类型、`TOOL_KIND_LABELS`、`SKILL_IMPORT_ACTION_LABELS`/`SKILL_IMPORT_REASON_LABELS`、`parseSkillAttachments`/`formatSkillAttachments`、`isCustomPolicy`/`buildPolicyPayload`/`defaultAllowedNames`/`initialSelectedTools`）、`apps/web/src/lib/memory-types.ts`（`UPSTREAM_ERROR` 可读文案）、`apps/web/src/app/manage/page.tsx`（`/manage` 直达与未登录回跳）、`ManageDrawer.tsx`（四标签页、焦点圈闭、Esc/遮罩关闭、互斥、`openPolicy`）、`AgentsPanel.tsx`、`SkillsPanel.tsx`、`ToolPolicyPanel.tsx`、`McpPanel.tsx`、`apps/web/src/app/HomeView.tsx`（`manageOpen`、顶栏「平台管理」按钮与 05 卡片、三抽屉互斥、`agentList` 本地状态与 `refreshAgents`）、`apps/web/src/app/globals.css`（`.manage-*` 与 `.mem-textarea--tall`，仅用 `:root` 令牌）。
- 测试：单元 `apps/api/test/unit/agent-input.test.ts`（6：slug、名称/emoji/主题、人格、启用与排序号、创建体、部分更新体）、`tools-service.test.ts`（+1 `listRegisteredTools`：关闭只内置、开启并入外部工具）、`apps/web/test/manage-types.test.ts`（5：附件清单解析/格式化、`isCustomPolicy`、`buildPolicyPayload`、默认策略勾选、自定义授权勾选）；集成 `apps/api/test/integration/agent.integration.test.ts`（场景 5 管理 API：401、manage 列表含停用不含正文、详情含人格、404、非法 Origin 403、创建校验 7 种 400、创建 helper 201 与 `sortOrder` 递增、slug 重复 400、启用列表不含停用、部分更新改名/人格/停用、默认助手停用 400、空体/不可改字段/非法 400、默认助手改名 200、不存在或他空间 404、隔离、新助手默认策略与只读工具）、`tools.integration.test.ts`（场景 7 补 `/api/tools/registered` 401/200 与 5 个内置工具）、`mcp.integration.test.ts`（场景 4 补 `/api/tools/registered` 含 `mcp__docs__search` 与 `save_memory` 且响应不含令牌）；端到端 `apps/web/test/e2e.mjs`（5.1f 助手管理与注册表：401、manage/详情/404、非法 Origin 403、非法 slug 400、创建 `e2e-helper` 201、重复 400、PATCH 改名+停用、启用/管理列表差异、重新启用、默认助手停用 400、`slug` 不可改 400、`/api/tools/registered` 401/200 与 5 个内置工具、清理）；浏览器级 `apps/web/test/browser-e2e.mjs`（8.58 平台管理抽屉：入口与 ARIA/焦点、四标签页、新建助手并验证对话选择器、默认/自定义工具授权与恢复默认、新建/停用/编辑/删除技能、新建/探测/清除令牌/删除 MCP 服务、关闭归还焦点；`cdp.click` 先 `scrollIntoView` 再取坐标）。合计 API 单元 255、Web 单元 25、集成 91。
- 文档更新：技术现状（新增「域十一：平台管理界面与助手管理 API（P4 管理界面补齐）」，更新总览目录结构/已知缺口与域二~域十证据与缺口）、旅程地图（更新 J-005/J-011/J-012/J-013/J-014，新增 J-015）、决策台账 D-061、术语表（新增平台管理、工具授权、可注册工具清单，更新助手）、Agent平台设计、总体设计、隐私与信任设计、错误与降级矩阵、设计系统、界面用词表、交付索引与工作日志。

## 审查记录

- 需求审查：主会话自审通过（待确认 4 项按默认建议执行，2026-12-31「补齐管理界面缺口」），验收场景 9 项与批次范围一致；无 P0/P1。
- 代码审查：主会话逐文件自审 + typecheck/lint/全量门禁，P0/P1 为 0；实现中修复：原计划在策略响应增加 `registered` 会破坏既有严格 `deepEqual` 断言，改为新增独立 `GET /api/tools/registered` 并同步需求骨架；`ToolPolicyPanel` 切换助手时旧响应短暂残留（拉取 effect 开头清空）；浏览器 E2E 长表单提交按钮在视口外导致点击落空，`cdp.click` 改为先滚动到可视区再取坐标；技能表单两个 textarea 用 placeholder 区分并补断言选择器。
- 未运行或跳过的检查及原因：无（全量门禁 11 阶段与快速门禁全部运行并通过）。

## 验证结果

- 证据等级（实测 / 文档核对 / 待核验）：`实测`（2026-12-31 本机全量门禁 11 阶段 PASS：API 单元 255、Web 单元 25、集成 91、E2E、浏览器 E2E；临时 PostgreSQL 16 测试库 + 本机 Chrome）。
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：全量 `gate-20261231T143640151Z.json`（11 阶段 PASS）；回填后快速门禁 `gate-20261231T143738255Z.json`（8 阶段 PASS）。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：预登记 `6e75526`、骨架 `8bab05f`、实现与文档 `de876b6`、回填（见提交信息含 `REQ-20261231-manage-console`）。
