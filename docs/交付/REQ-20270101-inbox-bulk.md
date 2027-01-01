# REQ-20270101-inbox-bulk P5 第三批：站内收件箱批量操作、按任务筛选与导出

状态：done
类型：REQ
日期：2027-01-01
流程级别：A 完整（含 API 与输入校验、前端收件箱抽屉批量操作/筛选/导出、单元/集成/E2E/浏览器 E2E 与文档同步）

## 背景与目标

- 要解决的问题：D-065 之后收件箱已支持关键词搜索、游标分页、单条删除与 `/inbox` 直达，但仍不能按任务筛选来源、不能一次删除多条或清空收件箱，也不能把收件箱内容导出留档；这些都是 D-065 明确延后的收件箱管理缺口。
- 目标结果：`GET /api/inbox` 新增 `taskId` 筛选（任务 id 或 `none` 表示来自已删除的任务）；新增 `POST /api/inbox/bulk-delete`（批量删除，1–100 个 id）与 `POST /api/inbox/clear`（清空当前空间收件箱）；新增 `GET /api/inbox/export`（按当前筛选导出 JSON，上限 2000 条并标记是否截断）；收件箱抽屉新增任务筛选下拉、每条复选框与全选已加载、删除选中（N）、清空收件箱与导出（本地 Blob 下载）；补单元、集成、E2E 与浏览器 E2E 测试；同步设计、现状、台账与交付文档。

## 范围

- 做：
  - API：`GET /api/inbox` 新增 `taskId`（任务 id 或 `none`，去首尾空白后非空且 ≤ 100 字符、无控制字符，否则 400 `VALIDATION_ERROR`）；新增 `POST /api/inbox/bulk-delete`（请求体 `{ ids: string[] }`，1–100 个非空去重 id，删除当前空间命中的条目，返回 `{ deleted, unreadCount }`）；新增 `POST /api/inbox/clear`（删除当前空间全部条目，返回 `{ deleted, unreadCount: 0 }`）；新增 `GET /api/inbox/export`（支持 `q`/`unread`/`taskId`，返回 `{ generatedAt, total, truncated, items }`，最多 2000 条）。
  - 输入校验：`scheduled-tasks-input.ts` 新增 `parseInboxTaskFilterParam`、`parseInboxBulkIds` 与 `INBOX_TASK_FILTER_MAX`、`INBOX_BULK_MAX`、`INBOX_EXPORT_MAX`；非法值统一 400 `VALIDATION_ERROR`；不新增错误码。
  - 前端：`task-types.ts` 的 `buildInboxQuery` 支持 `taskId`，新增 `formatInboxExportName`；`InboxDrawer.tsx` 新增任务筛选下拉、每条复选框与全选已加载、删除选中（N）、清空收件箱、导出（本地 Blob 下载 JSON）与对应确认/提示文案；`globals.css` 新增选择区样式。
  - 测试：API 单元（`scheduled-tasks-input.test.ts` 新增筛选与批量 id 校验用例）、集成（`inbox.integration.test.ts` 新增任务筛选/导出与批量删除/清空用例）、Web 单元（`task-types.test.ts` 新增查询串筛选与导出文件名用例）、端到端 `e2e.mjs`（5.1g 扩展筛选/导出/批量删除/清空）、浏览器 E2E `browser-e2e.mjs`（8.59b 扩展任务筛选、导出、勾选删除与清空）。
  - 文档与台账：技术现状、旅程地图（更新 J-017）、决策台账 D-066、术语表（更新站内收件箱）、Agent平台设计、总体设计、AI交互模式、错误与降级矩阵、隐私与信任设计、设计系统、界面用词表、交付索引与工作日志。
- 不做：
  - 不做收件箱全文高亮、时间范围筛选、按任务分组的统计视图、独立收件箱页面、导出 Markdown/CSV/zip、导出异步任务、服务端自动清理/保留期、收件箱条目编辑与重新投递、未读筛选界面；不新增数据表、迁移、环境变量、错误码或第三方依赖。

