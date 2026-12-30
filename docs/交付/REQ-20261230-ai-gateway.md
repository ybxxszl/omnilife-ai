# REQ-20261230-ai-gateway P2 第二批 AI 网关收口与主备模型回退

状态：done
类型：REQ
日期：2026-12-30
流程级别：A 级（新内部网关与模型配置扩展：主备模型环境变量、流式与非流式补全统一入口、对话链路改经网关）

## 背景与目标

- 要解决的问题：上游模型调用仍散落在 `chat/upstream.ts` 且仅支持流式对话，只有一套模型配置；`Agent平台设计.md` 与 D-048 要求 P2 前收口 AI 网关（流式对话、非流式补全、主备模型回退），因为记忆自动提炼与摘要会成为第二个模型消费方；当前主模型故障时只能等用户手动重试，没有备用模型回退。
- 目标结果：建立内部 `AiGateway`（不暴露给前端，不接受前端指定模型或上游地址）统一承担流式对话与非流式补全，支持可选备用模型环境变量配置并在主模型失败时回退；对话链路改经网关，既有流式语义与错误脱敏不变；为后续记忆自动提炼/摘要提供唯一模型入口。

## 范围

- 做：
  - 模型配置扩展：可选 `MODEL_FALLBACK_BASE_URL` / `MODEL_FALLBACK_API_KEY` / `MODEL_FALLBACK_NAME`（三项全空=无备用；任一非空须三项齐全合法，否则启动失败；配置备用时必须已配置主模型；校验规则与主模型一致，错误只提变量名不回显取值）。
  - 上游客户端：`upstream.ts` 新增非流式补全 `completeChatCompletion`（`POST {baseUrl}/chat/completions`，`stream:false`，解析 `choices[0].message.content`；总超时默认 30 秒；客户端中止抛 `ChatAbortedError`；错误脱敏）。
  - `AiGateway`：`streamChat`（主模型失败且尚未产出任何增量时回退备用模型，已产出增量后不回退）与 `complete`（主模型失败回退备用模型）；中止不触发回退；无模型配置抛 `MODEL_NOT_CONFIGURED`；两套都失败抛脱敏后的 `UpstreamError`。
  - 对话链路：`ChatService.streamReply` 改经 `AiGateway.streamChat`，不再直连上游客户端；错误码与 SSE 事件契约不变。
  - 文档与台账：技术现状、旅程地图、决策台账（D-053）、Agent平台设计/总体设计/AI交互模式/隐私与信任设计/错误与降级矩阵状态、交付索引与工作日志。
- 不做：
  - 不做记忆自动提炼、每日自动填充、标题/摘要生成等第二个模型消费方（P2 第三批，使用本批网关）。
  - 不做工具调用循环、多备用模型链、运行时热加载、Agent 级模型覆盖、前端模型配置界面（D-031 仍生效）。
  - 不做请求级重试/循环回退（最多回退一次）；不改 SSE 事件与错误码，不新增错误码。

## 口径与依据

- 业务规则：D-031（模型配置来自环境变量）、D-048（AI 网关收口与上下文预算提前）；本批落地记录 D-053（AI 网关收口与主备模型回退）。
- 设计依据：[Agent平台设计](../设计/Agent平台设计.md)「模型与 AI 网关」、[总体设计](../设计/总体设计.md)「横切机制」、[AI交互模式](../设计/AI交互模式.md)「通用约束」、[隐私与信任设计](../设计/隐私与信任设计.md)「数据去向」、[错误与降级矩阵](../设计/错误与降级矩阵.md)。
- 涉及术语：以[术语表](../台账/术语表.md)为准——AI 网关、模型服务、备用模型（回退）、上游错误。

## 验收场景

