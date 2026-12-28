# CR-20261228-model-env-drawer 大模型配置改用环境变量、对话界面改为右侧抽屉

状态：done
类型：CR
日期：2026-12-28
流程级别：A 级完整版（改外部接口、删数据表与迁移、改配置启动契约、跨 API/Web/文档）

## 背景与目标

- 要解决的问题：域二现行把模型配置存在数据库（每空间一份、`/model` 页面填写、API Key 加密入库），对单用户自托管而言多了一层页面、接口、加密主密钥与数据表；同时对话是独立页面，使用时要离开首页。
- 目标结果：
  1. 大模型相关配置（Base URL、API Key、模型名）全部写入 API 配置文件 `apps/api/.env`，由部署者维护；移除 `/model` 页面、模型配置接口与 `ModelConfig` 表，API Key 不再入库、也不再需要加密主密钥。
  2. 对话界面改为全局右侧抽屉：首页顶栏与首页入口点击后在当前页右侧滑出，保留 `/chat` 直达并自动展开抽屉。

## 口径与依据

- 新决策：D-031（模型配置改为 API 环境变量，替代 D-022、D-024、D-029；D-005 的自填形态被其替换）、D-032（对话界面改为右侧抽屉，替代 D-030 的页面形态）。
- 用户确认：2026-12-28 用户提出「大模型相关配置全部写入到配置文件中」「对话页面放在右侧 抽屉或弹出方式展示」，并在 4 个选项中确认：纯配置文件并移除 `/model`；载体为 `apps/api/.env` 环境变量；全局抽屉并保留 `/chat` 直达；宽抽屉含会话列表。
- 实现期间追加（2026-12-28，用户原话）：「直接在右侧加一个按钮 点击弹出」「按钮需要精致一些」：首页右侧固定悬浮「对话中心」按钮（点击打开同一抽屉），视觉沿用「08 夜读」体系（细边胶囊 + 夜航紫微光、图标圆珠、竖排文字、hover 上浮与焦点环、窄屏收窄、抽屉打开时隐藏）；顶栏按钮与 01 卡片入口保留。
- 保留口径：D-023（SSE）、D-025（消息落库与并发锁）、D-026（标题规则）、D-027（删除策略，其中「删除模型配置」子句随本变更失效）、D-028（全量历史上下文）不变；D-017 数据归属：`Conversation`、`Message` 仍必填 `workspaceId` 按空间隔离；`ModelConfig` 表移除。
- 涉及术语：模型服务配置、对话抽屉（以[术语表](../台账/术语表.md)为准，同步补定义）。

### 环境变量契约（`apps/api/.env`）

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `MODEL_BASE_URL` | 三项同时配置 | 去首尾空白后为 `http://` 或 `https://` 绝对 URL，可带路径前缀（如 `/v1`），末尾 `/` 归一化去除，不得含查询、hash、用户名口令；≤2048 字符 |
| `MODEL_API_KEY` | 三项同时配置 | 去首尾空白后 1–512 字符，不接受内部空白、控制字符与换行 |
| `MODEL_NAME` | 三项同时配置 | 去首尾空白后 1–128 字符，不接受控制字符 |

- 判定顺序：先看三项是否「全缺失或全为空白（`KEY=` 或仅空白视为空）」→ 全空为未配置；否则先查三项是否齐全（缺失项按 `MODEL_BASE_URL` → `MODEL_API_KEY` → `MODEL_NAME` 报第一个缺失变量名，不列出已填值），再按同样顺序做格式校验（报第一个非法变量名，不回显取值）。
- 三项全空 → 视为未配置：API 正常启动；`GET /api/chat/status` 返回 `{ "modelConfigured": false }`；发送消息返回 400 `MODEL_NOT_CONFIGURED`，不落库、不调用上游。
- 任一项非空而三项不齐或任一项格式非法 → 启动失败（`ConfigError`，进程非零退出），错误只提变量名，不回显取值。
- `MODEL_KEY_ENCRYPTION_KEY` 不再读取：`.env` 中缺失、残留旧值或非法均不影响启动；`MODEL_CONFIG_UNREADABLE` 错误码与相关提示移除。
- 模型配置为 API 进程级全局一份（单用户自托管），不按空间区分；API Key 仅存在于环境变量与进程内存，不写库、不写日志、不由任何接口返回（不提供掩码或测试连接接口）；改配置需重启 API。