## 口径与依据

- 业务规则：D-063（定时任务与站内收件箱）、D-065（站内收件箱增强）、D-043（隐私与信任承诺）；本批落地记录 D-066。
- 设计依据：[Agent平台设计](../设计/Agent平台设计.md)、[AI交互模式](../设计/AI交互模式.md)、[总体设计](../设计/总体设计.md)、[错误与降级矩阵](../设计/错误与降级矩阵.md)、[隐私与信任设计](../设计/隐私与信任设计.md)、[设计系统](../设计/设计系统.md)、[界面用词表](../设计/界面用词表.md)。
- 涉及术语：以[术语表](../台账/术语表.md)为准——站内收件箱（本批更新定义）。

## 验收场景

- [x] 场景 1（按任务筛选）：`GET /api/inbox?taskId=…` 仅返回该任务条目、`taskId=none` 返回 `taskId=null`（来自已删除的任务）条目，与 `q`/`unread`/`limit`/`cursor` 组合生效，`unreadCount` 仍为当前空间未读总数；`inbox.integration.test.ts` 用例 3（仅任务甲条目、任务甲未读、`none` 命中孤儿条目、任务+关键词+游标分页组合、未知/他空间任务 id 返回空列表）、`e2e.mjs` 5.1g（任务删除后 `taskId=none` 命中 1 条、原任务 id 0 条、批量任务 `taskId` 命中 2 条）、`browser-e2e.mjs` 8.59c 任务筛选下拉选项与切换空态/恢复。
- [x] 场景 2（批量删除）：`POST /api/inbox/bulk-delete` 请求体 `{ ids }`（1–100 个去首尾空白后非空、≤ 100 字符、无控制字符的 id，去重）只删当前空间命中条目并返回 `{ deleted, unreadCount }`；`inbox.integration.test.ts` 用例 4（含重复 id、不存在 id 与他空间 id 仅计命中 2 条、未读数同步、重复删除返回 `{ deleted: 0, unreadCount: 1 }`）、`e2e.mjs` 5.1g（`[id, not-exist]` 返回 `{ deleted: 1, unreadCount: 1 }`）、`browser-e2e.mjs` 8.59c（全选已加载（2）→ 取消全选 → 勾选一条「删除选中（1）」→「已删除 1 条。」并剩 1 条）。
- [x] 场景 3（清空收件箱）：`POST /api/inbox/clear` 删除当前空间全部条目并返回 `{ deleted, unreadCount: 0 }`，他空间不受影响，重复调用返回 `{ deleted: 0, unreadCount: 0 }`；`inbox.integration.test.ts` 用例 4、`e2e.mjs` 5.1g（非法 Origin 403 → 清空 `{ deleted: 1, unreadCount: 0 }` → 列表空）、`browser-e2e.mjs` 8.59c（清空确认 →「收件箱是空的。」与「已清空收件箱。」→ 清空按钮禁用）。
- [x] 场景 4（导出）：`GET /api/inbox/export` 支持 `q`/`unread`/`taskId`，排序与列表一致 `createdAt desc, id desc`，返回 `{ generatedAt, total, truncated, items }`，最多 2000 条并标记 `truncated`；`inbox.integration.test.ts` 用例 3（全量 4 条顺序与 `taskName`、按任务+关键词 2 条、未读 3 条、`none` 1 条、无匹配 0 条 `truncated: false`）、`e2e.mjs` 5.1g（导出结构、`taskId=none` 1 条、非法 `q` 400）、`browser-e2e.mjs` 8.59c（导出提示「已导出 2 条收件箱内容。」）、`task-types.test.ts` 导出文件名用例。
- [x] 场景 5（输入校验与兼容）：非法 `taskId`（空串/空白/超长/控制字符/重复参数）、非法批量 id（缺失请求体、`{}`、空数组、非数组、含非字符串、空串、超长、控制字符、超过 100 个）与非法导出参数（`q` 超长、`unread=yes`、`taskId=`）均 400 `VALIDATION_ERROR`；`scheduled-tasks-input.test.ts` 两个新用例、`inbox.integration.test.ts` 用例 3/4、`e2e.mjs` 5.1g；既有列表/未读数/标为已读/全部已读/单条删除接口保持兼容。
- [x] 场景 6（前端查询串、导出文件名与空态）：`buildInboxQuery` 在 `limit` 之后按需附带 `taskId`（空白省略），`INBOX_TASK_FILTER_ALL`/`INBOX_TASK_FILTER_NONE` 为 `all`/`none`；`formatInboxExportName` 生成 `inbox-export-<时间戳>.json`（`:` 与 `.` 替换为 `-`）；`task-types.test.ts` 两个新用例（共 9 用例）；有筛选时空态复用「没有找到匹配的收件箱内容。」。
- [x] 场景 7（收件箱抽屉筛选、勾选删除、清空与导出）：`InboxDrawer.tsx` 新增任务筛选下拉（全部任务/来自已删除的任务/各任务）、每条复选框与「全选已加载（N）」、勾选后「删除选中（N）」（原生 `confirm`，提示「已删除 N 条。」）、工具条「导出」（按当前筛选下载 JSON，提示「已导出 N 条收件箱内容。」/截断提示）与「清空收件箱」（原生 `confirm`，提示「已清空收件箱。」，空收件箱且无筛选时禁用），清空条件同时重置关键词与任务筛选；`browser-e2e.mjs` 8.59c 全流程覆盖。
- [x] 场景 8（反向 / 边界）：批量删除仅含不存在/他空间 id 返回 `{ deleted: 0, unreadCount }`；重复删除幂等；清空后重复调用返回 `{ deleted: 0, unreadCount: 0 }`；筛选无结果返回空列表且 `nextCursor: null`；导出无匹配返回 `total: 0` 且 `items: []`；未登录访问列表/导出/批量删除/清空均 401；`inbox.integration.test.ts` 用例 3/4。
- [x] 场景 9（越权 / 隔离与隐私）：列表、筛选、导出、批量删除与清空全部带 `workspaceId`；他空间条目不出现在列表/导出、批量删除不计入且不被删除、清空不影响他空间、他空间任务 id 作筛选返回空结果；写接口（批量删除、清空）非法 Origin 403；`inbox.integration.test.ts` 用例 3/4、`e2e.mjs` 5.1g 非法 Origin 403 断言。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| 本批范围 | 收件箱批量操作、按任务筛选与导出（批量删除 + 清空 + `taskId` 筛选 + JSON 导出） | 上一批次收尾后用户「继续」，按建议推进 D-065 明确延后的收件箱管理缺口 | 按默认建议执行（2027-01-01「继续」） |
| 任务筛选语义 | `taskId` 为任务 id 或 `none`（来自已删除的任务），与 `q`/`unread`/`limit`/`cursor` 可组合，不校验任务是否属于当前空间（按空间过滤本身不泄露） | 任务删除后收件箱条目 `taskId` 置空，需要能筛出这些条目；与 `q` 校验风格一致 | 按默认建议执行（2027-01-01「继续」） |
| 批量删除与清空 | `POST /api/inbox/bulk-delete` 请求体 `{ ids }`（1–100 个去重 id，返回 `{ deleted, unreadCount }`）；`POST /api/inbox/clear` 清空当前空间（返回 `{ deleted, unreadCount: 0 }`），前端均用原生 `confirm` | 与 `POST /api/inbox/read-all` 的 POST 动作风格一致；硬删除与单条删除一致 | 按默认建议执行（2027-01-01「继续」） |
| 导出格式 | `GET /api/inbox/export` 按当前 `q`/`unread`/`taskId` 返回 JSON `{ generatedAt, total, truncated, items }`，上限 2000 条，前端本地 Blob 下载 `inbox-export-<时间戳>.json` | 与会话整包导出 JSON + 本地 Blob 下载一致；不引入 zip/CSV 依赖 | 按默认建议执行（2027-01-01「继续」） |

