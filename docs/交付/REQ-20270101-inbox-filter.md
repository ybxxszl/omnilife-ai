# REQ-20270101-inbox-filter P5 第五批：站内收件箱时间范围筛选与关键词高亮

状态：done
类型：REQ
日期：2027-01-01
流程级别：B 标准（API 输入校验与查询筛选、前端列表与导出沿用、单元/集成/E2E/浏览器 E2E 与文档同步；不新增数据表、迁移、环境变量与错误码）

## 背景与目标

- 要解决的问题：D-065/D-066 收件箱已支持关键词搜索、按任务筛选、批量操作与导出，但明确不做时间范围筛选与关键词高亮；收件箱条目按时间累积后，用户只能按关键词与任务筛选，无法只看某段时间的结果，也无法在标题与正文中直观看到关键词命中的位置。
- 目标结果：`GET /api/inbox` 与 `GET /api/inbox/export` 新增 `from`/`to` 时间范围筛选（带时区 ISO 8601，`createdAt` 含边界，`from <= to`，可与 `q`/`unread`/`taskId`/`cursor`/`limit` 组合）；收件箱抽屉新增开始时间/结束时间（`datetime-local`）表单、客户端校验与清空条件、列表与导出沿用；列表标题与正文按已应用关键词做大小写不敏感高亮（`<mark class="inbox-highlight">`）；补单元、集成、E2E 与浏览器 E2E 测试并同步文档。

## 范围

- 做：
  - 输入校验：`scheduled-tasks-input.ts` 新增 `INBOX_TIME_PARAM_MAX=40` 与 `parseInboxTimeParam`（未提供或仅空白返回 undefined；非字符串、非带时区 ISO 8601、日期时间不存在、超过 40 字符、含控制字符返回 null），非法 400 `VALIDATION_ERROR`。
  - 后端：`inbox.service.ts` 的 `parseFilters`/`buildWhere` 支持 `from`/`to` 并校验 `from <= to`，列表与导出共用；不新增错误码、数据表、迁移、环境变量与依赖。
  - 前端：`task-types.ts` 的 `InboxQueryOptions` 与 `buildInboxQuery` 支持 `from`/`to`，新增 `localTimeToIso`、`validateInboxTimeRange`、`highlightKeyword`；`InboxDrawer.tsx` 新增开始时间/结束时间输入、表单校验提示、清空条件与导出沿用、标题与正文高亮；`globals.css` 新增 `.inbox-highlight`。
  - 测试：API 单元（`scheduled-tasks-input.test.ts` 新增时间参数校验用例）、集成（`inbox.integration.test.ts` 新增时间范围筛选与导出用例）、Web 单元（`task-types.test.ts` 新增查询串、时间转换/校验与高亮用例）、端到端 `e2e.mjs`（5.1g 扩展）、浏览器 E2E `browser-e2e.mjs`（新增 8.59d）。
  - 文档与台账：技术现状、旅程地图（J-017）、决策台账 D-068、术语表、Agent平台设计、总体设计、AI交互模式、错误与降级矩阵、设计系统、界面用词表、隐私与信任设计、交付索引与工作日志。
- 不做：
  - 不做按日期（`YYYY-MM-DD`）或本地时区自然日解析、不做相对时间预设（最近 24 小时等）与服务端时区换算；不做导出 Markdown/CSV、按任务分组统计、独立收件箱页面、服务端清理/保留期与未读筛选界面；不做高亮样式自定义或正则搜索；不新增错误码、数据表、迁移、环境变量与第三方依赖。

## 口径与依据

- 业务规则：D-063（定时任务与站内收件箱）、D-065/D-066（收件箱增强、批量操作与导出）、D-043（隐私与信任承诺）；本批落地记录 D-068。
- 设计依据：[Agent平台设计](../设计/Agent平台设计.md)、[总体设计](../设计/总体设计.md)、[AI交互模式](../设计/AI交互模式.md)、[错误与降级矩阵](../设计/错误与降级矩阵.md)、[设计系统](../设计/设计系统.md)、[界面用词表](../设计/界面用词表.md)、[隐私与信任设计](../设计/隐私与信任设计.md)。
- 涉及术语：以[术语表](../台账/术语表.md)为准——站内收件箱（本批更新）、关键词高亮（本批新增）。