### 接口契约变更

| 接口 | 变更 | 说明 |
| --- | --- | --- |
| `GET /api/chat/status` | 新增 | 需登录；200 `{ "modelConfigured": boolean }`；不含 baseUrl、模型名、Key 等配置值 |
| `GET/PUT/DELETE /api/model-config`、`POST /api/model-config/test` | 移除 | 路由不再存在（404）；错误码保留 `MODEL_NOT_CONFIGURED`，移除 `MODEL_CONFIG_UNREADABLE` |
| `GET/POST/PATCH/DELETE /api/conversations*`、`POST /api/conversations/:id/messages` | 不变 | 流式事件 `delta`/`done`/`error`、状态码、校验顺序（消息校验 → 模型配置 → 会话归属 → 并发锁）不变；仅 `MODEL_CONFIG_UNREADABLE` 不再出现 |
| `GET /api/health`、认证与空间接口 | 不变 | — |

### 前端形态

- 首页 `/`：右侧固定悬浮「对话中心」按钮（`aria-haspopup="dialog"`、`aria-expanded`、`aria-controls="chat-drawer"`、`aria-label="打开对话中心"`，抽屉打开时隐藏）与顶栏「对话中心」按钮、首页「01 对话中心」卡片均可打开右侧抽屉；移除「模型配置」顶栏链接与「02 模型配置」卡片，其余卡片顺排为 `01 对话中心 / 02 个人空间 / 03 账号`。
- 右侧抽屉：固定贴右、宽 `min(760px, 100vw)`、满高；半透明遮罩；`role="dialog"` + `aria-modal="true"` + `aria-labelledby` 指向当前会话标题（`#chat-drawer-conv-title`，无会话时指向抽屉标题 `#chat-drawer-title`「对话中心」）；关闭按钮带可读名称（`aria-label="关闭对话"`）；遮罩 `aria-hidden="true"`；容器 `id="chat-drawer"`、`tabIndex={-1}`。
- 无障碍与交互：打开时把焦点移入抽屉关闭按钮（或对话框容器），文档级监听 Tab / Shift+Tab 使焦点在抽屉内可聚焦元素间循环（焦点圈闭），`focusin` 兜底把落到抽屉外的焦点拉回；关闭后焦点回到触发元素（`/chat` 直达无触发元素时回退顶栏「对话中心」按钮）；支持关闭按钮、Esc、点击遮罩关闭；打开时锁定背景滚动，关闭后恢复；宽 ≤820px 时占满全宽。
- 数据加载与 URL：
  - 首页 `/` 默认抽屉关闭且 SSR 不预取会话；点击打开后客户端 `GET /api/conversations` 加载会话列表（加载中显示占位，失败显示错误与「重试」），默认选中最近会话并 `GET /api/conversations/:id` 拉详情；首页内打开/切换/新建会话不改 URL；关闭后仍为 `/`，刷新后回到关闭态；从 `/chat` 直达页关闭后再次打开时丢弃 SSR 快照，改为客户端重新拉取（避免显示旧数据）。
  - `/chat`（含 `?c=<id>`）SSR 预取会话列表与目标会话详情并自动展开抽屉；`?c=` 不在当前空间会话列表（含不存在或他空间）时统一回退到最近会话，无会话则空态（详情请求失败时保留会话标题与空消息区，不追加错误）；在 `/chat` 内切换/新建会话用 `history.replaceState` 同步 `/chat?c=<id>`；在 `/chat` 关闭抽屉时 `replaceState('/')`；快速切换会话时以请求序号丢弃过期详情响应。
