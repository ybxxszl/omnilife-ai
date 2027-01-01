# REQ-20270101-inbox-enhance P5 第二批：站内收件箱增强（关键词搜索、游标分页、删除与 /inbox 直达路由）

状态：done
类型：REQ
日期：2027-01-01
流程级别：A 完整（含 API 与输入校验、前端收件箱抽屉与直达页面、单元/集成/E2E/浏览器 E2E 与文档同步）

## 背景与目标

- 要解决的问题：P5 第一批已落地站内收件箱（`InboxItem`、列表/未读数/标为已读/全部已读 API 与收件箱抽屉），但收件箱只能查看最近 50 条、不能按关键词检索、不能删除已读或过时条目，也没有 `/inbox` 直达路由（与 `/chat`、`/memory`、`/manage` 不一致）。
- 目标结果：`GET /api/inbox` 支持关键词搜索（`q`，标题或内容、大小写不敏感）与游标分页（`cursor`、`limit`，返回 `nextCursor`）；新增 `DELETE /api/inbox/:id`（按空间隔离、204、不存在 404）；收件箱抽屉新增搜索表单、清空条件、加载更多与删除确认，空态区分「收件箱是空的」与「没有找到匹配的收件箱内容」；新增 `/inbox` 直达页面（未登录跳登录、自动展开收件箱抽屉、关闭回首页并归还焦点）；补单元、集成、E2E 与浏览器 E2E 测试；同步设计、现状、台账与交付文档。

## 范围

- 做：
  - API：`GET /api/inbox` 新增 `q`（去首尾空白后 1–100 字符、无控制字符、空白视为未提供）与 `cursor`（上一页最后一条 id，非空且 ≤ 100 字符、无控制字符、须属于当前空间）参数；排序保持 `createdAt desc, id desc`；返回 `{ items, unreadCount, nextCursor }`（`nextCursor` 无更多时为 `null`，`unreadCount` 仍为当前空间未读总数）；新增 `DELETE /api/inbox/:id`（204，不存在或他空间 404，非法 Origin 403）。
  - 输入校验：`scheduled-tasks-input.ts` 新增 `parseInboxQueryParam`、`parseInboxCursorParam`，非法值统一 400 `VALIDATION_ERROR`；不新增错误码。
  - 前端：`task-types.ts` 新增 `INBOX_PAGE_SIZE`、`buildInboxQuery`、`describeInboxEmpty`；`InboxDrawer.tsx` 新增搜索表单（关键词、搜索、清空条件）、加载更多、每条「删除」（浏览器原生 `confirm`）、删除/搜索空态与提示文案；`HomeView.tsx` 支持 `initialInboxOpen` 并在 `/inbox` 路径下关闭回首页；新增 `apps/web/src/app/inbox/page.tsx` 直达页面；`globals.css` 新增收件箱工具条与操作区样式。
  - 测试：API 单元（`scheduled-tasks-input.test.ts` 新增搜索/游标校验用例）、集成（新增 `inbox.integration.test.ts` 搜索/分页/删除/隔离，更新既有空列表断言）、Web 单元（`task-types.test.ts` 新增查询串与空态文案用例）、端到端 `e2e.mjs`（5.1g 扩展搜索/分页/删除）、浏览器 E2E `browser-e2e.mjs`（8.59 扩展 `/inbox` 直达、搜索、清空与删除）。
  - 文档与台账：技术现状、旅程地图（更新 J-017/J-015）、决策台账 D-065、术语表（更新站内收件箱）、Agent平台设计、总体设计、AI交互模式、错误与降级矩阵、隐私与信任设计、设计系统、界面用词表、交付索引与工作日志。
- 不做：
  - 不做收件箱全文高亮、按任务/时间范围筛选、批量删除、清空收件箱与导出；不做服务端定时清理/保留期；不做独立收件箱页面（`/inbox` 仅直达并展开同一抽屉）；不做未读筛选界面（API 既有 `unread` 保留）；不做收件箱条目编辑与重新投递；不新增数据表、迁移、环境变量或错误码。

## 口径与依据

- 业务规则：D-063（定时任务与站内收件箱）、D-043（隐私与信任承诺）；本批落地记录 D-065。
- 设计依据：[Agent平台设计](../设计/Agent平台设计.md)、[AI交互模式](../设计/AI交互模式.md)、[总体设计](../设计/总体设计.md)、[错误与降级矩阵](../设计/错误与降级矩阵.md)、[隐私与信任设计](../设计/隐私与信任设计.md)、[设计系统](../设计/设计系统.md)、[界面用词表](../设计/界面用词表.md)。
- 涉及术语：以[术语表](../台账/术语表.md)为准——站内收件箱（本批更新定义）。

## 验收场景

