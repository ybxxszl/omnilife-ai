# REQ-20261228-chat-hub 第一阶段域二「AI 对话中心」

状态：done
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
| `POST /api/conversations/:id/messages` | `{ content }` | 200 `text/event-stream`，见「流式事件」 | 400 `VALIDATION_ERROR` / 400 `MODEL_NOT_CONFIGURED` / 400 `MODEL_CONFIG_UNREADABLE` / 404 `NOT_FOUND` / 409 `GENERATION_IN_PROGRESS`（均为建流前普通 JSON 错误体；上游失败等发生在建流后，只能以 `error` 事件表达） |

### 流式事件（SSE）

- `event: delta`，`data: {"text":"..."}`：assistant 增量文本，可出现多次（不为空串）。
- `event: done`，`data: {"message":{ id, role: "assistant", content, createdAt }, "conversation":{ id, title, updatedAt }}`：正常结束，消息已落库。
- `event: error`，`data: {"code":"UPSTREAM_ERROR","message":"..."}`：上游失败/超时/中断，随后关闭流；`code` 取值 `UPSTREAM_ERROR`（上游失败/超时/中断/未返回内容）或 `INTERNAL_ERROR`（已生成内容但落库/更新会话失败，`message: "保存回复失败"`）；`message` 不含 API Key、上游原始响应体全文或堆栈。
- 响应头：`Content-Type: text/event-stream; charset=utf-8`、`Cache-Control: no-cache`、`X-Accel-Buffering: no`。
- 进入建流前失败的校验/状态类错误返回普通 JSON 错误体，不进入 SSE。

### 校验与边界

- 会话标题：去首尾空白后 1–100 字符（长度按 UTF-16 码元计，前后端一致），禁控制字符；空串/纯空白/超长 → 400。自动标题取首条用户消息去首尾空白后的前 20 个 Unicode 码点（`Array.from` 计数）。
- 消息内容：去首尾空白后 1–8000 字符（长度按 UTF-16 码元计，前后端一致），禁 NUL 等控制字符（换行、制表保留）；空串/纯空白/超长 → 400。
- 模型配置：`baseUrl` 去首尾空白后为 `http://` 或 `https://` 的绝对 URL，可带路径前缀（如 `/v1`，末尾 `/` 归一化去除），不得含查询、hash、用户名口令；长度 ≤ 2048。`apiKey` 去首尾空白后 1–512 字符，不接受内部空白、控制字符与换行（前后空白被去除）；显式 `null` 或非字符串按非法输入处理。`model` 去首尾空白后 1–128 字符。违反 → 400 且不回显提交值。掩码规则：Key 长度 ≥ 8 显示 `••••` + 末 4 位，不足 8 位只显示 `••••`。
- 模型请求地址：`{baseUrl}/chat/completions`；请求体 `{ model, messages: [{ role: "user"|"assistant", content }], stream: true }`，不附加用户不可见的额外系统提示词（待确认问题 #7）。
- 超时：上游建立连接/首包 30 秒、流空闲 60 秒，超时按 `UPSTREAM_ERROR` 处理并中止上游请求；测试连接（非流式最小请求，`stream: false, max_tokens: 1`）整体超时 30 秒。
- 发送消息的校验与判定顺序：内容校验（400 `VALIDATION_ERROR`）→ 模型配置存在且可解密（400 `MODEL_NOT_CONFIGURED` / `MODEL_CONFIG_UNREADABLE`）→ 会话归属当前空间（404 `NOT_FOUND`）→ 同会话生成锁（409 `GENERATION_IN_PROGRESS`）。因此未配置模型时对其他空间的会话发消息返回 400 而非 404（不泄露会话是否存在）。

## 数据模型约定（Prisma 迁移 `apps/api/prisma/migrations/20261228000000_chat_hub`）