- [x] 场景 1（主备配置解析）：`MODEL_*` 全空为未配置（含配置了 `MODEL_FALLBACK_*` 时启动失败）；`MODEL_FALLBACK_*` 全空无备用；三项齐全返回规范化备用配置；备用三项部分缺失或格式非法启动失败且只提变量名不回显取值。（验证：单元 `model-settings.test.ts`（新增 2 个用例覆盖备用全空/齐全规范化/部分缺失/格式非法/单独配置/错误不回显）、`config.test.ts`；集成 `startup.integration.test.ts`（新增用例：备用单独配置、部分缺失、格式非法均非零退出且不回显））
- [x] 场景 2（网关流式与回退）：主模型成功时逐段产出且不调用备用模型；主模型在产出首段前失败（HTTP 5xx/连接失败/超时）时自动回退备用模型并产出；主模型已产出增量后失败不回退，按 `UpstreamError` 抛出；客户端中止抛 `ChatAbortedError` 且不回退；两套均失败抛脱敏后的 `UpstreamError`。（验证：单元 `gateway.test.ts`（成功不调备用、HTTP 500 回退、连接失败回退、首段后断流不回退、中止不回退、双失败脱敏、未配置 `MODEL_NOT_CONFIGURED`）；集成 `gateway.integration.test.ts`）
- [x] 场景 3（网关非流式补全）：`complete` 请求形状正确（`stream:false`、可选 `max_tokens`/`temperature` 仅在传入时携带）并返回 `choices[0].message.content`；主模型失败回退备用模型；中止不回退；非 2xx/非法 JSON/空内容/超时均映射为脱敏 `UpstreamError`。（验证：单元 `upstream.test.ts`（新增 5 个 `completeChatCompletion` 用例）、`gateway.test.ts`（`complete` 成功/回退/中止/双失败/超时）、`gateway.integration.test.ts`（非流式补全主备回退））
- [x] 场景 4（对话链路收口）：发送消息经网关流式生成，主模型正常时行为与既有 SSE 契约一致；主模型返回 500 且配置备用模型时，回复来自备用模型并落库；未配置备用模型时仍返回 `UPSTREAM_ERROR`。（验证：集成 `gateway.integration.test.ts`（主模型 500 → 备用回复落库、主备各一次请求且 Key/模型对应；无备用 → 仅 `error UPSTREAM_ERROR` 且无 assistant 消息）；既有 `chat.integration.test.ts` 11 个用例全部通过）
- [x] 反向 / 边界：未配置模型时网关抛 `MODEL_NOT_CONFIGURED`（发消息仍 400）；备用模型配置不完整启动失败；超时/中止/空内容/连接失败各有错误映射；错误信息不含 API Key、上游地址与上游响应体。（验证：单元 `gateway.test.ts`、`upstream.test.ts`、`model-settings.test.ts`；集成 `chat.integration.test.ts` 场景 1、`gateway.integration.test.ts`）
- [x] 越权 / 隔离：网关为内部服务，不新增任何 HTTP 路由；前端无法指定模型或上游地址；未登录访问既有接口行为不变。（验证：集成 `gateway.integration.test.ts`（`POST /gateway`、`/gateway/complete`、`/gateway/stream` 均 404）；既有 `chat.integration.test.ts` 未登录/跨站断言通过）

## 设计增量

- 新增实体：无（不新增表与迁移）；模型配置新增可选备用模型环境变量三项。
- AI 网关复用：本批建立内部 `AiGateway`（`src/gateway/ai-gateway.ts`）作为唯一模型调用入口，对话链路改经 `streamChat`；非流式 `complete` 预留给记忆自动提炼/摘要等后续批次，本批无业务调用方。
- 错误码：无新增；未配置模型沿用 `MODEL_NOT_CONFIGURED`（400），上游失败沿用 `UPSTREAM_ERROR`，中止沿用 `ChatAbortedError`（不写 error 事件）。
- 复用的界面与交互模式：本批无界面变更；主备回退对用户无感，不新增 SSE 事件、不暴露当前使用主模型还是备用模型（AI交互模式「失败保留与重试」与通用约束已同步）。
- 设计文档同步：Agent平台设计（网关收口状态与 P2 进度）、总体设计（模型服务配置行、横切机制「模型调用」、演进路线）、AI交互模式（失败保留与重试、通用约束）、隐私与信任设计（数据去向含备用模型、设计红线）、错误与降级矩阵（上游失败/超时触发与现状）、记忆系统设计（实现状态与决策）、决策台账（D-053）、技术现状（新增域五）、旅程地图（J-002/J-003/J-006 更新、新增 J-007）、交付索引。

## 实现与测试位置

- 代码：
  - API：`apps/api/src/chat/model-settings.ts`（`ModelEndpoint`、`ModelSettings.fallback`、`MODEL_FALLBACK_*` 解析与「备用不能单独配置」校验）、`apps/api/src/chat/upstream.ts`（新增 `DEFAULT_COMPLETE_TIMEOUT_MS` 与 `completeChatCompletion` 非流式补全，错误脱敏）、`apps/api/src/gateway/ai-gateway.ts`（新建 `AiGateway`：`isConfigured`、`streamChat`、`complete` 主备回退一次）、`apps/api/src/chat/chat.service.ts`（注入 `AiGateway`，`streamReply` 改经 `gateway.streamChat`）、`apps/api/src/app.module.ts`（注册 `AiGateway` provider）。
  - 配置模板：`apps/api/.env.example`、`.env.example`、`docker-compose.yml`（`MODEL_FALLBACK_*` 注释与透传）。
