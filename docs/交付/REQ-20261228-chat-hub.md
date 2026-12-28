# REQ-20261228-chat-hub 第一阶段域二「AI 对话中心」

状态：in-dev
类型：REQ
日期：2026-12-28
流程级别：A 级完整版（新模块、新业务规则、改数据模型：域二表结构、模型 Key 加密、流式接口、对话界面）

## 背景与目标

- 要解决的问题：域一「账号与个人空间」已完成（REQ-20261227-account-workspace），域二「AI 对话中心」（D-004）尚未立项；用户登录后无法配置模型服务，也没有任何对话能力。
- 目标结果：登录用户可以在个人空间内配置一个 OpenAI 兼容模型服务（Base URL / API Key / 模型名，D-005），创建会话并在会话中收发消息，获得流式 AI 回复，历史会话与消息持久化且可查看、重命名、删除；全部数据归属当前个人空间，未登录不可访问。

## 范围

- 做：
  - 模型配置：单个个人空间维护一份模型配置（Base URL、API Key、模型名），支持保存/覆盖/删除、接口只回显掩码；提供显式「测试连接」。
  - API Key 加密存储：AES-256-GCM 加密后入库，主密钥来自新增环境变量 `MODEL_KEY_ENCRYPTION_KEY`；明文不落库、不回显、不写日志（方案见待确认问题 #3）。
  - 会话与消息：会话创建、列表、详情（含消息）、重命名、删除；消息随流式回复生成并持久化（数据模型见「数据模型约定」）。
  - 流式回复：经 SSE（`text/event-stream`）逐段返回 assistant 文本；上游走 OpenAI 兼容 `POST {baseUrl}/chat/completions`（`stream: true`，Bearer API Key）。
  - 前端：新增对话中心页面（会话列表 + 消息区 + 输入框 + 停止生成）与模型配置页面，首页加入口；沿用现有「08 夜读」视觉体系与无障碍语义。
  - 数据归属：域二所有表含必填 `workspaceId` 外键指向 `Workspace.id` 并建索引（D-017）；接口按当前登录身份的 `workspaceId` 过滤与校验，非本空间资源按不存在处理（404）。
  - 文档与台账：更新技术现状（域二、总览、已知缺口）、旅程地图（J-002/J-003/J-004）、决策台账（新增 D-022 起）、README 中英与 HELP 中英相关章节、`.env.example` 模板说明。
- 不做：
  - 不做知识库/检索增强、多模态、Agent 工具调用、图像生成（D-004）。
  - 不做公开注册、多用户/多租户、RBAC。
  - 不做多份模型配置并存与切换（多服务商切换留待后续批次，见待确认问题 #1）。
  - 不做用户自定义系统提示词、消息编辑/重新生成、消息删除、会话分享/导出、token 计费统计。
  - 不做上下文自动截断/摘要（历史超限由上游报错并按错误事件返回，见待确认问题 #7）。
  - 不做非 OpenAI 兼容协议适配、不做 WebSocket、不引入新的第三方运行时依赖（SSE 解析与加解密用 Node 内置能力）。
  - 不改域一认证/登录/会话逻辑与既有接口语义（新增错误码除外）。

## 口径与依据

- 业务规则：D-004（第一阶段范围与能力域）、D-005（OpenAI 兼容 + 用户自填 Base URL/API Key/模型名）、D-006（单用户自托管）、D-016（默认拒绝 + 白名单、状态变更 Origin 校验）、D-017（域二表必填 `workspaceId` 外键并建索引，删除策略由本需求确定）、D-018（Origin 以 `APP_ORIGIN` 为准）。
- 待确认口径：见下表（一次确认，已确认并登记为 D-022 ~ D-030）。
- 涉及术语：以[术语表](../台账/术语表.md)为准——会话（conversation）、消息（message）、模型服务商（provider）、模型配置（model config）、登录会话（auth session）、个人空间（workspace）、AI 对话中心（chat hub）。

## 接口契约