- `ModelConfig`：`id`、`workspaceId`（唯一，外键 → `Workspace.id`）、`baseUrl`、`apiKeyCipher`（含版本前缀的密文串：`v1:<ivB64>:<tagB64>:<cipherB64>`）、`apiKeyMasked`（仅掩码）、`model`、`createdAt`、`updatedAt`。
- `Conversation`：`id`（uuid）、`workspaceId`（外键 → `Workspace.id`，索引 `[workspaceId, updatedAt]`）、`title`、`createdAt`、`updatedAt`。
- `Message`：`id`（uuid）、`conversationId`（外键 → `Conversation.id`，`onDelete: Cascade`）、`workspaceId`（外键 → `Workspace.id`，索引）、`role`（枚举 `user` / `assistant`）、`content`（长文本）、`createdAt`；索引 `[conversationId, createdAt]`。
- 迁移只建表与索引，不插入数据；空库 `prisma migrate deploy` 可重复执行。不提供 down 迁移脚本（Prisma 前向迁移）；单机开发库回滚可重建库后重放迁移。
- 删除策略（待确认问题 #6）：删除会话硬删除并级联消息；删除模型配置仅清配置；无自动过期清理。

## 验收场景

- [x] 场景 1（模型配置保存与掩码）：登录后 `PUT /api/model-config` 提交合法 `baseUrl`、`apiKey`、`model` → 200；响应只含 `apiKeyMasked`（如 `••••` + Key 末 4 位）不含明文；DB 中 `apiKeyCipher` 非明文且不等于原文、可解回原文；`GET` 同形；`PUT` 不带 `apiKey` 时保留旧 Key 且 `updatedAt` 更新。（验证：集成 `chat.integration.test.ts` 场景 1；单元 `api-key-crypto.test.ts`、`model-config-input.test.ts`；E2E 5.1）
- [x] 场景 2（模型配置校验与删除）：非法 `baseUrl`（非 http(s)、含查询/hash/凭据、超长）、空或超长 `apiKey`、含换行或内部空白 `apiKey`、显式 `null`/非字符串 `apiKey`、空或超长 `model` → 400 `VALIDATION_ERROR` 且错误体不回显提交值；未配置时 `GET` 返回 `{ config: null }`；`DELETE` 后回到未配置且幂等。（验证：集成 `chat.integration.test.ts` 场景 2；单元 `model-config-input.test.ts`）
- [x] 场景 3（Key 加密与主密钥）：`MODEL_KEY_ENCRYPTION_KEY` 缺失、非 base64、解码后不是 32 字节 → 进程启动失败并提示变量名（不回显值）；两条不同配置（或重复保存同一 Key）密文不同（随机 IV）；更换主密钥后旧密文不可解 → 生成/测试接口返回 400 `MODEL_CONFIG_UNREADABLE`，提示重新填写 Key；日志与响应体不出现明文 Key。（验证：集成 `chat.integration.test.ts` 场景 3、`startup.integration.test.ts`；单元 `config.test.ts`、`api-key-crypto.test.ts`；E2E 日志断言）
- [x] 场景 4（会话 CRUD）：`POST /api/conversations` 创建（缺省标题「新会话」）；`GET` 列表按 `updatedAt` 降序且只含当前空间会话；`GET /:id` 返回会话与升序消息；`PATCH` 重命名（去首尾空白 1–100 字符，非法值 400）；`DELETE` 204 且其消息一并删除；不存在的 `id` → 404 `NOT_FOUND`。（验证：集成 `chat.integration.test.ts` 场景 4（含删除会话后消息级联清除断言）；单元 `chat-input.test.ts`）
- [x] 场景 5（流式回复成功）：已配置合法模型服务（测试用本地 OpenAI 兼容替身服务）时 `POST /api/conversations/:id/messages` → 200 `text/event-stream`，依次收到一个或多个 `delta` 与一个 `done`；把 `delta.text` 拼接等于 `done.message.content`；用户消息与 assistant 消息均落库且 `role` 正确、顺序正确；请求上游时携带 `Authorization: Bearer <明文 Key>`（仅服务端内存中解密）、`model`、完整历史消息（升序）与 `stream: true`；会话 `title` 若仍为默认「新会话」则更新为当前首条用户消息去首尾空白后前 20 个 Unicode 码点，`updatedAt` 更新。（验证：集成 `chat.integration.test.ts` 场景 5；单元 `upstream.test.ts`、`chat-input.test.ts`；E2E 5.1 经 Next rewrite 实测流式透传）
- [x] 场景 6（上游失败/超时/中止）：上游返回 401/500、返回非法 SSE、连接失败、首包或流空闲超时 → 收到 `event: error`（`code: "UPSTREAM_ERROR"`，`message` 不含 Key 与上游原始响应体全文）并结束流；若此前已收到非空 `delta`，已生成部分保存为 assistant 消息，否则不产生 assistant 消息；用户消息已落库；前端「停止生成」中止请求后行为同上（已生成部分保留，非空时落库）。（验证：集成 `chat.integration.test.ts` 场景 6 覆盖 401/流内错误/非法 JSON/非流式响应/空响应/部分输出后断流/客户端中止；超时（连接或首包 30 秒、流空闲 60 秒）由单元 `upstream.test.ts` 注入短计时器覆盖；前端停止生成调用接口与 `syncAfterAbort` 逻辑未用真实浏览器驱动）
- [x] 场景 7（前置条件与并发）：未登录访问任一域二接口 → 401 `UNAUTHENTICATED`；未配置模型发送消息 → 400 `MODEL_NOT_CONFIGURED`（普通 JSON）；同一会话已有进行中的生成时再发消息 → 409 `GENERATION_IN_PROGRESS`，不同会话可并行；生成结束后可再次发送；消息空/纯空白/超 8000 字符 → 400 `VALIDATION_ERROR` 且不落库、不调用上游。（验证：集成 `chat.integration.test.ts` 场景 7；单元 `chat-input.test.ts`）
- [x] 场景 8（Origin / CSRF）：`POST`/`PUT`/`PATCH`/`DELETE` 携带与 `APP_ORIGIN` 不一致的 `Origin` → 403 `FORBIDDEN_ORIGIN`；与 `APP_ORIGIN` 一致或缺失 `Origin` 放行（经 Web 同源 rewrite 的请求通过）。（验证：集成 `chat.integration.test.ts` 场景 1/2 的跨站请求校验与 `auth.integration.test.ts` 既有守卫用例；E2E 经 rewrite 请求）
- [x] 场景 9（数据归属与越权）：域二数据写入时 `workspaceId` 取当前登录身份；直接改库构造另一 `workspaceId` 的会话/消息/模型配置，用当前登录身份访问其详情、改名、删除、发消息 → 404 `NOT_FOUND`，列表不出现，且不泄露其标题/内容；模型配置查询/更新/删除只作用于当前空间。（验证：集成 `chat.integration.test.ts` 场景 9；迁移层 `workspaceId` 非空校验）
- [x] 场景 10（测试连接）：已配置时 `POST /api/model-config/test` 向 `{baseUrl}/chat/completions` 发非流式最小请求（`max_tokens: 1`）→ 上游成功返回 `{ ok: true, latencyMs }`，上游失败返回 `{ ok: false, message }`（含失败类别如 HTTP 状态或超时，不含 Key）；未配置 → 400 `MODEL_NOT_CONFIGURED`。（验证：集成 `chat.integration.test.ts` 场景 10；单元 `upstream.test.ts`；E2E 5.1）
- [x] 场景 11（前端旅程）：未登录访问 `/chat`、`/model` → 重定向 `/login?redirect=...`，登录后回跳；`/chat` 可新建会话、发送消息并逐段渲染回复、停止生成、重命名与删除会话（删除有确认）、模型未配置时提示并引导到配置页；`/model` 可保存、测试连接、删除模型配置并展示掩码；首页有对话中心与模型配置入口；页面 HTML/URL 不出现 API Key 明文或会话令牌。（验证：E2E 5.1 覆盖未登录重定向、登录后页面 SSR、首页入口链接、经 rewrite 的新建会话与发送消息（SSE）、掩码展示与 HTML/日志无明文、`/chat?c=<不存在 id>` 不打开会话；新建/发送/停止/重命名/删除/重定向回跳等前端按钮交互由代码实现，未用真实浏览器驱动，对应接口由集成场景 4/5/6/7 覆盖）
- [x] 场景 12（迁移与回归）：空库 `prisma migrate deploy` 成功创建新表与索引并可重复执行；既有域一单元、集成、端到端用例保持通过（新增环境变量按新契约在所有测试与 `.env.example` 中补齐）；`pnpm typecheck`、`pnpm test:unit` 输出含实际包名；快速门禁通过（全量门禁是否运行按用户确认）。（验证：全量门禁见「验证结果」）
- [x] 反向 / 边界：`baseUrl` 末尾斜杠归一化；`model` 含中文/冒号等合法字符可通过；超长标题/消息被拒；SSE 分片跨 `data:` 行、多 `data:` 行与 `[DONE]` 正确解析；上游只返回 `choices[0].delta` 无 `content`（如仅 role 或空）时不产生空 `delta`。（验证：单元 `model-config-input.test.ts`、`chat-input.test.ts`、`sse-parser.test.ts`、`upstream.test.ts`、`apps/web/test/sse.test.ts`）