- 测试：
  - 单元：`apps/api/test/unit/gateway.test.ts`（新建 11 个用例：本地替身上游 + 主备路由；流式成功不调备用、HTTP 500 回退、连接失败回退、首段后不回退、中止不回退、双失败脱敏、未配置 `MODEL_NOT_CONFIGURED`；补全成功不调备用、失败回退、中止不回退、双失败与超时）；`upstream.test.ts`（新增 5 个非流式补全用例：请求形状与可选参数、非 2xx 脱敏、非法 JSON/error/空内容、总超时、中止与连接失败）；`model-settings.test.ts`（新增 2 个备用模型用例并更新 `fallback: null` 断言）；`config.test.ts`（更新 `fallback: null` 断言）。
  - 集成：`apps/api/test/integration/gateway.integration.test.ts`（新建 3 个用例：主模型 500 且配置备用 → 回复来自备用并落库、无备用 → `UPSTREAM_ERROR`、非流式补全回退与网关无 HTTP 路由）；`startup.integration.test.ts`（新增 1 个用例：备用单独配置/部分缺失/格式非法启动失败且不回显）；`chat.integration.test.ts`、`agent.integration.test.ts`、`memory.integration.test.ts` 的 `MODEL_*` 环境覆盖显式补空 `MODEL_FALLBACK_*`（避免本机 `.env` 干扰，沿用踩坑 #7 做法）。
  - 端到端：既有 E2E 与浏览器 E2E 全部通过，无新增前端用例。
- 文档更新：技术现状（总览目录/模型配置/运行记录/已知缺口、域二/域三/域四更新、新增域五、域五缺口）、旅程地图（J-002/J-003/J-006 更新、新增 J-007）、决策台账（D-053）、设计文档状态（Agent平台设计、总体设计、AI交互模式、隐私与信任设计、错误与降级矩阵、记忆系统设计）、交付索引与工作日志。
- 检查策略评估：本批未新增 Markdown 路径（REQ 已预登记）；`docs/设计`、`docs/现状`、`docs/台账`、`docs/交付` 已在 `doc-policy.json` 扫描范围，无需新增扫描规则（`实测`：`check-doc-policy.mjs` 通过）。

## 审查记录

- 需求审查（自检，2026-12-30）：按[审查清单](../规则/审查清单.md)逐项核对——口径对齐 D-031/D-048 与本批 D-053；主备配置规则（全空无备用、任一非空须齐全合法、备用不能单独配置、错误不回显取值）、回退边界（仅首段增量前回退一次、首段后不回退、中止不回退、最多一个备用）、非流式补全（`stream:false`、可选参数、30 秒总超时、错误脱敏）、网关内部性（无 HTTP 路由、不接受前端指定模型）均有验收与用例；影响面（`ChatService` 改经网关、既有 chat/agent/memory/startup 测试环境覆盖、环境模板与 compose、文档状态）已逐项更新；设计增量已填写；文档同批更新。结论：通过。
- 代码审查（自检，2026-12-30）：核对 `AiGateway` 不持有任何请求级可变状态，主备端点仅在构造后读取 `config.modelSettings`；`streamChat` 用 `yielded` 标记保证首段后失败不切换备用、`ChatAbortedError` 原样抛出；`complete` 对 `UpstreamError` 才回退一次，其他异常直接抛出；`parseModelSettings` 先解析主模型再校验备用，错误信息只含变量名不含取值；`completeChatCompletion` 请求体不含多余字段、响应非 2xx 先取消响应体再抛错、超时与中止区分、JSON 解析与 choices/content 校验均映射为脱敏 `UpstreamError`；`ChatService` 仅替换调用入口，预检、落库、锁与 SSE 契约未变；环境模板与 compose 已透传三项备用变量。结论：通过（P0/P1 为 0）。
- 未运行或跳过的检查及原因：无（快速门禁 8 阶段与全量门禁 11 阶段均已运行，见下）。

## 验证结果

- 证据等级：`实测`（2026-12-30 本机 Node 22 / pnpm 10 / PostgreSQL 16 临时容器 + 本机 Chrome；`TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test`）。
- 验收对照：见上方验收场景逐条标注的实现与测试位置。
- 门禁运行记录：
  - 实现后快速门禁 8 阶段全 PASS（`gate-20261230T074449884Z.json`：文档口径与时效、Markdown 新增审批、REQ 追溯、文档引用、踩坑台账、静态检查、类型检查、单元测试）。
  - 文档更新后全量门禁 11 阶段全 PASS（`gate-20261230T075114810Z.json`：API 单元 140、Web 单元 14、集成 42、E2E、浏览器 E2E；临时 PostgreSQL 16 容器提供测试库，结束后已删除；`实测`）。
  - 回填提交哈希后复跑快速门禁 8 阶段全 PASS（`gate-20261230T075320147Z.json`）；全量门禁未复跑（本批收尾仅改文档，推送后由 CI 执行）。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：预登记 `c44226d`、骨架 `9dfc542`、实现与文档 `9b419fc`。