所有接口均需登录（全局鉴权默认拒绝，无新增 `@Public()` 路由）；状态变更方法（`PUT`/`PATCH`/`DELETE`/`POST`）走既有 Origin 校验；错误体沿用 `{ code, message }`。既有错误码沿用；新增：`NOT_FOUND`（404）、`MODEL_NOT_CONFIGURED`（400）、`MODEL_CONFIG_UNREADABLE`（400）、`GENERATION_IN_PROGRESS`（409）、`UPSTREAM_ERROR`（502，流内为 `error` 事件）。

| 方法与路径 | 请求 | 成功响应 | 失败 |
| --- | --- | --- | --- |
| `GET /api/model-config` | — | 200 `{ config: null }` 或 `{ config: { baseUrl, model, apiKeyMasked, updatedAt } }` | 401 |
| `PUT /api/model-config` | `{ baseUrl, apiKey?, model }` | 200 `{ config: { baseUrl, model, apiKeyMasked, updatedAt } }`；`apiKey` 缺省且已有配置时保留旧 Key，首次配置缺省则 400 | 400 `VALIDATION_ERROR` |
| `DELETE /api/model-config` | — | 204（幂等，未配置也 204） | — |
| `POST /api/model-config/test` | —（使用已保存配置） | 200 `{ ok: true, latencyMs }` 或 `{ ok: false, message }`（失败原因概述，不回显 Key） | 400 `MODEL_NOT_CONFIGURED` / `MODEL_CONFIG_UNREADABLE` |
| `GET /api/conversations` | — | 200 `{ conversations: [{ id, title, createdAt, updatedAt }] }`，按 `updatedAt` 降序 | — |
| `POST /api/conversations` | `{ title? }` | 201 `{ conversation }`；`title` 缺省为「新会话」 | 400 `VALIDATION_ERROR` |
| `GET /api/conversations/:id` | — | 200 `{ conversation, messages: [{ id, role, content, createdAt }] }`（消息按 `createdAt` 升序） | 404 `NOT_FOUND` |
| `PATCH /api/conversations/:id` | `{ title }` | 200 `{ conversation }` | 400 / 404 |
| `DELETE /api/conversations/:id` | — | 204（硬删除并级联删除消息） | 404 `NOT_FOUND` |
| `POST /api/conversations/:id/messages` | `{ content }` | 200 `text/event-stream`，见「流式事件」 | 400 `VALIDATION_ERROR` / 400 `MODEL_NOT_CONFIGURED` / 400 `MODEL_CONFIG_UNREADABLE` / 404 `NOT_FOUND` / 409 `GENERATION_IN_PROGRESS` / 502 `UPSTREAM_ERROR`（建流前） |

### 流式事件（SSE）

- `event: delta`，`data: {"text":"..."}`：assistant 增量文本，可出现多次（不为空串）。
- `event: done`，`data: {"message":{ id, role: "assistant", content, createdAt }, "conversation":{ id, title, updatedAt }}`：正常结束，消息已落库。
- `event: error`，`data: {"code":"UPSTREAM_ERROR","message":"..."}`：上游失败/超时/中断，随后关闭流；`message` 不含 API Key、上游原始响应体全文或堆栈。
- 响应头：`Content-Type: text/event-stream; charset=utf-8`、`Cache-Control: no-cache`、`X-Accel-Buffering: no`。
- 进入建流前失败的校验/状态类错误返回普通 JSON 错误体，不进入 SSE。

### 校验与边界

- 会话标题：去首尾空白后 1–100 字符，禁控制字符；空串/纯空白/超长 → 400。
- 消息内容：去首尾空白后 1–8000 字符，禁 NUL 等控制字符（换行、制表保留）；空串/纯空白/超长 → 400。
- 模型配置：`baseUrl` 为 `http://` 或 `https://` 的绝对 URL，可带路径前缀（如 `/v1`，末尾 `/` 归一化去除），不得含查询、hash、用户名口令；长度 ≤ 2048。`apiKey` 去首尾空白后 1–512 字符，不接受控制字符与换行。`model` 去首尾空白后 1–128 字符。违反 → 400 且不回显提交值。
- 模型请求地址：`{baseUrl}/chat/completions`；请求体 `{ model, messages: [{ role: "user"|"assistant", content }], stream: true }`，不附加用户不可见的额外系统提示词（待确认问题 #7）。
- 超时：上游建立连接/首包 30 秒、流空闲 60 秒，超时按 `UPSTREAM_ERROR` 处理并中止上游请求。