## 实现与测试位置

- 代码：
  - 后端：`apps/api/src/jobs/scheduled-tasks-input.ts`（`INBOX_TASK_FILTER_MAX`、`INBOX_BULK_MAX`、`INBOX_EXPORT_MAX`、`parseInboxTaskFilterParam`、`parseInboxBulkIds`）、`apps/api/src/jobs/inbox.service.ts`（`parseFilters`/`buildWhere` 共享筛选、`list` 支持 `taskId`、`bulkRemove`、`clear`、`exportItems`）、`apps/api/src/jobs/inbox.controller.ts`（`GET /api/inbox/export`、`POST /api/inbox/bulk-delete`、`POST /api/inbox/clear`，静态路由在 `:id` 之前）。
  - 前端：`apps/web/src/lib/task-types.ts`（`INBOX_TASK_FILTER_ALL`、`INBOX_TASK_FILTER_NONE`、`InboxQueryOptions.taskId`、`buildInboxQuery` 附带 `taskId`、`formatInboxExportName`）、`apps/web/src/app/inbox/InboxDrawer.tsx`（任务筛选下拉、全选已加载与每条复选框、删除选中（N）、清空收件箱、导出与本地 Blob 下载）、`apps/web/src/app/globals.css`（`.inbox-select-bar`、`.inbox-select-all`、`.inbox-item-main`、`.inbox-item-check`）。