## 待确认问题（一次确认，已全部确认）

| # | 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- | --- |
| 1 | 模型配置数量与形态 | 每个个人空间一份模型配置（可保存/覆盖/删除），不支持同时存多份服务商配置 | D-005 只提「自填参数」；单份最简，多配置切换留待后续批次 | 已确认：按默认建议（2026-12-28，D-022） |
| 2 | 流式传输方式 | SSE：`POST /api/conversations/:id/messages` 返回 `text/event-stream`，事件 `delta`/`done`/`error`；避免 WebSocket 与额外基础设施，经 Next rewrite 可透传（需核对流式不缓冲，`实测`待实现时验证） | Next 同源 rewrite 代理、单用户自托管、无新依赖 | 已确认：按默认建议（2026-12-28，D-023）；实现后实测：经 Next rewrite 流式透传正常（`实测`，E2E 5.1） |
| 3 | API Key 加密存储方案 | AES-256-GCM 加密入库；主密钥来自新增必填环境变量 `MODEL_KEY_ENCRYPTION_KEY`（base64 编码 32 字节，缺失/非法拒绝启动）；每条随机 IV，密文带 `v1:` 版本前缀；接口仅返回掩码，明文只在服务端请求上游时于内存解密 | 不回显明文、不落明文；Node 内置 `crypto` 无新依赖；与 D-007 启动校验风格一致 | 已确认：按默认建议（2026-12-28，D-024） |
| 4 | 消息落库与失败/中止处理 | 用户消息校验通过即落库；assistant 消息在流结束后一次性落库；上游失败/超时/用户中止时，已生成的非空部分保存为 assistant 消息并通过 `error` 事件告知（空则不产生 assistant 消息）；同一会话同时只允许一个进行中的生成（第二个请求 409 `GENERATION_IN_PROGRESS`） | 避免半截数据与并发乱序；用户能看到已生成内容并重试 | 已确认：按默认建议（2026-12-28，D-025） |
| 5 | 会话标题规则 | 新建默认「新会话」；首条用户消息落库时若标题仍为默认，自动取该消息去首尾空白后前 20 个 Unicode 码点；用户可随时重命名（1–100 字符） | 不调用模型生成标题，零额外开销 | 已确认：按默认建议（2026-12-28，D-026） |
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
- 检查策略评估：本批未新增 Markdown 路径（REQ 已预登记）；未新增过时口径关键词，`scripts/doc-policy.json` 无需新增扫描规则（`实测`：`check-doc-policy.mjs` 通过）。