## 数据模型约定（Prisma 迁移 `apps/api/prisma/migrations/20261228000000_chat_hub`）

- `ModelConfig`：`id`、`workspaceId`（唯一，外键 → `Workspace.id`）、`baseUrl`、`apiKeyCipher`（含版本前缀的密文串：`v1:<ivB64>:<tagB64>:<cipherB64>`）、`apiKeyMasked`（仅掩码）、`model`、`createdAt`、`updatedAt`。
- `Conversation`：`id`（uuid）、`workspaceId`（外键 → `Workspace.id`，索引 `[workspaceId, updatedAt]`）、`title`、`createdAt`、`updatedAt`。
- `Message`：`id`（uuid）、`conversationId`（外键 → `Conversation.id`，`onDelete: Cascade`）、`workspaceId`（外键 → `Workspace.id`，索引）、`role`（枚举 `user` / `assistant`）、`content`（长文本）、`createdAt`；索引 `[conversationId, createdAt]`。
- 迁移只建表与索引，不插入数据；空库 `prisma migrate deploy` 可重复执行。
- 删除策略（待确认问题 #6）：删除会话硬删除并级联消息；删除模型配置仅清配置；无自动过期清理。

## 验收场景

- [x] 场景 1（模型配置保存与掩码）：登录后 `PUT /api/model-config` 提交合法 `baseUrl`、`apiKey`、`model` → 200；响应只含 `apiKeyMasked`（如 `••••` + Key 末 4 位）不含明文；DB 中 `apiKeyCipher` 非明文且不等于原文、可解回原文；`GET` 同形；`PUT` 不带 `apiKey` 时保留旧 Key 且 `updatedAt` 更新。（验证：集成 `chat.integration.test.ts` 场景 1；单元 `api-key-crypto.test.ts`、`model-config-input.test.ts`；E2E 5.1）
- [x] 场景 2（模型配置校验与删除）：非法 `baseUrl`（非 http(s)、含查询/hash/凭据、超长）、空或超长 `apiKey`、含换行 `apiKey`、空或超长 `model` → 400 `VALIDATION_ERROR` 且错误体不回显提交值；未配置时 `GET` 返回 `{ config: null }`；`DELETE` 后回到未配置且幂等。（验证：集成 `chat.integration.test.ts` 场景 2；单元 `model-config-input.test.ts`）
- [x] 场景 3（Key 加密与主密钥）：`MODEL_KEY_ENCRYPTION_KEY` 缺失、非 base64、解码后不是 32 字节 → 进程启动失败并提示变量名（不回显值）；两条不同配置（或重复保存同一 Key）密文不同（随机 IV）；更换主密钥后旧密文不可解 → 生成/测试接口返回 400 `MODEL_CONFIG_UNREADABLE`，提示重新填写 Key；日志与响应体不出现明文 Key。（验证：集成 `chat.integration.test.ts` 场景 3、`startup.integration.test.ts`；单元 `config.test.ts`、`api-key-crypto.test.ts`；E2E 日志断言）
- [x] 场景 4（会话 CRUD）：`POST /api/conversations` 创建（缺省标题「新会话」）；`GET` 列表按 `updatedAt` 降序且只含当前空间会话；`GET /:id` 返回会话与升序消息；`PATCH` 重命名（去首尾空白 1–100 字符，非法值 400）；`DELETE` 204 且其消息一并删除；不存在的 `id` → 404 `NOT_FOUND`。（验证：集成 `chat.integration.test.ts` 场景 4；单元 `chat-input.test.ts`）
- [x] 场景 5（流式回复成功）：已配置合法模型服务（测试用本地 OpenAI 兼容替身服务）时 `POST /api/conversations/:id/messages` → 200 `text/event-stream`，依次收到一个或多个 `delta` 与一个 `done`；把 `delta.text` 拼接等于 `done.message.content`；用户消息与 assistant 消息均落库且 `role` 正确、顺序正确；请求上游时携带 `Authorization: Bearer <明文 Key>`（仅服务端内存中解密）、`model`、完整历史消息（升序）与 `stream: true`；会话 `title` 若仍为默认「新会话」则更新为末条用户消息去空白后前 20 字符，`updatedAt` 更新。（验证：集成 `chat.integration.test.ts` 场景 5；单元 `upstream.test.ts`、`chat-input.test.ts`；E2E 5.1 经 Next rewrite 实测流式透传）
- [x] 场景 6（上游失败/超时/中止）：上游返回 401/500、返回非法 SSE、连接失败、首包或流空闲超时 → 收到 `event: error`（`code: "UPSTREAM_ERROR"`，`message` 不含 Key 与上游原始响应体全文）并结束流；若此前已收到非空 `delta`，已生成部分保存为 assistant 消息，否则不产生 assistant 消息；用户消息已落库；前端「停止生成」中止请求后行为同上（已生成部分保留，非空时落库）。（验证：集成 `chat.integration.test.ts` 场景 6 覆盖超时、错误、非法 SSE、部分后失败与中止；单元 `upstream.test.ts`；前端停止生成调用接口与 `syncAfterAbort` 逻辑未用真实浏览器驱动）
- [x] 场景 7（前置条件与并发）：未登录访问任一域二接口 → 401 `UNAUTHENTICATED`；未配置模型发送消息 → 400 `MODEL_NOT_CONFIGURED`（普通 JSON）；同一会话已有进行中的生成时再发消息 → 409 `GENERATION_IN_PROGRESS`，不同会话可并行；生成结束后可再次发送；消息空/纯空白/超 8000 字符 → 400 `VALIDATION_ERROR` 且不落库、不调用上游。（验证：集成 `chat.integration.test.ts` 场景 7；单元 `chat-input.test.ts`）
- [x] 场景 8（Origin / CSRF）：`POST`/`PUT`/`PATCH`/`DELETE` 携带与 `APP_ORIGIN` 不一致的 `Origin` → 403 `FORBIDDEN_ORIGIN`；与 `APP_ORIGIN` 一致或缺失 `Origin` 放行（经 Web 同源 rewrite 的请求通过）。（验证：集成 `chat.integration.test.ts` 场景 1/2 的跨站请求校验与 `auth.integration.test.ts` 既有守卫用例；E2E 经 rewrite 请求）
- [x] 场景 9（数据归属与越权）：域二数据写入时 `workspaceId` 取当前登录身份；直接改库构造另一 `workspaceId` 的会话/消息/模型配置，用当前登录身份访问其详情、改名、删除、发消息 → 404 `NOT_FOUND`，列表不出现，且不泄露其标题/内容；模型配置查询/更新/删除只作用于当前空间。（验证：集成 `chat.integration.test.ts` 场景 9；迁移层 `workspaceId` 非空校验）
- [x] 场景 10（测试连接）：已配置时 `POST /api/model-config/test` 向 `{baseUrl}/chat/completions` 发非流式最小请求（`max_tokens: 1`）→ 上游成功返回 `{ ok: true, latencyMs }`，上游失败返回 `{ ok: false, message }`（含失败类别如 HTTP 状态或超时，不含 Key）；未配置 → 400 `MODEL_NOT_CONFIGURED`。（验证：集成 `chat.integration.test.ts` 场景 10；单元 `upstream.test.ts`；E2E 5.1）
- [x] 场景 11（前端旅程）：未登录访问 `/chat`、`/model` → 重定向 `/login?redirect=...`，登录后回跳；`/chat` 可新建会话、发送消息并逐段渲染回复、停止生成、重命名与删除会话（删除有确认）、模型未配置时提示并引导到配置页；`/model` 可保存、测试连接、删除模型配置并展示掩码；首页有对话中心与模型配置入口；页面 HTML/URL 不出现 API Key 明文或会话令牌。（验证：E2E 5.1 覆盖未登录重定向、登录后页面 SSR、首页入口链接、经 rewrite 的新建会话与发送消息（SSE）、掩码展示与 HTML/日志无明文；新建/发送/停止/重命名/删除/重定向回跳等前端按钮交互由代码实现，未用真实浏览器驱动，对应接口由集成场景 4/5/6/7 覆盖）
- [x] 场景 12（迁移与回归）：空库 `prisma migrate deploy` 成功创建新表与索引并可重复执行；既有域一单元、集成、端到端用例保持通过（新增环境变量按新契约在所有测试与 `.env.example` 中补齐）；`pnpm typecheck`、`pnpm test:unit` 输出含实际包名；快速门禁通过（全量门禁是否运行按用户确认）。（验证：全量门禁见「验证结果」）
- [x] 反向 / 边界：`baseUrl` 末尾斜杠归一化；`model` 含中文/冒号等合法字符可通过；超长标题/消息被拒；SSE 分片跨 `data:` 行、多 `data:` 行与 `[DONE]` 正确解析；上游只返回 `choices[0].delta` 无 `content`（如仅 role 或空）时不产生空 `delta`。（验证：单元 `model-config-input.test.ts`、`chat-input.test.ts`、`sse-parser.test.ts`、`upstream.test.ts`、`apps/web/test/sse.test.ts`）

