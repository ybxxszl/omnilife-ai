# REQ-20270101-observability 可观测性：请求 ID、结构化错误日志与深度健康检查

状态：done
类型：REQ
日期：2027-01-01
流程级别：B 级（新增可观测性能力：请求 ID、结构化日志与健康检查，不改业务数据模型与前端界面）

## 背景与目标

- 要解决的问题：[总体设计](../设计/总体设计.md)将「请求 ID + 结构化错误日志 + 深度健康检查」列为待实现；当前 API 仅以 `console.error('[api] …')` 输出少量文本日志，排障时无法把一次请求的响应与日志关联，也没有可探测数据库可用性的深度健康检查（`GET /api/health` 恒返回 `{status:'ok'}`）。
- 目标结果：为每个 HTTP 请求分配或沿用请求 ID 并回写响应头 `X-Request-Id`；错误日志改为单行 JSON（时间、级别、事件、请求 ID、方法、路径、状态、错误码、错误类型，不含请求体/Cookie/密钥/消息正文），覆盖 HTTP 5xx 与既有后台/对话错误日志；新增公开的深度健康检查 `GET /api/health/deep`（数据库 `SELECT 1` 探测，2 秒超时，失败返回 503），`/api/health` 保持轻量存活检查不变；Docker Compose API 容器健康检查改用深度接口。

## 范围

- 做：
  - 请求上下文与请求 ID：`apps/api/src/observability/request-context.ts`（`REQUEST_ID_HEADER`、`isValidRequestId`、`resolveRequestId`、`runWithRequestId`、`currentRequestId`）、`apps/api/src/bootstrap.ts`（入口中间件）、`apps/api/src/types.ts`（`AppRequest.requestId`）。
  - 结构化日志：`apps/api/src/observability/logger.ts`（`buildLogRecord`、`logInfo`/`logWarn`/`logError`）；`apps/api/src/http-exception.filter.ts` 对 HTTP 5xx 记 `http.error`；`apps/api/src/main.ts` 与 `chat/*`、`jobs/*`、`mcp/*`、`tools/*` 既有错误/启动日志改为同一格式（保持原有脱敏信息）。
  - 深度健康检查：`apps/api/src/health.controller.ts`（`checkDeepHealth`、`HEALTH_DEEP_TIMEOUT_MS`、`GET /api/health/deep`）；`docker-compose.yml` API 服务健康检查改用 `/api/health/deep`。
  - 测试：API 单元 `observability.test.ts`（新增 6 用例）、`http-exception.filter.test.ts`（更新并新增 1 用例）；集成 `observability.integration.test.ts`（新增 2 用例）；端到端 `apps/web/test/e2e.mjs` 5.0a。
  - 文档与台账：HELP.md / HELP.en.md（§5 接口与请求 ID 约定、§6.1 容器健康检查、§6.3 恢复后核对、§8 排障 2 行）、总体设计、隐私与信任设计、错误与降级矩阵、技术现状（运行与部署、域十二、已知缺口、运行记录、证据等级）、决策台账 D-072、术语表（请求 ID、结构化日志、深度健康检查）、旅程地图 J-019 与门禁计数、交付索引与工作日志。
- 不做：不新增错误码、数据表、迁移、环境变量与第三方依赖；不改错误响应体 `{code,message}` 与前端界面；不引入 OpenTelemetry/Prometheus/外部日志服务；不做访问日志与请求耗时指标；不改历史批次记录正文。

## 口径与依据

- 业务规则：D-016（公开白名单仅登录、登出、健康检查，深度健康检查同属公开探测）、D-017（日志与错误体不泄露消息正文、Cookie、密钥）、D-039（多实例共享数据库）、D-054 / D-063（后台任务日志只记脱敏错误类型）、D-071（备份恢复指南）；本批新增 D-072（可观测性口径）。
- 设计依据：[隐私与信任设计](../设计/隐私与信任设计.md)（不引入第三方遥测、日志脱敏）、[错误与降级矩阵](../设计/错误与降级矩阵.md)、[总体设计](../设计/总体设计.md)。
- 涉及术语：以[术语表](../台账/术语表.md)为准——请求 ID、结构化日志、深度健康检查（本批新增）。