## 审查记录

### 需求审查（补充，2026-12-28）

- 审查对象：`docs/交付/REQ-20261228-chat-hub.md`（实现后版本，对应提交 `7a839a6` 与返修工作区）
- 说明：需求阶段先由主会话起草并经用户一次确认（10 项口径全部按默认建议，记 D-022 ~ D-030），未在开发前单独派需求审查角色；实现后补做独立需求审查（只读）。
- 结论：**需修改**（阻断项 1 个：P1 × 1（审查/验证记录仍为待定，审查时全量门禁尚未通过）；非阻断 P2 × 4、P3 × 2）
- 发现：
  - [P1] 审查记录/验证结果仍为「待定」，全部验收已勾选且技术现状称实测通过，而审查时全量门禁集成阶段失败｜回填真实结果，未通过不得勾选
  - [P2] 场景 5 写「末条用户消息」，已确认口径（D-026）为「首条」｜改首条
  - [P2] 接口表列 502 `UPSTREAM_ERROR`（建流前）无实现路径；流内 `INTERNAL_ERROR`（保存回复失败）未定义｜统一错误分层
  - [P2] 「非本空间一律 404」未写与内容/模型配置校验的先后｜写明校验顺序
  - [P2] 自动标题「前 20 字符」单位未明（实现按码点）；缺迁移回滚、测试连接 30 秒超时、短 Key 掩码与 baseUrl 去空白边界｜补写
  - [P3] 标题「待确认问题」确认后仍称待确认；场景 2 漏 null/内部空白；未记录 doc-policy 评估｜同步