- 抽屉内保留原有全部对话能力与已修边界：会话列表（新建、选择、重命名、删除二次确认）、消息流式渲染与停止生成、输入（Enter 发送、Shift+Enter 换行、8000 计数、输入法组合期忽略回车）、错误码中文提示（`MODEL_NOT_CONFIGURED` 改为提示在 API 环境变量配置，移除 `MODEL_CONFIG_UNREADABLE` 映射与 `/model` 链接）；保留卸载中止、流无 `done`/`error` 截断时拉详情同步、双击发送锁、发送失败恢复输入；**生成中关闭抽屉（关闭按钮/Esc/遮罩）等同停止生成**：调用 abort 中止请求，后端按 D-025 保留已生成非空部分，重开抽屉时拉取最新详情恢复。
- 未配置模型（`modelConfigured=false`）：抽屉内显示提示「模型服务尚未配置：请在 API 环境变量中设置 MODEL_BASE_URL、MODEL_API_KEY、MODEL_NAME 后重启 API」，禁用输入与发送；`fetchChatStatus` 失败（非 2xx/网络异常）返回 `null`，按已配置渲染（不显示误导性未配置提示），发送时由后端返回 `MODEL_NOT_CONFIGURED` 再提示。
- `/chat` 路由保留直达：未登录 307 → `/login?redirect=%2Fchat`（不保留 `?c=`）；已登录渲染首页同一界面并自动展开抽屉。
- `/model` 页面移除（访问返回 404），首页与顶栏不再含 `/model` 链接。

### 数据模型、迁移与升级

- 删除 `ModelConfig` 模型与表：新增迁移目录 `20261228220000_drop_model_config`，SQL 为 `DROP TABLE IF EXISTS "ModelConfig";`（索引与外键随表删除）；`Conversation`、`Message` 结构与数据不变，历史会话保留。
- 迁移验证方法：空库 `prisma migrate deploy` 全量重放后断言 `ModelConfig` 表不存在、`Conversation`/`Message` 存在且两表 `workspaceId` NOT NULL 并有索引；已执行到 `20261228000000_chat_hub` 的旧库先插入会话与消息，再执行 `prisma migrate deploy`，断言 `ModelConfig` 被删除且原有会话/消息保留（实测时用临时库完成）。
- 升级步骤（写入 README/HELP 升级说明与排障）：旧模型配置页只显示 API Key 掩码、无法回看明文，升级前须向模型服务商重新获取（或确认）API Key；把原 Base URL、模型名与该 Key 写入 `apps/api/.env` 的 `MODEL_BASE_URL` / `MODEL_NAME` / `MODEL_API_KEY` 并确认无误；升级时备份数据库；执行 `prisma migrate deploy` 后旧 `ModelConfig` 表被删除且**不可回滚**（降级需自行重建旧表并重新填写配置），历史 `Conversation`/`Message` 不受影响。
- 数据归属回归：`Conversation`、`Message` 两表 `workspaceId` 仍为 NOT NULL 且有索引；跨空间访问仍一律 404 `NOT_FOUND`。

## 范围

- 做：
  - API：配置解析与启动校验、移除模型配置模块/接口/表/错误码、新增 `GET /api/chat/status`、聊天服务改读进程配置。
  - Web：首页视图与右侧抽屉、首页右侧悬浮「对话中心」按钮（精致样式）、`/chat` 直达自动展开、移除 `/model` 与模型配置组件、样式与无障碍、错误文案更新。
  - 测试：单元/启动/集成/E2E 同步（`apps/api` 测试脚本清理 `dist-test`，避免已删测试的旧编译产物计入）；文档口径扫描规则补充。
  - 文档：决策台账、术语表、技术现状、旅程地图、README/HELP 中英、`.env.example`、交付索引与本记录。
- 不做：不改 SSE 协议、消息落库与并发锁、标题规则、上下文范围；不保留模型配置的数据库覆盖或只读接口；不提供多模型切换或运行时重载配置（改 env 需重启 API）；不改认证、空间接口与视觉体系。

## 验收场景