## 验收场景

- [x] 场景 1（请求 ID）：每个 HTTP 响应带 `X-Request-Id`；入站合法值（8–64 位字母数字与 `._-`，去首尾空白）沿用，缺失或非法生成 UUID；错误响应（401/404/5xx）、SSE 响应与经 Web rewrite 的响应同样带该头；日志中的 `requestId` 与响应头一致。单元 `observability.test.ts`、集成 `observability.integration.test.ts` 场景 1、E2E 5.0a 覆盖。
- [x] 场景 2（结构化错误日志）：错误日志为单行 JSON（`time`/`level`/`event`/`requestId`/`message` 与标量字段）；HTTP 5xx（未预期异常与带 code 的 5xx）记 `http.error`，字段含 `method`、`path`（不含查询串）、`status`、`code`、`errorName`、`requestId`；4xx 不记错误日志；日志不含请求体、查询串、Cookie、密钥与消息正文；后台任务与对话、MCP、工具、生成锁、启动日志同步改为结构化输出且保持原有脱敏信息。单元 `http-exception.filter.test.ts`、集成 `observability.integration.test.ts` 场景 2 覆盖。
- [x] 场景 3（深度健康检查）：`GET /api/health` 保持 `{status:'ok'}`；`GET /api/health/deep` 公开，数据库可用时 200 返回 `{status:'ok', checks:{database:{status:'ok', latencyMs}}, time}`，数据库不可用或 2 秒超时时 503 返回 `{status:'error', checks:{database:{status:'error', latencyMs}}, time}` 且不泄露错误详情；单元 `observability.test.ts`（成功/失败/超时/控制器 503）、集成 `observability.integration.test.ts` 场景 2、E2E 5.0a 覆盖。
- [x] 场景 4（测试与回归）：新增单元 7 个用例与集成 2 个用例、E2E 5.0a；全量门禁 11 阶段 PASS（`gate-20270101T152538126Z.json`：API 单元 302、Web 单元 44、集成 120、E2E、浏览器 E2E）。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| 请求 ID 传递方式 | 沿用合法的入站 `X-Request-Id`（8–64 位 `[A-Za-z0-9._-]`），否则生成 UUID；回写响应头；错误体保持 `{code,message}` 不变，经响应头与日志关联 | 不改既有错误契约与前端映射；反代/网关可透传同一 ID | 按默认建议执行（2027-01-01「除 P6 外 完成剩余可推进项」后「继续」） |
| 结构化日志范围 | 单行 JSON 输出到 stdout/stderr，不引入依赖与外部日志服务；记录 HTTP 5xx 与既有对话/后台/MCP/工具/启动错误事件；不记录 4xx 与访问日志；字段只含方法、路径、状态、错误码、错误类型与请求 ID | 隐私与信任设计「不引入第三方统计/遥测」「日志脱敏」；单机自托管无需访问日志 | 按默认建议执行（2027-01-01「除 P6 外 完成剩余可推进项」后「继续」） |
| 深度健康检查形态 | 新增公开 `GET /api/health/deep`（数据库 `SELECT 1`，2 秒超时），保持 `/api/health` 轻量不变；Docker Compose API 服务健康检查改用 `/api/health/deep` | 区分存活与就绪；不破坏既有探活与测试 | 按默认建议执行（2027-01-01「除 P6 外 完成剩余可推进项」后「继续」） |

## 实现与测试位置