- 已核对维度：口径出处、边界、影响面、验收、文档与检查均已核对
- 未核对：审查时全量门禁尚未通过；不代替代码审查
- 主会话复核与返修（2026-12-28）：逐条核实属实并返修——场景 5 与 D-026 表述统一为「首条」「20 个 Unicode 码点」；接口表去掉建流前 502 并补 `INTERNAL_ERROR`（保存回复失败）说明；新增发送消息校验与判定顺序（内容 → 模型配置 → 会话归属 → 生成锁）；校验与边界补测试连接 30 秒超时、短 Key 掩码、baseUrl 去首尾空白与自动标题码点规则；数据模型约定补不提供 down 迁移；场景 2 补 `null`/非字符串/内部空白；标题改「已全部确认」；补 doc-policy 评估；验证记录在门禁通过后回填。

### 代码审查（第 1 轮，2026-12-28）

- 审查对象：`7a839a6`（基线 `d247c05`，域二全部实现、测试与文档改动）
- 结论：**通过**（P0 × 0、P1 × 0；非阻断 P2 × 4、P3 × 10）
- 发现：
  - [P2] `apps/web/src/app/chat/ChatClient.tsx:85-87`｜组件卸载时未中止在途生成，客户端导航离开 `/chat` 后服务端继续生成并回调已卸载组件｜增加卸载清理 `abortRef.current?.abort()`
  - [P2] `apps/api/test/integration/chat.integration.test.ts:457`｜删除会话只断言会话 404，未断言消息级联删除，而 REQ/旅程地图称「删除级联消息」已由集成覆盖｜删除前写入消息，删除后断言消息数为 0
  - [P2] `docs/现状/旅程地图.md:8-10` 等｜把尚未整轮通过的全量门禁写成「2026-12-28 全量门禁」，REQ 验证结果仍为待定｜按实际结果回填
  - [P2] `ChatClient.tsx:298-329`｜流在未收到 `done`/`error` 时结束（代理截断）不做同步，界面保留未落库的半截回复且可再次发送｜流结束且既无 `done` 也无 `error` 时走 `syncAfterAbort` 并提示
  - [P3] `apps/api/src/chat/chat.controller.ts:59-85`｜写/结束只判 `writableEnded`，未看 `destroyed`/`writable`；提前断开仍尝试写与 `end()`｜同时判 `destroyed`/`writable`
  - [P3] `chat-input.ts:19,28,35`｜标题/消息长度按 UTF-16 码元、自动标题按码点，REQ 未标单位｜REQ 写明单位
  - [P3] `model-config/input.ts:12,37`｜`apiKey` 拒绝内部空白，严于 REQ「不接受控制字符与换行」｜REQ 写明不接受内部空白
  - [P3] `model-config.service.ts:55`｜显式 `apiKey: null` 与缺省同样保留旧 Key，REQ 只规定缺省保留｜仅 `undefined` 视为缺省，`null` 按 400 并补用例
  - [P3] `chat/sse-parser.ts` 与 `apps/web/src/lib/sse.ts`｜两份完全一致的解析器，后续需双处同步｜记入技术现状已知限制（未建共享包）
  - [P3] `chat.integration.test.ts:506-510,757-783`｜未断言 `X-Accel-Buffering`；409 用例未显式断言冲突请求未落库；场景 6 的「超时」实际由单元覆盖；`/chat?c=` 不存在 id 无测试｜补断言与 E2E 用例，并修正 REQ 表述
  - [P3] `ChatClient.tsx:257-258,287-294`｜发送失败（如 400）不恢复输入｜失败时恢复输入
  - [P3] `ChatClient.tsx:249-271`｜`streaming` 尚未渲染时极快双击可能发两次请求｜加同步 ref 锁
  - [P3] `apps/web/src/lib/server-api.ts:39-51`｜非 2xx（含 500/网络错误）一律当未登录跳转（沿用首页模式）｜记入技术现状已知限制
  - [P3] `apps/api/test/integration/startup.integration.test.ts:67`｜两语句挤在一行｜整理格式