## 待确认问题（一次确认）

| # | 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- | --- |
| 1 | 模型配置数量与形态 | 每个个人空间一份模型配置（可保存/覆盖/删除），不支持同时存多份服务商配置 | D-005 只提「自填参数」；单份最简，多配置切换留待后续批次 | 已确认：按默认建议（2026-12-28，D-022） |
| 2 | 流式传输方式 | SSE：`POST /api/conversations/:id/messages` 返回 `text/event-stream`，事件 `delta`/`done`/`error`；避免 WebSocket 与额外基础设施，经 Next rewrite 可透传（需核对流式不缓冲，`实测`待实现时验证） | Next 同源 rewrite 代理、单用户自托管、无新依赖 | 已确认：按默认建议（2026-12-28，D-023）；实现后实测：经 Next rewrite 流式透传正常（`实测`，E2E 5.1） |
| 3 | API Key 加密存储方案 | AES-256-GCM 加密入库；主密钥来自新增必填环境变量 `MODEL_KEY_ENCRYPTION_KEY`（base64 编码 32 字节，缺失/非法拒绝启动）；每条随机 IV，密文带 `v1:` 版本前缀；接口仅返回掩码，明文只在服务端请求上游时于内存解密 | 不回显明文、不落明文；Node 内置 `crypto` 无新依赖；与 D-007 启动校验风格一致 | 已确认：按默认建议（2026-12-28，D-024） |
| 4 | 消息落库与失败/中止处理 | 用户消息校验通过即落库；assistant 消息在流结束后一次性落库；上游失败/超时/用户中止时，已生成的非空部分保存为 assistant 消息并通过 `error` 事件告知（空则不产生 assistant 消息）；同一会话同时只允许一个进行中的生成（第二个请求 409 `GENERATION_IN_PROGRESS`） | 避免半截数据与并发乱序；用户能看到已生成内容并重试 | 已确认：按默认建议（2026-12-28，D-025） |
| 5 | 会话标题规则 | 新建默认「新会话」；首条用户消息落库时若标题仍为默认，自动取该消息去首尾空白后前 20 个字符；用户可随时重命名（1–100 字符） | 不调用模型生成标题，零额外开销 | 已确认：按默认建议（2026-12-28，D-026） |
| 6 | 删除策略 | 删除会话为硬删除并级联删除其消息（不可恢复，前端二次确认）；删除模型配置只删配置，不影响已有会话与消息；无自动过期清理 | D-017 删除策略待定；单用户单机，无审计/回收站需求 | 已确认：按默认建议（2026-12-28，D-027） |
| 7 | 模型上下文范围 | 发送该会话全部历史消息（user/assistant 按时间升序），不附加系统提示词、不传温度等参数；历史超上游上下文限制时按 `UPSTREAM_ERROR` 返回，不做自动截断/摘要 | 术语表约定消息「不含系统提示词配置的存储形态」；上下文预算是独立能力，留待后续批次 | 已确认：按默认建议（2026-12-28，D-028） |
| 8 | 模型配置校验与测试连接 | 保存只做格式校验不联网；提供显式 `POST /api/model-config/test`：以已保存配置向 `{baseUrl}/chat/completions` 发非流式 `max_tokens: 1` 的最小请求并返回成功/失败摘要 | 自填服务商可达性不确定；显式测试便于排障且不阻塞保存 | 已确认：按默认建议（2026-12-28，D-029） |
| 9 | 前端路由与入口 | 新增 `/chat`（会话列表 + 对话）与 `/model`（模型配置）；首页增加两处入口；沿用「08 夜读」深色视觉，不改既有设计令牌体系 | 与现有 App Router 结构一致，改动集中 | 已确认：按默认建议（2026-12-28，D-030） |
| 10 | 门禁范围 | 实现完成默认只跑快速门禁 `node scripts/gate.mjs --quick`；集成测试（含域二新用例）与端到端是否运行由用户明确说明（全量门禁需 PostgreSQL 测试库） | 项目约定（2026-12-28 用户确认） | 已确认：本批次加跑全量门禁（含集成与 E2E，2026-12-28 用户明确说明） |