- [x] 场景 1（未配置）：`MODEL_*` 三项全空（缺失或空串）时 `loadConfig` 通过、API 正常启动（进程级等待 `/api/health` 通过非超时）；`GET /api/chat/status` 返回 `{ modelConfigured: false }`；发送消息返回 400 `MODEL_NOT_CONFIGURED`，不落库、不调用上游。
- [x] 场景 2（部分配置）：仅配置 `MODEL_BASE_URL` 或任一项缺失/为空白 → 启动失败（`ConfigError`/进程非零退出），错误提示第一个缺失变量名，不回显已填值。
- [x] 场景 3（非法格式）：非法 baseUrl（非 http(s)、含查询/hash/凭据、超长）、空/超长/含内部空白或控制符的 apiKey、空/超长/含控制符的 model → 启动失败且不回显取值；合法但带首尾空白/末尾多斜杠的值按契约规范化。
- [x] 场景 4（已配置对话）：三项齐全合法启动成功，`GET /api/chat/status` 需登录（未登录 401）且返回 `{ modelConfigured: true }`；发送消息按 env 的 baseUrl/apiKey/model 调用上游（Bearer、`{baseUrl}/chat/completions`、`stream:true`），SSE 成功并落库。
- [x] 场景 5（旧接口与主密钥移除）：`/api/model-config`、`/api/model-config/test` 路由不存在（404）；`MODEL_KEY_ENCRYPTION_KEY` 缺失、非法、残留合法旧值均不影响启动；响应与错误码中不再出现 `MODEL_CONFIG_UNREADABLE`。
- [x] 场景 6（迁移与数据保留）：空库全量重放后 `ModelConfig` 不存在、`Conversation`/`Message` 存在且两表 `workspaceId` 均 NOT NULL；旧库（应用至 `chat_hub` 并含会话/消息数据）执行新迁移后表被删除且原有数据保留；越权隔离回归通过。
- [x] 场景 7（悬浮按钮、抽屉入口、关闭与无障碍）：首页 SSR 含右侧悬浮「对话中心」按钮（`class="chat-fab"`、`aria-label="打开对话中心"`、`aria-expanded="false"`、`aria-haspopup="dialog"`）与顶栏按钮且不渲染抽屉内容（默认关闭），也不含会话相关请求；悬浮按钮、顶栏与 01 卡片均可打开抽屉；Esc、遮罩、关闭按钮可关闭；打开时锁滚动、关闭恢复；`role="dialog"`、`aria-modal="true"`、`aria-labelledby` 指向当前会话标题（无会话时指向「对话中心」）、关闭按钮可读名称、遮罩 `aria-hidden="true"`；抽屉打开时悬浮按钮隐藏；焦点移入并在抽屉内循环（文档级 Tab 监听 + `focusin` 兜底）、关闭后归还（`/chat` 无触发元素时回退顶栏按钮）（浏览器交互未用真实浏览器驱动时以代码核对 + SSR 断言说明）。
- [x] 场景 8（直达与会话同步）：未登录访问 `/chat` 或 `/chat?c=x` → 307 `/login?redirect=%2Fchat`；已登录 `/chat?c=<本空间会话>` SSR 自动展开抽屉且含该会话消息与自动标题；`?c=` 为不存在或他空间会话 id 时回退最近会话；`/chat` 内切换/新建同步 URL，关闭抽屉 `replaceState('/')`；无会话时显示空态。
- [x] 场景 9（未配置模型的前端提示）：`modelConfigured=false` 时 SSR/抽屉显示配置提示、输入与发送禁用；`fetchChatStatus` 失败时按已配置渲染不显示未配置提示（`文档核对` 或实测）；页面 HTML 不出现 API Key 明文。
- [x] 场景 10（`/model` 移除）：`/model` 返回 404，首页与顶栏、抽屉内不再含 `/model` 链接与 `MODEL_CONFIG_UNREADABLE` 文案。
- [x] 场景 11（抽屉行为保留）：生成中关闭抽屉（按钮/Esc/遮罩）会中止请求，后端保留已生成非空部分，重开抽屉拉取最新详情恢复；卸载中止、截断同步、双击锁、发送失败恢复输入与旧版一致（代码核对 + 接口层覆盖）。
- [x] 场景 12（回归与 E2E）：认证、空间接口、会话/消息接口、SSE 经 Next rewrite 透传、日志不出现 API Key；E2E 改为先起替身上游再以 `MODEL_*` 启动 API，覆盖登录、首页入口与 `/chat` 抽屉、发送流式消息（SSE）、`/model` 404、未配置提示（同端口切换为 `MODEL_*` 空串的 API 后登录访问 `/chat` 断言提示与禁用输入）。
- [x] 场景 13（文档与门禁）：决策台账 D-031/D-032 与替代关系、术语表、技术现状（第一阶段范围、总览-目录/模块、运行与部署、域二、已知缺口）、旅程地图 J-002~J-004、README/HELP 中英（能力、配置、使用、变量表、接口/错误码、排障、升级步骤、测试计数、目录、关联文档）、`.env.example`、交付索引同步；`scripts/doc-policy.json` 新增旧口径扫描规则（`MODEL_KEY_ENCRYPTION_KEY` / `MODEL_CONFIG_UNREADABLE` / `/api/model-config` / `/model`）；快速门禁 PASS，定向集成（startup/auth/chat）与 E2E 通过；全量门禁是否运行按用户明确说明（默认不跑，若用户确认则记录报告）。
- [x] 反向 / 边界：`MODEL_API_KEY` 首尾空白被去除但内部空白拒绝；`MODEL_*` 在 `.env` 写 `KEY=`（空串）等同未配置，进程级测试需显式传空串覆盖本机 `apps/api/.env`（踩坑 #7）；`/chat?c=` 他空间 id 不泄露会话内容；直接访问 `/chat` 无会话时显示空态；`GET /api/chat/status` 未登录 401。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| 模型配置落地形态 | 纯配置文件，移除 `/model` 页面与模型配置接口/表，Key 不再入库，加密主密钥不再需要 | 单用户自托管，减少页面、接口与密钥管理面 | 已确认：纯配置文件，移除 /model（2026-12-28） |
| 配置文件载体 | `apps/api/.env` 环境变量 `MODEL_BASE_URL` / `MODEL_API_KEY` / `MODEL_NAME` | 沿用 D-020 本地配置约定，不引入新依赖 | 已确认：apps/api/.env 环境变量（2026-12-28） |
| 对话入口与 `/chat` | 全局右侧抽屉，保留 `/chat` 直达自动展开 | 不离开当前页，兼容书签与登录回跳 | 已确认：全局抽屉，保留 /chat 直达（2026-12-28） |
| 抽屉内部布局 | 宽抽屉约 720–760px（窄屏全宽），含会话列表 + 消息区 + 输入，遮罩/Esc 关闭，锁滚动 | 保留会话管理全部能力 | 已确认：宽抽屉含会话列表（2026-12-28） |
| 右侧悬浮按钮（实现期间追加） | 首页右侧固定悬浮「对话中心」按钮，点击弹出抽屉；样式精致（夜读体系） | 用户 2026-12-28 提出「直接在右侧加一个按钮 点击弹出」「按钮需要精致一些」 | 已确认并按原话实现 |