- 测试：
  - API 单元：`apps/api/test/unit/scheduled-tasks-input.test.ts`（9 用例，新增任务筛选与批量 id 校验 2 用例）。
  - API 集成：`apps/api/test/integration/inbox.integration.test.ts`（4 用例，新增按任务筛选与导出、批量删除与清空 2 用例）。
  - Web 单元：`apps/web/test/task-types.test.ts`（9 用例，新增任务筛选查询串与导出文件名 2 用例）。
  - 端到端：`apps/web/test/e2e.mjs` 5.1g（任务筛选、导出、清空与批量删除）。
  - 浏览器 E2E：`apps/web/test/browser-e2e.mjs` 8.59c（任务筛选、导出提示、全选与勾选删除、清空收件箱）。
- 文档更新：技术现状 / 旅程地图 / 决策台账（D-066） / 术语表 / 设计文档（Agent平台设计、总体设计、AI交互模式、错误与降级矩阵、隐私与信任设计、设计系统、界面用词表） / 交付索引 / 工作日志

## 审查记录

- 需求审查：范围、口径与 4 项待确认问题均在批次骨架中按默认建议一次确认；不新增数据表、迁移、环境变量、错误码或第三方依赖。
- 代码审查：自审通过；列表与导出共用 `parseFilters`/`buildWhere` 保证筛选语义一致，所有查询、删除、清空与导出均带 `workspaceId` 过滤；批量删除忽略不存在与他空间 id；前端查询串与导出文件名集中在 `task-types.ts`，抽屉沿用既有焦点圈闭与原生 `confirm`。
- 未运行或跳过的检查及原因：无（全量门禁 11 阶段已运行）。

## 验证结果

- 证据等级（实测 / 文档核对 / 待核验）：`实测`（单元、集成、E2E、浏览器 E2E 与全量门禁本机实际运行通过；临时 PostgreSQL 16 测试库 `omnilife-test-pg` + 本机 Chrome）。
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：全量门禁 11 阶段 PASS `gate-20270101T115903749Z.json`（API 单元 289、Web 单元 39、集成 110、E2E、浏览器 E2E）；回填后快速门禁 `gate-20270101T120030467Z.json`。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：预登记 `275f68a`（`scripts/markdown-policy.json`，已推 origin/main）、骨架 `2cf8436`、实现与文档 `cfe4c1d`、回填（本批）。