## 验收场景

- [x] 场景 1（时间范围筛选）：`GET /api/inbox` 支持 `from`/`to`（含边界 `gte`/`lte`），只传一端、空白视为未提供，与 `q`/`unread`/`taskId`/`limit`/`cursor` 组合，`unreadCount` 仍为当前空间未读总数，空间隔离不变；`inbox.integration.test.ts` 新增用例（只 from、只 to、两端含边界、from=to、时区偏移等价、空白视为未提供、与关键词/未读/任务/游标组合、他空间条目排除）、`e2e.mjs` 5.1g（from/to 边界、组合关键词、`+08:00` 偏移）。
- [x] 场景 2（导出沿用）：`GET /api/inbox/export` 同样支持 `from`/`to` 且与列表筛选结果一致；`inbox.integration.test.ts` 新增用例（时间范围与关键词+任务组合导出）、`e2e.mjs` 5.1g（导出时间范围命中与不命中）。
- [x] 场景 3（输入校验）：`from`/`to` 非 ISO 8601 带时区时间、非法日期（如 2 月 30 日）、超长或含控制字符、`from > to` 均 400 `VALIDATION_ERROR`；`from = to` 合法；`scheduled-tasks-input.test.ts` 新增用例（共 12 用例）、`inbox.integration.test.ts`（列表与导出非法参数 8 组）、`e2e.mjs` 5.1g（列表与导出 400）。
- [x] 场景 4（前端表单与查询）：`datetime-local` 输入转 ISO 并附带 `from`/`to`，非法顺序提示「开始时间不能晚于结束时间。」，格式非法提示「时间格式不对，请重新选择。」，清空条件重置时间输入，空态在有筛选时提示未找到匹配；`task-types.test.ts` 新增查询串与时间转换/校验用例、`browser-e2e.mjs` 8.59d（未来开始时间空态、开始晚于结束提示、清空条件重置输入并恢复条目）。
- [x] 场景 5（关键词高亮）：列表标题与正文按已应用关键词大小写不敏感高亮为 `<mark class="inbox-highlight">`，特殊字符按字面匹配，无关键词不高亮，清空条件后取消高亮；`task-types.test.ts` 新增 `highlightKeyword` 用例、`browser-e2e.mjs` 8.59d（标题与正文各命中一处 `mark.inbox-highlight`，清空条件后高亮消失）。
- [x] 场景 6（兼容与回归）：既有收件箱搜索、游标分页、删除、批量删除、清空、任务筛选、导出与 `/inbox` 直达全部回归通过；既有 `inbox.integration.test.ts` 4 个用例未改动断言且通过，`e2e.mjs`、`browser-e2e.mjs` 全量通过。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| 本批范围 | 收件箱时间范围筛选（`from`/`to`）+ 关键词高亮 | 用户「除 P6 外完成剩余可推进项」，按建议推进收件箱域剩余缺口 | 按默认建议执行（2027-01-01「除 P6 外 完成剩余可推进项」） |
| 时间参数口径 | API 仅接受带时区的 ISO 8601 时间（前端 `datetime-local` 转 ISO），`createdAt` 含边界，`from <= to`，非法 400 | 避免服务端时区歧义；前端本地时间转 UTC 再筛选 | 按默认建议执行（2027-01-01「除 P6 外 完成剩余可推进项」） |
| 高亮范围 | 仅对已应用关键词高亮标题与正文，大小写不敏感、按字面匹配、使用 `<mark>` 与独立样式类 | 前端渲染不引入 HTML 注入；与既有搜索口径一致 | 按默认建议执行（2027-01-01「除 P6 外 完成剩余可推进项」） |

## 实现与测试位置