## 实现与测试位置

- 代码：
  - API：`apps/api/src/model-config/*`（`model-config.controller.ts`：`GET/PUT/DELETE /api/model-config` 与 `POST /api/model-config/test`；`model-config.service.ts`；`api-key-crypto.ts` 加解密与掩码；`input.ts` 格式校验）、`apps/api/src/chat/*`（`chat.controller.ts`：会话 CRUD 与 SSE `POST /api/conversations/:id/messages`；`chat.service.ts`：生成锁、落库与流式编排；`upstream.ts`：OpenAI 兼容流式/测试连接客户端与错误映射；`sse-parser.ts`；`chat-input.ts`：标题、内容校验与自动标题）、`apps/api/src/auth/require-workspace.ts`、`apps/api/src/config.ts`（`MODEL_KEY_ENCRYPTION_KEY` 解析校验）、`apps/api/src/errors.ts`（新增 `NOT_FOUND`、`MODEL_NOT_CONFIGURED`、`MODEL_CONFIG_UNREADABLE`、`GENERATION_IN_PROGRESS`、`UPSTREAM_ERROR`）、`apps/api/src/app.module.ts`、`apps/api/prisma/schema.prisma` 与迁移 `apps/api/prisma/migrations/20261228000000_chat_hub/migration.sql`。
  - Web：`apps/web/src/app/chat/page.tsx`、`apps/web/src/app/chat/ChatClient.tsx`、`apps/web/src/app/model/page.tsx`、`apps/web/src/app/model/ModelConfigForm.tsx`、`apps/web/src/components/AppNav.tsx`、`apps/web/src/lib/server-api.ts`、`apps/web/src/lib/sse.ts`、`apps/web/src/app/page.tsx`（首页四格入口）、`apps/web/src/app/globals.css`。
  - 配置模板：`apps/api/.env.example`（新增 `MODEL_KEY_ENCRYPTION_KEY` 与说明）。