## 实现与测试位置

- 代码：
  - API：`apps/api/src/config.ts`（移除主密钥解析，新增 `MODEL_*` 解析为 `modelSettings`）、`apps/api/src/chat/model-settings.ts`（格式校验，沿用原 input 规则并补控制字符校验）、`apps/api/src/chat/chat.service.ts`（改读进程配置，移除 `ModelConfigService`）、`apps/api/src/chat/chat.controller.ts`（新增 `GET /api/chat/status`）、`apps/api/src/errors.ts`（移除 `MODEL_CONFIG_UNREADABLE`）、`apps/api/src/app.module.ts`（移除模型配置控制器/服务）、删除 `apps/api/src/model-config/*`、`apps/api/prisma/schema.prisma` 删除 `ModelConfig` 与关系字段、新增迁移 `20261228220000_drop_model_config`。
  - Web：删除 `apps/web/src/app/model/*`、`apps/web/src/app/chat/ChatClient.tsx`；新增 `apps/web/src/app/HomeView.tsx`（首页与 `/chat` 共用视图，含顶栏、右侧悬浮按钮、首页三格与抽屉开关、关闭后弃用 SSR 快照、焦点归还）、`apps/web/src/app/chat/ChatDrawer.tsx`（抽屉、文档级焦点圈闭、详情请求序号、动态 `aria-labelledby`）、`apps/web/src/app/page.tsx`、`apps/web/src/app/chat/page.tsx`、`apps/web/src/lib/server-api.ts`（移除模型配置读取，新增 `fetchChatStatus` 返回 `boolean | null`）、`apps/web/src/app/globals.css`（抽屉、悬浮按钮与响应式样式）。
  - 配置模板与脚本：`apps/api/.env.example`（移除 `MODEL_KEY_ENCRYPTION_KEY`，新增 `MODEL_BASE_URL`/`MODEL_API_KEY`/`MODEL_NAME` 与说明）；`apps/api/package.json`（`test:unit` / `test:integration` 先清理 `dist-test`）。