- 代码：
  - 可观测性基础：`apps/api/src/observability/request-context.ts`、`apps/api/src/observability/logger.ts`。
  - 请求 ID 与错误日志：`apps/api/src/bootstrap.ts`（入口中间件）、`apps/api/src/http-exception.filter.ts`（5xx `http.error`）、`apps/api/src/types.ts`。
  - 深度健康检查：`apps/api/src/health.controller.ts`（`checkDeepHealth`、`HEALTH_DEEP_TIMEOUT_MS`、`/api/health/deep`）。
  - 既有日志结构化：`apps/api/src/main.ts`、`apps/api/src/chat/chat.service.ts`、`apps/api/src/chat/generation-lock.ts`、`apps/api/src/jobs/jobs.service.ts`、`apps/api/src/jobs/jobs-scheduler.service.ts`、`apps/api/src/jobs/scheduled-tasks.service.ts`、`apps/api/src/mcp/mcp.service.ts`、`apps/api/src/tools/tools.service.ts`、`apps/api/src/tools/tool-confirmations.service.ts`。
  - 部署：`docker-compose.yml`（api 服务健康检查改用 `/api/health/deep`）。
- 测试：
  - API 单元：`apps/api/test/unit/observability.test.ts`（6 个用例：请求 ID 解析、请求上下文、结构化日志、深度健康检查成功/失败/超时、控制器 503）、`apps/api/test/unit/http-exception.filter.test.ts`（更新未预期异常结构化日志用例并新增 5xx 结构化日志与 4xx 不记日志用例）。
  - API 集成：`apps/api/test/integration/observability.integration.test.ts`（2 个用例：请求 ID 沿用/生成与成功/401/404 响应头；深度健康检查公开可用，5xx 与 MCP 发现失败日志为结构化 JSON、共用同一 `requestId` 且不含令牌与内部地址）。
  - 端到端：`apps/web/test/e2e.mjs` 5.0a（经 Web rewrite 透传 `X-Request-Id`、`/api/health/deep` 返回 ok 与数据库耗时）。
  - 浏览器 E2E：无界面改动，既有 `browser-e2e.mjs` 全量回归。
- 文档更新：HELP.md / HELP.en.md、总体设计、隐私与信任设计、错误与降级矩阵、技术现状、决策台账（D-072）、术语表、旅程地图（J-019 与门禁计数）、交付索引、工作日志。

## 审查记录

- 需求审查：范围、口径与 3 项待确认问题均在批次骨架中按默认建议一次确认；不新增错误码、数据表、迁移、环境变量与第三方依赖；错误响应体与前端界面不变；日志字段只允许标量且不包含请求体、查询串、Cookie、密钥、消息正文与上游响应；深度健康检查只返回状态与耗时。
- 代码审查：自审通过；`resolveRequestId` 仅沿用符合 `^[A-Za-z0-9._-]{8,64}$` 的入站值，避免把任意内容写进响应头与日志；`AsyncLocalStorage` 上下文使请求内服务层日志自动带 `requestId`，后台任务无上下文时省略；异常过滤器对 5xx（含带 code 的 5xx）统一记 `http.error`，4xx 不记，路径去掉查询串；既有日志替换保持原有脱敏字段（错误类型、服务名、工具名），不新增敏感字段；`checkDeepHealth` 超时定时器在 `finally` 清理、错误被吞掉只返回状态与耗时，控制器在失败时设 503；`/api/health` 契约不变。
- 未运行或跳过的检查及原因：无（全量门禁 11 阶段已运行）。

## 验证结果

- 证据等级（实测 / 文档核对 / 待核验）：`实测`（单元、集成、E2E 与全量门禁本机实际运行通过；临时 PostgreSQL 16 测试库 `omnilife-test-pg` + 本机 Chrome）。
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：全量门禁 11 阶段 PASS `gate-20270101T152538126Z.json`（API 单元 302、Web 单元 44、集成 120、E2E、浏览器 E2E）；回填后快速门禁 `gate-20270101T152640523Z.json`。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：预登记 `7376978`（`scripts/markdown-policy.json`，已推 origin/main）、骨架 `3c95b85`、实现与文档 `3a1fd2b`、回填（本批）。