- 已核对维度：需求覆盖、真实链路、错误处理与状态、数据安全、测试质量、文档同步均已核对
- 未核对或无法核对：lint 未接入（配置显式 SKIP）；审查人未运行 gate 与测试；全量门禁由主会话运行
- 主会话复核与返修（2026-12-28）：核实 P0/P1 为 0；P2 × 4 与 P3 × 10 均已返修（见下节），并补跑 chat 集成（9/9 通过）与全量门禁。

### 代码审查返修记录（2026-12-28）

- `ChatClient.tsx`：增加卸载清理中止在途生成；流未收到 `done`/`error` 结束改为 `syncAfterAbort` + 提示；`sendingRef` 同步锁防双击；发送被拒（`!res.ok`）恢复输入内容。
- `chat.controller.ts`：写/结束前同时检查 `writableEnded`/`destroyed`/`writable`，`start` 时若连接已关闭则中止上游；`close`/`error` 监听保留「非正常 end 即中止上游」语义（返修过程中曾误把 `isOpen()` 用于 `close` 监听，导致客户端中止不再触发上游中止、集成场景 6 失败；已改回并在集成测试中复验通过）。
- `model-config.service.ts`：仅 `apiKey === undefined` 保留旧 Key，显式 `null` 按 400；集成场景 1+2+3 补 `null`/数字用例。
- 测试补强：集成场景 4 删除前写入消息并断言级联清除；场景 5 断言 `X-Accel-Buffering: no`；场景 7 并发 409 显式断言冲突请求未落库；E2E 补首页入口链接断言与 `/chat?c=<不存在 id>` 用例；`startup.integration.test.ts` 格式整理。
- 文档同步：REQ 按需求审查返修补口径（首条/码点/错误分层/校验顺序/迁移回滚/测试连接超时/短 Key 掩码/baseUrl 去空白/doc-policy 评估）；技术现状已知限制补两份 SseParser 与非 401 当前当未登录；旅程地图与 REQ 验证结果按全量门禁实际结果回填。

## 验证结果

- 证据等级：`实测`（2026-12-28 本机 Node 22 / pnpm 10 / PostgreSQL 16 临时容器，`TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test`）
- 验收对照：