- 测试：
  - 单元：删除 `apps/api/test/unit/api-key-crypto.test.ts`、`model-config-input.test.ts`，新增 `model-settings.test.ts`（全空/部分/非法/规范化/优先级/不齐提示，6 项）；更新 `config.test.ts`、`auth-guard.test.ts`、`auth-service.test.ts`、`upstream.test.ts`；API 单元合计 86（16 文件）；`apps/web/test/sse.test.ts` 不变（Web 单元 7，2 文件）。
  - 启动与集成：`apps/api/test/integration/helpers.ts`（移除 `TEST_MODEL_KEY`，`DEFAULT_ENV` 不含 `MODEL_*`，支持通过 overrides 传三项）；`startup.integration.test.ts`（6 项：新增 `MODEL_*` 全空正常启动 + 旧主密钥残留不影响启动、部分/非法非零退出不回显，显式传空串覆盖本机 `.env` 踩坑 #7）；`chat.integration.test.ts`（7 项：env 驱动 + `/api/chat/status` + 旧接口 404 + 未配置场景 + 对话/并发/越权 + 迁移与两表归属）；`auth.integration.test.ts`（10 项）。
  - 端到端：`apps/web/test/e2e.mjs`（先起替身上游，再以 `MODEL_*` 启动 API；首页悬浮按钮与入口断言、`/chat` 抽屉 SSR 与 ARIA、`/model` 404、未登录 `/chat` 重定向、无模型 API 同端口切换后的未配置提示与禁用输入）。
- 文档更新：
  - 决策台账（D-031、D-032 新增；D-005 保留生效并注明自填形态被 D-031 替代；D-022、D-024、D-029、D-030 标已替代；D-027 模型配置删除子句失效标注）。
  - 术语表（更新「模型配置」「模型服务商」「AI 对话中心」定义/出处，新增「模型服务配置」「对话抽屉」）。
  - 技术现状（第一阶段范围 D-005 表述、总览-目录结构与模块、运行与部署 env 契约、域二实现/限制、已知缺口、质量门禁 E2E 描述）。
  - 旅程地图（J-002 配置模型服务改为对照环境变量配置，J-003/J-004 改为抽屉形态）。
  - README.md / README.en.md（快速开始配置步骤与 `MODEL_*`、升级提示）、HELP.md / HELP.en.md（§1 能力、§3.2/3.3 配置、§3.5 使用、§4.1 变量表、§5 接口/错误码/流式、§6 部署升级步骤、§7 测试计数、§8 排障、§9 目录、§10 关联文档）、`.env.example`、交付索引。
  - 检查策略：`scripts/doc-policy.json` 新增 pattern 拦截现行文档中的 `MODEL_KEY_ENCRYPTION_KEY`、`MODEL_CONFIG_UNREADABLE`、`/api/model-config`。

## 审查记录