- 测试：
  - 单元：`apps/api/test/unit/api-key-crypto.test.ts`、`model-config-input.test.ts`、`sse-parser.test.ts`、`chat-input.test.ts`、`upstream.test.ts`（+ 更新 `config.test.ts`、`auth-guard.test.ts`、`auth-service.test.ts`）；`apps/web/test/sse.test.ts`。
  - 集成：`apps/api/test/integration/chat.integration.test.ts`（9 个用例；`startFakeUpstream` 本地 OpenAI 兼容替身，支持成功/慢速/401/非流式 JSON/非法 JSON/流内错误/空响应/部分后报错/首包停滞），更新 `helpers.ts`、`startup.integration.test.ts`（主密钥缺失/非法拒绝启动）。
  - 端到端：`apps/web/test/e2e.mjs` 5.1 段（首页入口、`/model` 与 `/chat` SSR、经 rewrite 保存/掩码/测试连接、创建会话、经 rewrite 的 SSE `delta`/`done`、上游请求形状、自动标题、未登录重定向、日志无明文 Key）。
- 文档更新：技术现状（总览、域二、已知缺口）、旅程地图（J-002 ~ J-004）、决策台账（D-022 ~ D-030）、README 中英、HELP 中英、`apps/api/.env.example`。

## 审查记录

- 需求审查：待定（A 级完整版，确认后独立审查）。
- 代码审查：待定。
- 未运行或跳过的检查及原因：待定。

## 验证结果

- 证据等级（实测 / 文档核对 / 待核验）：待定。
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：待定。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：待定。
