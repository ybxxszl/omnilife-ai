# REQ-20270101-inbox-bulk P5 第三批：站内收件箱批量操作、按任务筛选与导出

状态：draft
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

- [ ] 场景 1（按任务筛选）：
- [ ] 场景 2（批量删除）：
- [ ] 场景 3（清空收件箱）：
- [ ] 场景 4（导出）：
- [ ] 场景 5（输入校验与兼容）：
- [ ] 场景 6（前端查询串、导出文件名与空态）：
- [ ] 场景 7（收件箱抽屉筛选、勾选删除、清空与导出）：
- [ ] 场景 8（反向 / 边界）：
- [ ] 场景 9（越权 / 隔离与隐私）：

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| 本批范围 | 收件箱批量操作、按任务筛选与导出（批量删除 + 清空 + `taskId` 筛选 + JSON 导出） | 上一批次收尾后用户「继续」，按建议推进 D-065 明确延后的收件箱管理缺口 | 按默认建议执行（2027-01-01「继续」） |
| 任务筛选语义 | `taskId` 为任务 id 或 `none`（来自已删除的任务），与 `q`/`unread`/`limit`/`cursor` 可组合，不校验任务是否属于当前空间（按空间过滤本身不泄露） | 任务删除后收件箱条目 `taskId` 置空，需要能筛出这些条目；与 `q` 校验风格一致 | 按默认建议执行（2027-01-01「继续」） |
| 批量删除与清空 | `POST /api/inbox/bulk-delete` 请求体 `{ ids }`（1–100 个去重 id，返回 `{ deleted, unreadCount }`）；`POST /api/inbox/clear` 清空当前空间（返回 `{ deleted, unreadCount: 0 }`），前端均用原生 `confirm` | 与 `POST /api/inbox/read-all` 的 POST 动作风格一致；硬删除与单条删除一致 | 按默认建议执行（2027-01-01「继续」） |
| 导出格式 | `GET /api/inbox/export` 按当前 `q`/`unread`/`taskId` 返回 JSON `{ generatedAt, total, truncated, items }`，上限 2000 条，前端本地 Blob 下载 `inbox-export-<时间戳>.json` | 与会话整包导出 JSON + 本地 Blob 下载一致；不引入 zip/CSV 依赖 | 按默认建议执行（2027-01-01「继续」） |

## 实现与测试位置

- 代码：
- 测试：
- 文档更新：技术现状 / 旅程地图 / 决策台账 / 术语表 / 设计文档 / 交付索引 / 工作日志

## 审查记录

- 需求审查：
- 代码审查：
- 未运行或跳过的检查及原因：

## 验证结果

- 证据等级（实测 / 文档核对 / 待核验）：
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：