| 验收场景 | 实现位置 | 测试位置 |
| --- | --- | --- |
| 1 模型配置保存与掩码 | `apps/api/src/model-config/*` | `chat.integration.test.ts` 场景 1；`test/unit/api-key-crypto.test.ts`、`model-config-input.test.ts`；E2E 5.1 |
| 2 校验与删除 | `apps/api/src/model-config/input.ts`、`model-config.service.ts` | `chat.integration.test.ts` 场景 2（含 `null`/非字符串/内部空白）；`test/unit/model-config-input.test.ts` |
| 3 Key 加密与主密钥 | `apps/api/src/config.ts`、`model-config/api-key-crypto.ts` | `chat.integration.test.ts` 场景 3；`startup.integration.test.ts`；`test/unit/config.test.ts`、`api-key-crypto.test.ts`；E2E 日志断言 |
| 4 会话 CRUD | `apps/api/src/chat/chat.service.ts`、`chat.controller.ts` | `chat.integration.test.ts` 场景 4（含删除后消息级联清除）；`test/unit/chat-input.test.ts` |
| 5 流式回复成功 | `apps/api/src/chat/chat.service.ts`、`upstream.ts`、`chat.controller.ts` | `chat.integration.test.ts` 场景 5；`test/unit/upstream.test.ts`、`sse-parser.test.ts`；E2E 5.1（经 Next rewrite 实测透传） |
| 6 上游失败/超时/中止 | `apps/api/src/chat/upstream.ts`、`chat.service.ts`、`chat.controller.ts` | `chat.integration.test.ts` 场景 6（错误/非法 SSE/部分后断流/中止与部分保留/锁释放）；`test/unit/upstream.test.ts`（超时计时器）；前端停止生成未浏览器驱动 |
| 7 前置条件与并发 | `apps/api/src/chat/chat.service.ts`、`apps/api/src/errors.ts` | `chat.integration.test.ts` 场景 7（含并发 409 未落库与不同会话并行）；`test/unit/chat-input.test.ts` |
| 8 Origin / CSRF | 既有 `OriginGuard` | `auth.integration.test.ts` 既有用例；`chat.integration.test.ts` 场景 4（跨站 403 `FORBIDDEN_ORIGIN`）；E2E 步骤 6 |
| 9 数据归属与越权 | `apps/api/src/chat/chat.service.ts`、`model-config.service.ts`、`apps/api/prisma/schema.prisma` | `chat.integration.test.ts` 场景 9（他空间数据 404、列表不含、他空间未改、三表 `workspaceId` 非空） |
| 10 测试连接 | `apps/api/src/model-config/model-config.service.ts`、`chat/upstream.ts` | `chat.integration.test.ts` 场景 10；`test/unit/upstream.test.ts`；E2E 5.1 |
| 11 前端旅程 | `apps/web/src/app/chat/*`、`apps/web/src/app/model/*`、`apps/web/src/components/AppNav.tsx`、`apps/web/src/app/page.tsx` | E2E 5.1（未登录重定向、SSR、首页入口、经 rewrite 新建/发送、掩码、无明文、`/chat?c=<不存在>`）；前端按钮交互未浏览器驱动 |
| 12 迁移与回归 | `apps/api/prisma/migrations/20261228000000_chat_hub/`、`apps/api/.env.example` | 全量门禁（含集成 24 与既有 auth 10、单元 API 88 + Web 7、E2E） |
| 反向 / 边界 | `apps/api/src/chat/chat-input.ts`、`sse-parser.ts`、`chat/upstream.ts`、`model-config/input.ts` | 各单元测试文件（`model-config-input.test.ts`、`chat-input.test.ts`、`sse-parser.test.ts`、`upstream.test.ts`、`apps/web/test/sse.test.ts`） |

- 门禁运行记录：`node scripts/gate.mjs` 全量 **PASS**（2026-12-28；运行记录 `.ai-eng/reports/gate-20261228T134925072Z.json`，9 阶段通过、lint 按配置显式 SKIP）；子项：单元 API 88 通过（17 文件）、Web 7 通过（2 文件）、集成 24 通过（auth 10 + chat 9 + startup 5）、E2E 1 套通过（J-001/J-002/J-003）。开发过程说明：本批全量门禁前三次未通过——第 1 次 E2E 阶段因本机命令沙箱对 Node 递归删除 `.next` 目录的拦截（safe-delete shim 报 `EISDIR`，环境问题、非断言失败）失败；第 2 次集成阶段因代码审查返修引入的 `close` 监听语义错误导致场景 6 中止用例超时失败；第 3 次仍是同一沙箱拦截。移出旧 `.next` 后第 4 次整轮通过。
- 测试环境要求：集成/E2E 需 PostgreSQL 16+，测试库 `TEST_DATABASE_URL` 默认 `postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test`；本次用临时容器提供，未改动默认开发库。CI（`.github/workflows/ci.yml`）在推送后执行全量门禁（GitHub Actions 结果待推送后回填，`待核验`）。
- 提交：`7a839a6`（实现、测试与文档；含需求说明书回填与决策台账）、`28d555f`（需求/代码审查返修、验证结果回填与审查记录）；收尾置 `done` 的文档提交信息同样含批次编号。