- 代码：
  - 后端：`apps/api/src/jobs/scheduled-tasks-input.ts`（`INBOX_TIME_PARAM_MAX`、`ISO_DATETIME` 与 `isValidIsoDateTime`、`parseInboxTimeParam`）、`apps/api/src/jobs/inbox.service.ts`（`InboxFilters.from/to`、`parseFilters` 时间解析与 `from > to` 校验、`buildWhere` 的 `createdAt` `gte`/`lte`）。
  - 前端：`apps/web/src/lib/task-types.ts`（`InboxQueryOptions.from/to`、`buildInboxQuery`、`localTimeToIso`、`validateInboxTimeRange`、`highlightKeyword`、`HighlightPart`）、`apps/web/src/app/inbox/InboxDrawer.tsx`（`fromInput/toInput/appliedFrom/appliedTo/formError` 状态、时间输入与校验提示、清空条件重置、列表/加载更多/导出附带 `from`/`to`、`renderHighlighted` 渲染 `<mark class="inbox-highlight">`）、`apps/web/src/app/globals.css`（`.inbox-highlight`）。
- 测试：
  - API 单元：`apps/api/test/unit/scheduled-tasks-input.test.ts`（12 用例，新增时间参数校验 1 用例）。
  - API 集成：`apps/api/test/integration/inbox.integration.test.ts`（5 用例，新增时间范围筛选与导出 1 用例）。
  - Web 单元：`apps/web/test/task-types.test.ts`（14 用例，新增查询串、时间转换/校验与关键词高亮 3 用例）。
  - 端到端：`apps/web/test/e2e.mjs` 5.1g（D-068 时间范围列表/导出、关键词组合、时区偏移、非法 400）。
  - 浏览器 E2E：`apps/web/test/browser-e2e.mjs` 8.59d（时间范围输入、顺序校验提示、空态、清空条件重置输入、标题与正文 `<mark>` 高亮与清空后取消）。
- 文档更新：技术现状 / 旅程地图（J-017） / 决策台账（D-068，更新 D-063、D-065、D-066 替代关系） / 术语表（站内收件箱、关键词高亮） / 设计文档（Agent平台设计、总体设计、AI交互模式、错误与降级矩阵、设计系统、界面用词表、隐私与信任设计） / 交付索引 / 工作日志

## 审查记录

- 需求审查：范围、口径与 3 项待确认问题均在批次骨架中按默认建议一次确认；不新增错误码、数据表、迁移、环境变量与第三方依赖；API 仅接受带时区 ISO 8601，避免服务端本地时区歧义；前端 `datetime-local` 经 `localTimeToIso` 转 UTC 后附带。
- 代码审查：自审通过；`parseInboxTimeParam` 用正则与逐段校验（月份天数含闰年、24:00、偏移 ≤ 14:00）避免 `Date.parse` 对 2 月 30 日与 24:00 的静默进位；`from > to` 在 `parseFilters` 统一 400，列表与导出共用同一校验与 `buildWhere`；`highlightKeyword` 按字面 `indexOf` 循环、不使用正则，React 渲染只输出文本节点与 `<mark>`，不注入 HTML；`localTimeToIso` 用本地时间构造 `Date` 并逐段校验，与 `datetime-local` 语义一致；既有查询串字段顺序保持不变（`from`/`to` 位于 `taskId` 与 `cursor` 之间），不破坏既有断言；无新增设计令牌。
- 未运行或跳过的检查及原因：无（全量门禁 11 阶段已运行）。

## 验证结果

- 证据等级（实测 / 文档核对 / 待核验）：`实测`（单元、集成、E2E、浏览器 E2E 与全量门禁本机实际运行通过；临时 PostgreSQL 16 测试库 `omnilife-test-pg` + 本机 Chrome）。
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：全量门禁 11 阶段 PASS `gate-20270101T130251325Z.json`（API 单元 292、Web 单元 44、集成 117、E2E、浏览器 E2E）；回填后快速门禁 `gate-20270101T130407214Z.json`。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：预登记 `5b69a93`（`scripts/markdown-policy.json`，已推 origin/main）、骨架 `e56e32a`、实现与文档 `cbf5299`、回填（本批）。