- 需求审查：通过（2026-12-28，独立只读审查；P0 0、P1 1、P2 11、P3 4，均已在本记录中返修）：补升级步骤与不可回滚说明；统一 `/chat?c=` 回退最近会话规则；明确抽屉数据加载/URL 同步/焦点圈闭与无障碍；补充生成中关闭抽屉中止与前端边界保留清单；明确迁移验证方法（空库重放 + 旧库升级保留数据）；进程级测试处理踩坑 #7；E2E 未配置提示用同端口切换空 `MODEL_*` API 验证；补 doc-policy 扫描规则与完整文档清单；补控制字符/去空白/优先级边界与主密钥残留用例；修正 D-005/D-027 替代关系、文案残留与 `redirect` 笔误、`fetchChatStatus` 失败降级。
- 代码审查：独立只读审查三轮（2026-12-28，审查对象为工作区未提交改动，含追加的右侧悬浮按钮）：
  - 第 1 轮：结论阻断（P0 0、P1 1）。P1×1：`/chat` 关闭后重开沿用 SSR 旧快照（HomeView 关闭后弃用快照改为客户端拉取）；P2×5：焦点圈闭仅挂在 `<aside>`、快速切换会话 `loadDetail` 竞态、CR 状态仍为 confirmed、`dist-test` 残留已删测试产物致单元计数 94≠源码 86、升级说明误称旧页面可抄录 API Key 明文（实为掩码）；P3×4：`aria-labelledby` 未指向当前会话标题、E2E 未覆盖 ARIA/关闭按钮/遮罩、`/chat` 关闭后焦点无归还目标、列表有会话但详情为空显示矛盾空态。均已返修。
  - 第 2 轮复审：结论通过（P0 0、P1 0），剩 P2×2：重命名输入框 Esc 与 document 级监听冲突（同节点 `stopPropagation` 无效，改为 Esc 分支忽略 `.conv-rename` 内目标）、新建会话/删除当前会话未使在途详情作废（补 `detailSeqRef` 递增）。均已修复。
  - 第 3 轮只读复核：结论通过（P0 0、P1 0、P2 0），剩 P3×1：重命名保存/取消按钮上按 Esc 无效；已把 Esc 处理上移至 `.conv-rename` 表单，主会话复跑快速门禁与 E2E 通过。
- 未运行或跳过的检查及原因：全量门禁 `node scripts/gate.mjs` 按项目约定与用户本次未明确要求，默认不运行；lint 显式 SKIP（ESLint 尚未接入）；浏览器真实交互（按钮点击/焦点循环/流式渲染）未用真实浏览器驱动，为 HTTP 级 E2E + 代码核对。

## 验证结果

- 证据等级：`实测`（2026-12-28 本机，最终代码状态：API 单元 86/86（16 文件）、Web 单元 7/7（2 文件）与 typecheck、集成 23/23（auth 10 + chat 7 + startup 6，临时 PostgreSQL 16 容器）、Web E2E 1 套通过、快速门禁 PASS；旧库升级迁移实测；`文档核对`：浏览器真实交互未驱动，按代码核对并如实标注）。
- 迁移实测：临时容器 `omnilife-pg-test`（postgres:16-alpine）。空库全量重放后 `ModelConfig` 不存在、`Conversation`/`Message` 存在且 `workspaceId` NOT NULL；旧库 `omnilife_legacy` 先应用至 `20261228000000_chat_hub` 并插入 `ModelConfig` 1 行、`Conversation` 1 行、`Message` 1 行，再执行 `prisma migrate deploy`：迁移前 `ModelConfig` 存在且 1 行（会话 1/消息 1），迁移后 `ModelConfig` 表已删除、会话 1/消息 1 保留。
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：最终快速门禁 `.ai-eng/reports/gate-20261228T143633681Z.json`（PASS；文档口径 / Markdown 审批 / REQ 追溯 / 文档引用 / 踩坑台账 / 类型检查 / 单元测试通过，lint 显式 SKIP）；过程中复跑 `gate-20261228T141931970Z.json`、`gate-20261228T143005288Z.json`、`gate-20261228T143324842Z.json` 均 PASS。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：实现与文档 `cb5e1fb`（提交信息含编号）；本记录置 done 的提交为其后续 docs 提交。