- [x] 场景 1（关键词搜索）：`GET /api/inbox?q=…` 对 `title` 或 `content` 做大小写不敏感子串匹配，去首尾空白后 1–100 字符、空白视为未提供；`inbox.integration.test.ts` 用例 1（`q=weekly` 命中 Weekly Report、`q=简报` 命中 4 条、`q=%20%20` 视为未提供）、`scheduled-tasks-input.test.ts` 关键词校验用例、`e2e.mjs` 5.1g `?q=早安` 命中 2 条且 `?q=不存在的关键词` 0 条。
- [x] 场景 2（游标分页）：`limit` 1–100 默认 20，排序 `createdAt desc, id desc`，每页取 `limit + 1` 判定更多，响应 `{ items, unreadCount, nextCursor }`（无更多 `nextCursor: null`，`unreadCount` 仍为当前空间未读总数）；`inbox.integration.test.ts` 用例 1（5 条数据 `limit=2` 三页 E/D、C/B、A，末页 `nextCursor: null`；`q=简报&unread=true&limit=2` 命中 D/B、下一页 A）、`e2e.mjs` 5.1g `limit=1` 两页与 `nextCursor` 断言、`scheduled-tasks.integration.test.ts` 空列表 `nextCursor: null`。
- [x] 场景 3（删除与隔离）：`DELETE /api/inbox/:id` 硬删除，204 空响应，不存在或他空间 404 `NOT_FOUND`，非法 Origin 403；`inbox.integration.test.ts` 用例 2、`e2e.mjs` 5.1g 删除旧条目（非法 Origin 403 → 204 → 再次 404 → 列表剩 1 条）、`browser-e2e.mjs` 8.59b 抽屉删除确认与「已删除。」提示。
- [x] 场景 4（输入校验与兼容）：`q` 超长/含控制字符/重复参数、`cursor` 不存在/空串/含控制字符、`limit` 0/101/非数字、`unread=yes` 均 400 `VALIDATION_ERROR`；`inbox.integration.test.ts` 用例 1 非法参数列表、`scheduled-tasks-input.test.ts` 两个新校验用例、`e2e.mjs` 5.1g `?q=` 101 字符与 `?cursor=not-exist` 均 400；既有 `limit`/`unread` 与标为已读/全部已读接口保持兼容。
- [x] 场景 5（前端查询串与空态文案）：`buildInboxQuery` 默认 `limit=20`、`q` 去空白非空时附带、`cursor` 非空时附带；`describeInboxEmpty` 有关键词返回「没有找到匹配的收件箱内容。/ 换个关键词试试，或者清空条件查看全部。」，否则「收件箱是空的。/ 在平台管理的「定时任务」里把投递方式选成「投递到收件箱」，执行结果就会出现在这里。」；`task-types.test.ts` 两个新用例（7 用例）。
- [x] 场景 6（收件箱抽屉搜索、加载更多与删除）：`InboxDrawer.tsx` 工具条搜索表单（关键词输入、搜索、清空条件）、每条「标为已读」「删除」（原生 `confirm` 确认）、`nextCursor` 时显示「加载更多」并追加去重、删除后未读数同步并提示「已删除。」、空态区分两套文案；`browser-e2e.mjs` 8.59b 搜索不存在关键词 → 空态与 0 条 → 清空条件恢复 → 删除 → 空态。
- [x] 场景 7（`/inbox` 直达与焦点归还）：`apps/web/src/app/inbox/page.tsx` 未登录跳 `/login?redirect=%2Finbox`、后端不可用展示降级页，正常时自动展开收件箱抽屉；`HomeView.tsx` 支持 `initialInboxOpen`，`/inbox` 关闭抽屉时 `history.replaceState` 回 `/` 并归还焦点；`browser-e2e.mjs` 8.59b 断言 `/inbox` 直达、关闭后路径为 `/` 且焦点回到 `.inbox-trigger`。
- [x] 场景 8（反向 / 边界）：空关键词/空白关键词视为未提供、空结果 `nextCursor: null`、`nextCursor` 为空时前端不显示「加载更多」、`limit=1` 逐条翻页、删除末条且为 `nextCursor` 时回第一页（`reloadKey`）、`q` 去首尾空白后长度边界 1 与 100 校验；`inbox.integration.test.ts`、`scheduled-tasks-input.test.ts`、`task-types.test.ts`。
- [x] 场景 9（越权 / 隔离与隐私）：所有查询与删除均带 `workspaceId` 过滤，他空间条目不可见、其 id 作游标 400、作删除 404；写接口经全局 Origin 守卫（非法 403）；删除为硬删除且仅影响当前空间；`inbox.integration.test.ts` 用例 1/2、`e2e.mjs` 5.1g 非法 Origin 403 断言。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| 本批范围 | 站内收件箱增强：关键词搜索 + 游标分页 + 删除 + `/inbox` 直达 | 上一批次收尾后用户「继续」，按建议推进剩余规划项 | 按默认建议执行（2027-01-01「继续」） |
| 搜索语义 | `q` 对标题或内容做大小写不敏感子串匹配，去首尾空白后 1–100 字符，空白视为未提供 | 与记忆条目关键词筛选一致；不引入全文索引与分词 | 按默认建议执行（2027-01-01「继续」） |
| 分页方式 | 游标分页（`cursor` 为上一页最后一条 id，`limit` 1–100 默认 20），响应新增 `nextCursor` | 避免新增总数查询与偏移漂移；保留既有 `limit`/`unread` 兼容 | 按默认建议执行（2027-01-01「继续」） |
| 删除与直达口径 | `DELETE /api/inbox/:id` 硬删除（204、不存在或他空间 404、前端原生 `confirm`）；`/inbox` 只自动展开收件箱抽屉，不做独立页面 | 与记忆条目/任务删除一致；沿用 `/chat`、`/memory`、`/manage` 直达模式 | 按默认建议执行（2027-01-01「继续」） |

## 实现与测试位置

- 代码：
  - 后端：`apps/api/src/jobs/scheduled-tasks-input.ts`（`INBOX_QUERY_MAX`、`INBOX_CURSOR_MAX`、`parseInboxQueryParam`、`parseInboxCursorParam`）、`apps/api/src/jobs/inbox.service.ts`（`list` 搜索/游标分页/`nextCursor`/未读总数，`remove` 硬删除）、`apps/api/src/jobs/inbox.controller.ts`（`DELETE /api/inbox/:id` 204）。
  - 前端：`apps/web/src/lib/task-types.ts`（`INBOX_PAGE_SIZE`、`InboxQueryOptions`、`buildInboxQuery`、`describeInboxEmpty`）、`apps/web/src/app/inbox/InboxDrawer.tsx`（搜索表单、清空条件、加载更多、删除确认与两套空态）、`apps/web/src/app/inbox/page.tsx`（`/inbox` 直达）、`apps/web/src/app/HomeView.tsx`（`initialInboxOpen`、`/inbox` 路径回写与关闭回首页）、`apps/web/src/app/globals.css`（`.inbox-toolbar-actions`、`.inbox-item-actions`、`.inbox-more`）。
- 测试：
  - API 单元：`apps/api/test/unit/scheduled-tasks-input.test.ts`（7 用例，新增搜索关键词与游标校验 2 用例）。
  - API 集成：`apps/api/test/integration/inbox.integration.test.ts`（新增 2 用例：搜索/游标分页/非法参数/空间隔离；删除/404/越权隔离）、`scheduled-tasks.integration.test.ts`（空列表断言同步为 `nextCursor: null`）。
  - Web 单元：`apps/web/test/task-types.test.ts`（7 用例，新增查询串与空态文案 2 用例）。
  - 端到端：`apps/web/test/e2e.mjs` 5.1g（搜索、分页、删除与非法参数）。
  - 浏览器 E2E：`apps/web/test/browser-e2e.mjs` 8.59b（`/inbox` 直达、搜索、清空、删除确认与焦点归还）。
- 文档更新：技术现状 / 旅程地图 / 决策台账（D-065） / 术语表 / 设计文档（Agent平台设计、总体设计、AI交互模式、错误与降级矩阵、隐私与信任设计、设计系统、界面用词表） / 交付索引 / 工作日志

## 审查记录

- 需求审查：范围、口径与 4 项待确认问题均在批次骨架中按默认建议一次确认；无新增数据表、迁移、环境变量或错误码。
- 代码审查：自审通过；输入校验复用既有 `VALIDATION_ERROR` 与 `notFound()` 约定，查询与删除全部带 `workspaceId` 过滤，前端请求参数统一经 `buildInboxQuery` 生成，空态文案集中在 `describeInboxEmpty`。
- 未运行或跳过的检查及原因：无（全量门禁 11 阶段已运行）；文档同步脚本曾因界面用词表「平台管理」行原文与预期不符中断，核对实际表格 5 列结构后补齐「定时任务产物收件区」行与「收件箱直达」行，并同步 `browser-e2e.mjs` 通过文案。

## 验证结果

- 证据等级（实测 / 文档核对 / 待核验）：`实测`（单元、集成、E2E、浏览器 E2E 与全量门禁本机实际运行通过；临时 PostgreSQL 16 测试库 `omnilife-test-pg` + 本机 Chrome）。
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：全量门禁 11 阶段 PASS `gate-20270101T113345528Z.json`（API 单元 287、Web 单元 37、集成 108、E2E、浏览器 E2E）；回填后快速门禁 `gate-20270101T113503075Z.json`。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：预登记 `2ba5971`（`scripts/markdown-policy.json`，已推 origin/main）、骨架 `1c6c407`、实现与文档 `0c12a78`、回填（本批）。
