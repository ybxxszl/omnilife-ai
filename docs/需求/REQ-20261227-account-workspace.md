# REQ-20261227-account-workspace 账号与个人空间（第一阶段域一）

状态：done
类型：REQ
日期：2026-12-27
流程级别：A 级完整版（用户确认 2026-12-27）

## 背景与目标

- 要解决的问题：第一阶段（D-004）确定两个能力域，「账号与个人空间」是域二「AI 对话中心」的鉴权与数据归属地基；当前仓库尚无任何业务包与认证能力。
- 目标结果：单用户自托管（D-006）环境下，部署者可完成管理员初始化与登录，Web 与 API 具备统一的登录态校验，所有业务数据明确归属唯一「个人空间」，未登录访问受保护接口被拒绝。

## 范围

- 做：
  - 首个工程骨架落地：`apps/api`（NestJS + Prisma + PostgreSQL）、`apps/web`（Next.js），按预设 nestjs-prisma-next（D-002、D-010）。
  - 管理员初始化（方式见 D-007、D-011）。
  - 登录 / 登出、会话凭据签发与失效（方案见 D-008、D-012、D-013）。
  - 统一鉴权守卫：全局默认拒绝 + 显式公开白名单；受保护接口未登录返回 401（D-016）。
  - 数据归属约定：`Workspace` / `User` / `AuthSession` 的 Prisma 模型与迁移，为域二预留归属字段约定（D-017）。
  - 登录页面、个人空间首页与退出登录（前端）。
  - 密码存储、登录失败节流与防账号枚举、Origin 校验（D-014、D-015、D-016、D-018、D-019）。
  - 最小占位受保护路由 `GET /api/workspace/summary`（返回 `{ workspace }`），仅供路由级鉴权验收，不承载业务；属临时占位，域二不得复用该路径。
- 不做：公开注册、多用户/多租户、第三方 OAuth、找回密码/改密/邮件验证、RBAC 多角色与用户管理后台；域二对话功能本身；Dockerfile 与编排文件（后续部署批次补齐，本批次只保证环境变量契约与启动行为可在容器中运行）。

## 口径与依据

- 业务规则：D-004（第一阶段范围与能力域）、D-002（技术栈预设）、D-006（单用户自托管，部署者即唯一用户，不开放公开注册）；D-005 模型接入不涉及本批次。
- 已确认口径（2026-12-27 两次确认，均按默认建议）：D-007 ~ D-010（管理员凭据由环境变量初始化、会话凭据为 DB 会话表 + HttpOnly Cookie、纳入基础登录失败节流、首个工程骨架随本批次落地）；D-011 ~ D-017（初始化幂等、会话生命周期、Cookie/令牌安全、密码存储、节流与防枚举、白名单与 CSRF、归属与骨架验收）。
- 第 2 轮需求审查后的实现细化（同属上述已确认口径）：D-018（Origin 校验以 `APP_ORIGIN` 为基准）、D-019（节流计数边界与来源 IP 解析规则）。
- 涉及术语：以[术语表](../治理/术语表.md)为准——个人空间、账号与个人空间、登录会话（auth session）、交付批次。

## 验收场景

- [x] 场景 1（初始化）：空库且 `ADMIN_USERNAME` / `ADMIN_PASSWORD`、`DATABASE_URL`、`APP_ORIGIN` 齐全且合法，首次启动 → 创建唯一 `Workspace(id="personal")` 与唯一 `User` 并关联；可用该凭据登录进入个人空间。
- [x] 场景 2（初始化幂等与失败）：未初始化且缺管理员环境变量或密码不合法 → 进程非零退出并给出明确提示且不回显密码值；已初始化后再启动或修改环境变量 → 正常启动、不覆盖已存在密码、已有会话仍有效；并发启动仅生效一次（唯一约束冲突按已初始化继续启动，其它错误不吞）。
- [x] 场景 3（登录成功）：正确凭据 `POST /api/auth/login` → 200 返回 `user` 与 `workspace`；`Set-Cookie` 含 `HttpOnly`、`SameSite=Lax`、`Path=/`、`Max-Age=604800` 与 `Secure`（按 `COOKIE_SECURE`）；响应体不含密码哈希与令牌明文；DB 会话表仅存令牌的 SHA-256 哈希。经 `apps/web` 同源 rewrite 发起的登录（`Origin` 为 `APP_ORIGIN`、代理转发后 `Host` 不同于站点源）也通过 Origin 校验并登录成功（`实测`：E2E 经 rewrite 登录返回 200，见验证结果）。
- [x] 场景 4（登录失败与防枚举）：错误密码与不存在的用户名 → 相同 401 响应体（`INVALID_CREDENTIALS`），不泄露账号是否存在；未知账号同样执行一次假哈希校验（单元测试以 spy/替身断言「校验调用次数与参数同真实哈希一致」，不依赖统计时延断言；可选时延统计用例不作为阻断条件）；DB 无新增会话，日志无密码明文。
- [x] 场景 5（鉴权守卫）：未登录 / 伪造 / 过期 Cookie 访问任一受保护接口（路由级用例覆盖 `GET /api/auth/me` 与 `GET /api/workspace/summary`）→ 401 `UNAUTHENTICATED` 且不返回业务数据；公开白名单仅 `POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/health` 三个。
- [x] 场景 6（登出）：登录后 `POST /api/auth/logout` → 204 且 `Set-Cookie` 以与签发同名同属性的选项（`Path=/`、`SameSite=Lax`、`HttpOnly`、`Secure` 按配置）清除 Cookie（`Max-Age=0`）；旧 Cookie 再访问受保护接口 → 401；重复登出与未登录登出仍返回 204（幂等）。
- [x] 场景 7（会话过期与续期）：空闲超过 24 小时或登录超过绝对 7 天 → 401 并清 Cookie；活跃访问仅当距上次写库超过 5 分钟才更新 `lastActiveAt`（窗口内多次请求只写一次）；登录成功时清理该用户已过期会话记录。
- [x] 场景 8（节流）：同一来源在窗口内连续失败：第 1–10 次（`LOGIN_RATE_LIMIT_MAX`）均返回 401；计数达到上限后该窗口内后续请求（无论账密正确与否）直接 429 `TOO_MANY_ATTEMPTS` + `Retry-After: ceil(剩余秒数)`（最小 1）；窗口自该来源窗口内首次登录尝试（预占名额）起算（无并发时即首次失败时刻），过期后计数清零；成功登录清零计数与窗口；计数不区分账号是否存在；阈值由环境变量可配。
- [x] 场景 9（输入边界）：初始化时用户名 1–64 字符（去首尾空白后非空、禁控制字符）、密码 8–128 字符且不得全空白；登录请求用户名 1–64、密码 1–128 且非空，用户名同样去首尾空白后比对；缺字段/类型错误/超长 → 400 `VALIDATION_ERROR`（先于节流与账密校验）；不泄露账号信息。
- [x] 场景 10（Origin / CSRF）：`POST/PUT/PATCH/DELETE` 携带 `Origin` 且规范化后不等于 `APP_ORIGIN` → 403 `FORBIDDEN_ORIGIN`；`Origin` 等于 `APP_ORIGIN`（即使 `Host` 与站点源不同，代理场景）或缺失 `Origin`（非浏览器请求）→ 放行；登出仅接受 POST（GET 不生效，返回 404/405）。
- [x] 场景 11（数据归属）：首次初始化后恰有 1 个 `Workspace` + 1 个 `User` 且关联（迁移本身只建表，不插数据）；系统无创建第二用户/空间的 API 或页面入口；`GET /api/auth/me` 返回当前 `workspace`；域二表归属约定（必填 `workspaceId` 外键）写入技术现状。
- [x] 场景 12（迁移与骨架）：空库执行 `prisma migrate deploy` 成功（表已建、数据为空）且可重复执行（第二次 no-op）；不使用 `db push`；`pnpm build`、`pnpm typecheck`、`pnpm test:unit` 输出含实际包名（证明非空跑，见问题与规避 #2）；API 启动后 `GET /api/health` 返回 200。
- [x] 场景 13（前端）：未登录访问 `/` → 重定向 `/login?redirect=%2F`（保留目标）；登录成功回跳原目标，`redirect` 仅接受站内相对路径（`//`、`/\`、反斜杠、控制字符或解析后 origin 非 `APP_ORIGIN` 一律拒绝，回退 `/`）；首页展示当前用户名与个人空间名称并可退出登录；页面 HTML/URL 中不出现密码或会话令牌。
- [x] 越权 / 隔离：单用户下无跨账号路径；全局默认拒绝 + 白名单装饰器机制，路由级用例验证未加公开标记的新路由默认被 401 拦截；伪造 `Origin` 的跨站请求被 403 拦截。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| 1. 管理员初始凭据如何产生？ | 首次启动从环境变量读取管理员账号与初始密码创建；未提供时拒绝启动并给出明确提示 | D-006 单用户自托管 + Docker 单机；避免默认弱密码 | 已确认：按默认建议（2026-12-27，D-007） |
| 2. 会话凭据方案与登出失效 | 服务端会话表（DB 存会话记录）+ HttpOnly / SameSite=Lax Cookie 承载随机会话令牌；登出删除会话记录，旧凭据立即失效 | 需要「登出后旧凭据失效」的确定性；单用户场景存储成本可忽略 | 已确认：按默认建议（2026-12-27，D-008） |
| 3. 是否纳入登录失败节流 | 纳入基础节流（同一来源+账号的短窗口失败次数限制），具体阈值随实现给出 | 登录入口暴露在自托管公网时防暴力尝试；实现成本低 | 已确认：按默认建议（2026-12-27，D-009；计数口径后被 D-015/D-019 细化） |
| 4. 首个工程骨架是否在本批次一并落地 | 是，本批次建立 `apps/api`、`apps/web` 与 Prisma 初始迁移，作为域二地基 | 无业务包时门禁为空跑（问题与规避 #2），且认证需要可运行载体 | 已确认：按默认建议（2026-12-27，D-010） |
| 5. 管理员初始化触发与幂等语义（第 1 轮需求审查 P1） | 仅启动时自动初始化，无独立初始化入口：未初始化且环境变量齐全→创建管理员；未初始化且缺环境变量→非零退出并明确提示（不回显密码）；已初始化→正常启动、不覆盖密码与会话；并发初始化由唯一约束保证仅生效一次 | 避免「重复初始化被拒绝」与自动初始化语义矛盾；单用户自托管启动即生效 | 已确认：按默认建议（2026-12-27，D-011） |
| 6. 登录会话生命周期（第 1 轮需求审查 P1） | 绝对过期 7 天 + 空闲超时 24 小时 + 滑动续期（续期写库按 5 分钟节流）；过期返回 401 并清 Cookie；单用户允许并发多会话，不设上限 | 让「凭据失效」可判定；单用户场景安全与体验平衡 | 已确认：按默认建议（2026-12-27，D-012） |
| 7. Cookie 属性与令牌存储（第 1 轮需求审查 P1） | 生产（HTTPS）下 Secure 必填，本地 http 开发可显式关闭；HttpOnly、SameSite=Lax、Path=/；登出以 Set-Cookie 立即清除；令牌 ≥256bit 随机，DB 仅存 SHA-256 哈希，不落明文、不写日志 | 防 XSS 读取与令牌泄露；DB 泄露不可直接冒用 | 已确认：按默认建议（2026-12-27，D-013） |
| 8. 管理员密码存储与强度（第 1 轮需求审查 P1） | 加盐慢哈希（bcrypt cost≥12 或 argon2id，具体选型随实现）；DB 不存明文、日志不记密码；密码长度 8–128 且不得全空白；初始密码仅首次初始化消费一次，改环境变量不覆盖已存在密码 | 密码属敏感信息；与「初始密码只用于初始化」一致 | 已确认：按默认建议（2026-12-27，D-014） |
| 9. 登录失败节流与防账号枚举（第 1 轮需求审查 P1） | 按来源统一计数、不区分账号是否存在，成功登录清零；未知账号同样执行假哈希比对并返回统一失败体与状态码、保证时延一致；超限返回 429 + Retry-After（默认 10 次/15 分钟，可配置）；来源取直连 IP，仅当显式配置可信代理时才读 X-Forwarded-For | 与场景 3「不泄露账号是否存在」自洽；防暴力尝试 | 已确认：按默认建议（2026-12-27，D-015） |
| 10. 接口白名单与 CSRF 边界（第 1 轮需求审查 P2） | 公开接口仅登录、登出、健康检查，其余默认要求登录；状态变更类接口校验 Origin；登出仅 POST 且幂等；401/失败响应体固定，不含堆栈或内部细节 | 默认拒绝 + 最小公开面；防跨站请求 | 已确认：按默认建议（2026-12-27，D-016） |
| 11. 个人空间归属与骨架验收（第 1 轮需求审查 P1/P2） | 首次初始化后恰有 1 个 workspace + 1 个 user 且关联，单用户/单空间由约束保证且无创建入口；域二数据表以必填外键归属 workspace（删除策略域二定）；骨架验收含空库 `prisma migrate deploy` 可重复执行（不用 db push）与构建/typecheck 实跑，门禁输出须含包名证明非空跑 | 覆盖核心范围项「数据归属」；防止问题与规避 #2 空跑误报复发 | 已确认：按默认建议（2026-12-27，D-017） |

## 设计（A 级完整版）

### 1. 工程结构与运行边界

- 单仓 pnpm workspace，本批次创建两个包：
  - `apps/api`：NestJS + Prisma（PostgreSQL），监听 `API_PORT`（默认 `3001`），API 统一挂在 `/api` 前缀。
  - `apps/web`：Next.js App Router；通过 `next.config` 的 rewrites 将 `/api/:path*` 代理到 `${API_INTERNAL_URL}/api/:path*`，浏览器视角同源（Cookie 不跨域）。rewrite 代理会改写转发请求的 `Host`（`实测`：Next 15.5.31 源码 `proxy-request.js` 使用 `changeOrigin: true`，E2E 经 rewrite 登录/登出通过，见实现记录），因此 CSRF 校验不依赖 `Host`，改以 `APP_ORIGIN` 为准（D-018）。
- 本批次不建 `packages/*`（当前无共享代码，避免空包）；每个包在 `package.json` 提供 `build`、`typecheck`、`test:unit` 脚本，保证根 workspace 递归命令输出真实包名。
- 本批次不交付 Dockerfile / compose；环境变量契约与启动行为（初始化失败非零退出）按容器运行方式设计，部署文件由后续部署批次补齐。

### 2. 数据模型（Prisma）与迁移

| 模型 | 字段与约束 | 说明 |
| --- | --- | --- |
| `Workspace` | `id String @id`（固定值 `"personal"`）、`name String @default("个人空间")`、`createdAt DateTime @default(now())` | 主键固定值保证全库最多 1 个空间；无创建 API |
| `User` | `id String @id @default(uuid())`、`workspaceId String @unique`、`username String @unique`、`passwordHash String`、`createdAt`、`updatedAt` | `workspaceId @unique` 保证单空间仅 1 个用户；外键指向 `Workspace` |
| `AuthSession` | `id String @id @default(uuid())`、`userId String`、`tokenHash String @unique`、`createdAt DateTime @default(now())`、`lastActiveAt DateTime @default(now())`、`expiresAt DateTime` | `tokenHash` 存令牌 SHA-256 十六进制；`expiresAt` 为绝对过期（创建时 `now + 7d`）；外键指向 `User`，`userId` 建索引 |

- 迁移：使用 Prisma Migrate 生成版本化迁移 SQL 并入库；迁移只创建表结构，不插入业务数据（初始 `Workspace` + `User` 由首次启动初始化创建，见 D-011）。部署与验收统一 `prisma migrate deploy`（可重复执行，第二次 no-op），禁止以 `db push` 代替。
- 回滚：首批无历史数据，回滚方式为清空/重建空库后重新 `migrate deploy`；不提供 down 脚本（Prisma 默认，已在验收中写清）。
- 过期登录会话：登录成功时惰性删除该用户 `expiresAt < now` 的会话记录；并发多会话不设上限（D-012）。
- 域二归属约定：后续业务表必须含 `workspaceId String` 必填外键指向 `Workspace.id` 并建索引；删除策略留待域二需求确定（本批次不预设级联）。

### 3. 环境变量清单

API：

| 变量 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- |
| `DATABASE_URL` | 是 | — | PostgreSQL 连接串；缺失或启动时连不上时启动失败 |
| `APP_ORIGIN` | 是 | — | 外部访问 Web 的站点源（如 `http://localhost:3000`、`https://life.example.com`），只允许 `http(s)://host[:port]`，不含路径（仅 `/` 可接受）、查询或 hash；用于 Origin 校验（D-018）与前端回跳基准；缺失或格式非法时启动失败 |
| `ADMIN_USERNAME` | 首次启动是 | — | 初始管理员用户名；已初始化后修改不生效 |
| `ADMIN_PASSWORD` | 首次启动是 | — | 初始管理员密码；仅初始化消费一次，不回显、不写日志 |
| `API_PORT` | 否 | `3001` | API 监听端口（正整数） |
| `COOKIE_SECURE` | 否 | `true` | 仅接受 `true`/`false`；true 时会话 Cookie 带 `Secure`；仅本地 http 开发可显式设为 `false` |
| `TRUST_PROXY` | 否 | `false` | 仅接受 `true`/`false`；true 时采信 `X-Forwarded-For`（取最右项，见 §5 节流）；默认只取直连 IP |
| `LOGIN_RATE_LIMIT_MAX` | 否 | `10` | 登录失败节流窗口内最大失败次数（正整数） |
| `LOGIN_RATE_LIMIT_WINDOW_SEC` | 否 | `900` | 节流窗口秒数（正整数） |

Web：

| 变量 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- |
| `API_INTERNAL_URL` | 否 | `http://127.0.0.1:3001` | rewrite 代理的 API 内网地址（构建/启动时读取，容器内指向 API 服务） |
| `APP_ORIGIN` | 是 | — | 与 API 同值的外部站点源；用于前端 `redirect` 校验与页面跳转基准；缺失时 Web 表单回跳校验按拒绝处理并记录启动警告（`实测`：Web 在运行期读取 `process.env.APP_ORIGIN`，见 `apps/web/src/app/login/page.tsx`） |
| `PORT` | 否 | `3000` | Next.js 监听端口（Next 约定） |

- 启动校验：始终必填的变量（`DATABASE_URL`、`APP_ORIGIN`）缺失或格式非法、布尔变量取值非 `true`/`false`、整数变量非正整数 → API 启动失败并说明具体变量名（不输出敏感值）；`ADMIN_USERNAME`/`ADMIN_PASSWORD` 仅在未初始化时必填，已初始化后缺失不阻止启动（§5）。
- 会话常量（不暴露为环境变量）：绝对过期 7 天、空闲超时 24 小时、`lastActiveAt` 续期写库节流 5 分钟。

### 4. API 路由契约与错误码

统一响应：成功返回 JSON；失败返回 `{ "code": "...", "message": "..." }`，不返回堆栈、SQL 或内部字段。

| 方法与路径 | 鉴权 | 请求 | 成功响应 | 失败响应 |
| --- | --- | --- | --- | --- |
| `POST /api/auth/login` | 公开 | `{ username, password }` | `200 { user: { id, username }, workspace: { id, name } }` + `Set-Cookie: omnilife_session=...` | `400 VALIDATION_ERROR`；`401 INVALID_CREDENTIALS`；`403 FORBIDDEN_ORIGIN`；`429 TOO_MANY_ATTEMPTS` + `Retry-After` |
| `POST /api/auth/logout` | 公开（幂等） | 无 | `204` + 清除 Cookie | `403 FORBIDDEN_ORIGIN` |
| `GET /api/auth/me` | 需登录 | 无 | `200 { user: { id, username }, workspace: { id, name } }` | `401 UNAUTHENTICATED` |
| `GET /api/workspace/summary` | 需登录（占位） | 无 | `200 { workspace: { id, name } }` | `401 UNAUTHENTICATED` |
| `GET /api/health` | 公开 | 无 | `200 { status: "ok" }` | — |

- 公开白名单仅上表三个公开路由（`@Public()` 显式标注）：`POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/health`；其余所有 `/api` 路由由全局守卫默认要求登录，新增路由未标 `@Public()` 即 401。
- `GET /api/workspace/summary` 为占位受保护路由，仅用于证明默认拒绝机制在真实路由上生效；不承载业务，域二不得复用该路径。

错误码表：

| HTTP | code | 触发场景 |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | 请求体缺字段、类型错误、超长或非法字符 |
| 401 | `INVALID_CREDENTIALS` | 登录账密不匹配（含不存在的用户名，响应体与状态码完全一致） |
| 401 | `UNAUTHENTICATED` | 未登录、Cookie 缺失/伪造、会话登出、空闲或绝对过期 |
| 403 | `FORBIDDEN_ORIGIN` | 状态变更请求携带的 `Origin` 规范化后不等于 `APP_ORIGIN` |
| 429 | `TOO_MANY_ATTEMPTS` | 登录失败节流超限，附 `Retry-After`（秒） |
| 500 | `INTERNAL_ERROR` | 未预期异常统一兜底，不含内部细节 |

### 5. 鉴权、会话与安全实现要点

- **启动初始化**（D-007、D-011）：先加载并校验环境变量（`DATABASE_URL`、`APP_ORIGIN`、端口/布尔/正整数取值，非法即说明变量名并 `process.exit(1)`，不输出敏感值）→ 连接数据库查询 `User` → 无用户时校验 `ADMIN_USERNAME`（1–64 字符、去首尾空白后非空、无控制字符）与 `ADMIN_PASSWORD`（8–128 字符、非全空白），任一不满足 → 打印明确原因（不含密码值）并 `process.exit(1)`；满足则在事务中创建 `Workspace("personal")` 与 `User`（用户名去首尾空白后存储）。已存在用户 → 正常启动，忽略环境变量中的账号密码，不覆盖既有密码与会话。并发启动只捕获唯一约束冲突（Prisma `P2002`，`Workspace.id` / `User.workspaceId` / `User.username`）并重新查询确认后按已初始化继续启动；其它数据库错误不得吞掉，按启动失败处理。
- **密码哈希**（D-014）：固定单一算法，不在运行时降级、不做双格式校验；实现期在 `argon2id` 与 `bcrypt`（cost ≥ 12）中选定一个并写入技术现状（若 `argon2` 原生依赖在本机/CI 不可用则选 `bcrypt` 并记录问题与规避）；校验使用所选库的格式自校验。初始化与登录均不打印、不记录密码明文。
- **登录流程**（D-008、D-013、D-015）：先做请求体格式校验（用户名 1–64、密码 1–128，用户名去首尾空白；非法先返回 400）→ 取来源 IP 查节流（已达上限直接 429，先于账密校验）→ 按去首尾空白后的用户名查用户；不存在时对启动时用相同算法与参数生成的 dummy 哈希执行一次校验（保证与真实校验同结构）→ 校验失败：计数 +1，返回统一 401 `INVALID_CREDENTIALS` → 成功：清零计数与窗口，惰性清理该用户过期会话，生成 ≥256bit 随机令牌（`crypto.randomBytes(32)` base64url），DB 存 `SHA-256(token)` 十六进制的 `AuthSession`（`expiresAt = now + 7d`，`lastActiveAt = now`），并 `Set-Cookie`。
- **Cookie**（D-013）：名 `omnilife_session`；`HttpOnly`、`SameSite=Lax`、`Path=/`、`Max-Age=604800`、`Secure` 取 `COOKIE_SECURE`；不设置 `Domain`。登出及 401 清 Cookie 时复用同一 Cookie 选项生成 `Max-Age=0`（同名、同 Path/SameSite/HttpOnly/Secure）。
- **鉴权守卫**（D-016）：Nest 全局 `APP_GUARD`，默认所有路由需登录，公开路由用 `@Public()` 显式标记；守卫解析 Cookie → `SHA-256` 查 `AuthSession` → 校验 `expiresAt > now` 且 `lastActiveAt + 24h > now` → 通过后仅当距 `lastActiveAt` 超过 5 分钟才更新（续期节流）→ 挂载 `request.user` / `request.workspace`；任一失败返回 401 `UNAUTHENTICATED` 并清 Cookie。
- **登出**（D-016）：`POST /api/auth/logout` 幂等：存在 Cookie 且能命中会话则删除该会话记录；无论是否存在均清 Cookie 并返回 204；未登录/重复登出不报错。
- **Origin / CSRF**（D-016、D-018）：所有 `POST/PUT/PATCH/DELETE` 请求若携带 `Origin`，取其 `new URL(origin).origin` 规范化结果（小写 scheme/host、省略默认端口）必须与 `APP_ORIGIN` 的 `URL.origin` 完全一致，否则 403 `FORBIDDEN_ORIGIN`；`Origin: null` 或无法解析视为不一致；无 `Origin` 视为非浏览器请求放行（以 `SameSite=Lax` 兜底）；不比较 `Host` / `X-Forwarded-Host`，使浏览器经同源 rewrite 代理访问时仍按站点源校验。登录接口同样校验。
- **节流**（D-015、D-019）：按来源 IP 的单实例内存固定窗口计数（窗口 900s、上限 10 次失败，可由环境变量调整；单机自托管重启清零可接受）。窗口自该来源首次登录尝试（预占名额）起算（无并发时即首次失败时刻）；窗口内第 1–MAX 次失败均返回 401，计数达到 MAX 后该窗口内后续请求（不再校验账密）直接返回 429 `TOO_MANY_ATTEMPTS` 与 `Retry-After: ceil(窗口剩余秒数)`（最小 1）；窗口过期计数清零；成功登录清零计数与窗口。已知限制：预占不绑定单次请求身份，并发期间若其中一次登录成功清零，其余在途请求随后失败会以新窗口记 1 次失败（不会突破上限）。不区分账号是否存在。来源 IP：`TRUST_PROXY=false`（默认）仅取直连对端地址（经 web rewrite 时为 web 服务地址，属单用户场景的已知限制，写入技术现状）；`TRUST_PROXY=true` 取 `X-Forwarded-For` 最右项（仅供单层可信代理追加场景，启用前提是代理会追加/覆盖该头；不支持多层代理链），该头缺失、为空或最右项非法时回退直连对端地址。
- **日志脱敏**：请求/错误日志不记录 `password`、原始会话令牌、完整 `Cookie` 头；对外错误体固定，不含堆栈。

### 6. 前端页面与流转

- `/login`：用户名 + 密码登录表单，错误按响应 `code` 映射为固定文案（不区分账号不存在与密码错误）；登录成功跳回 `redirect` 参数指定的站内相对路径。`redirect` 校验规则：必须以单个 `/` 开头，拒绝 `//` 开头、含反斜杠（`\`）或控制字符、且用 `new URL(redirect, APP_ORIGIN)` 解析后 origin 必须等于 `APP_ORIGIN`、pathname 以 `/` 开头；不合法或缺省回退 `/`。
- `/`：个人空间首页，展示当前用户名与 `workspace.name`，提供退出登录按钮（调用 `POST /api/auth/logout` 后跳转 `/login`）；未登录或登录态失效（`/api/auth/me` 返回 401，不区分原因）一律重定向 `/login?redirect=%2F`；已登录访问 `/login` 重定向 `/`。
- 会话态获取仅经 `/api/auth/me`；密码与令牌不出现在 HTML、URL 或前端日志中。

### 7. 测试策略与验证方式

- 单元测试：密码哈希与校验、令牌生成/哈希、会话过期与续期判定（7d/24h/5min 边界）、输入校验（初始化与登录边界）、Origin 比对（等于/不等/缺失/`null`/带端口/大小写、`APP_ORIGIN` 启动校验拒绝带路径或带查询的取值）、redirect 校验（合法相对路径、`//`、`/\`、反斜杠、控制字符、绝对 URL、解析后跨源）、节流计数（第 MAX 次仍 401、其后 429、`Retry-After`、窗口过期清零、成功清零）、环境变量校验、Cookie 选项构造（含清除选项与签发一致）、未知账号走假哈希路径（spy 断言校验调用次数与参数）。
- 集成测试（真实 HTTP 路由 + 测试数据库，覆盖验收场景 1–12）：初始化幂等与并发（并发用唯一约束冲突路径）、登录/登出/会话过期与惰性清理、路由级未登录 401（含 `GET /api/workspace/summary` 与白名单）、登出后旧 Cookie 失效、重复登出、未知账号与错误密码响应体与状态码一致、节流 429 与 `Retry-After`、Origin 403 且 `Host` 与 `APP_ORIGIN` 不同时仍放行（模拟代理转发）、迁移可重复执行、`prisma migrate deploy` 后表为空。
- 端到端 / 浏览器用例（覆盖旅程 J-001）：经 `apps/web` 启动真实服务（http 下 `COOKIE_SECURE=false`），未登录访问 `/` 跳 `/login?redirect=%2F`，登录后经 rewrite 代理进入首页，退出后回到 `/login`。
- 断言约束：测试检查 `Set-Cookie` 属性、DB 中不存在明文密码与明文令牌、日志脱敏；验证输出需含实际包名以规避问题与规避 #2 的空跑误报；`APP_ORIGIN` 校验与代理转发的结论以实测结果回填技术现状。

## 实现与测试位置

- 代码：
  - `apps/api`（NestJS 11 + Prisma 6.12.0 + PostgreSQL）：`src/config.ts`（环境变量校验）、`src/admin-init.ts`（启动初始化）、`src/auth/*`（密码哈希、会话令牌、Cookie、输入校验、节流、来源 IP、Origin 校验、全局守卫）、`src/http-exception.filter.ts`（统一错误体）、`src/*.controller.ts`（`/api/auth/*`、`/api/workspace/summary`、`/api/health`）、`prisma/schema.prisma` 与 `prisma/migrations/20261227000000_init/`。
  - `apps/web`（Next.js 15.5.31 App Router）：`src/app/page.tsx`（个人空间首页）、`src/app/login/*`（登录页与表单）、`src/app/LogoutButton.tsx`、`src/lib/redirect.ts`（回跳校验）、`src/lib/server-api.ts`、`next.config.mjs`（`/api/:path*` 同源 rewrite）。
- 测试：
  - 单元：`apps/api/test/unit/*.test.ts`（12 个文件 60 个用例：配置、Origin、Cookie、输入、节流、令牌、密码哈希、来源 IP、认证服务、鉴权守卫、初始化、异常过滤器）；`apps/web/test/redirect.test.ts`（1 个文件 5 个用例：回跳校验）；
  - 集成：`apps/api/test/integration/auth.integration.test.ts`（10 个用例，真实 HTTP 路由 + PostgreSQL，覆盖场景 1–12 及非法 JSON/超大请求体/未知路径）与 `apps/api/test/integration/startup.integration.test.ts`（3 个用例，进程级启动失败退出码与输出不回显密码/连接串）；
  - 端到端：`apps/web/test/e2e.mjs`（真实 API + Next 服务，经同源 rewrite 覆盖旅程 J-001、代理下 Origin 校验、回跳参数过滤、已登录访问 `/login` 重定向与运行日志不含密码/令牌）。
- 文档更新：技术现状（域一/域二、总览）、旅程地图（J-001）、决策台账（D-007~D-019；D-018 证据更新为实测）、问题与规避（#2 移入已解决；新增 #4~#6）、GitHub/Gitee CI（补充 PostgreSQL 服务）。

## 审查记录

### 需求审查（第 1 轮，2026-12-27）

- 审查对象：`docs/需求/REQ-20261227-account-workspace.md` @ `054ca54`
- 结论：**需修改**（阻断项 6 个：P1 × 6、P0 × 0；另有 P2 × 4、P3 × 1）
- 发现：
  - [P1] 验收场景·反向/边界（@054ca54:39、34、46）｜管理员初始化触发方式、重复初始化语义（幂等还是拒绝）、已初始化后缺环境变量行为未定义且「重复初始化被拒绝」与自动初始化矛盾，并发初始化未约定｜建议：补初始化状态表与唯一约束，记决策并补用例
  - [P1] 验收场景:35、37、47｜登录会话生命周期未定义（绝对过期、空闲超时、滑动续期、并发上限）导致场景 4「凭据失效」不可判定｜建议：定默认 TTL 并记决策、补过期/续期用例
  - [P1] 验收场景:35、47；决策台账:14｜Cookie 与令牌安全口径不全（Secure、Max-Age、登出清 Cookie；令牌熵及存储不得明文落库/写日志）｜建议补齐口径与断言
  - [P1] 验收场景:46；决策台账:13｜管理员密码存储与哈希未约定（明文禁令、加盐慢哈希、初始密码消费语义、强度下限）｜建议写明规则并加验收（DB 非明文、同密码两次哈希不同）
  - [P1] 范围:20；技术现状:25｜核心范围项「个人空间数据归属」无验收场景（单用户/单空间不变量、模型关系、域二归属字段、迁移后初始数据）｜建议补归属与迁移场景
  - [P1] 验收场景:36、48；决策台账:15｜节流与场景 3「不泄露账号是否存在」冲突（未知账号是否计数、时延是否一致）；缺 429/Retry-After、窗口、可信代理口径｜建议按来源统一计数、假哈希、统一失败体
  - [P2] 验收场景:19、37、38｜CSRF/Origin 校验、公开接口白名单（含健康检查）、登出须 POST 且幂等、固定失败体与 401 不泄露细节未规定
  - [P2] 范围:20、53、54｜迁移无验收与回滚（`migrate deploy` 可重复、非 db push）；工程骨架缺构建/typecheck 实跑验收（防问题与规避 #2 空跑复发）
  - [P2] 全文｜A 级完整版缺设计节（路由契约、模型字段约束、环境变量清单、错误码表）；输入边界无上下限与字符集规则
  - [P2] 范围:11、21、18｜前端与「统一登录态校验」无验收场景；术语「会话」与 conversation 冲突、模型名 Session 易与域二混淆
  - [P3] 验收场景:32、65；技术现状:27、29｜「初稿」措辞残留、事实结论未标证据等级、域一关键决策编号漏 D-007~D-010、漏 SameSite=Lax、确认后仍写「见待确认 #1/#2」、未引 D-002
- 已核对维度：口径出处、边界、影响面、验收、文档与检查均已核对；REQ 路径已登记（markdown-policy），只读运行 5 项文档检查均通过，git status 无改动
- 未核对或无法核对：仓库无 apps/packages 业务代码，路由/模型/迁移/测试无法实测对照（文档核对）；审查人未运行 gate.mjs（避免写 `.ai-eng/reports`）
- 主会话复核（2026-12-27）：逐条核对 6 项 P1 属实；按状态机将批次由 `confirmed` 回退为 `draft`，新增待确认问题 #5~#11 待用户一次确认

### 返修记录（2026-12-27，第 1 轮→第 2 轮之间）

- 用户一次确认 #5~#11 全部按默认建议，记 D-011~D-017。
- 阻断项闭环：P1-1→场景 1/2 + 设计 §5 初始化；P1-2→场景 7 + D-012 + 设计 §2/§5；P1-3→场景 3/6 + D-013 + 设计 §5 Cookie；P1-4→场景 9 + D-014 + 设计 §5 哈希；P1-5→场景 11 + D-017 + 设计 §2 归属约定；P1-6→场景 4/8 + D-015 + 设计 §5 节流与假哈希。
- P2 闭环：白名单/CSRF/登出幂等（场景 5/6/10、设计 §4/§5、D-016）；迁移与骨架验收（场景 12、设计 §2/§7、D-017）；A 级设计节与输入边界（设计 §3–§5、场景 9）；前端验收与术语（场景 13、术语表新增「登录会话」、模型名 `AuthSession`）。
- P3 闭环：措辞与证据等级已改（D-002 引用当时未落实，第 2 轮审查指出后于本轮返修修正）。

### 需求审查（第 2 轮，2026-12-27）

- 审查对象：`docs/需求/REQ-20261227-account-workspace.md` @ `3febc9b`
- 结论：**需修改**（阻断项 1 个：P1 × 1、P0 × 0；非阻断 P2 × 11、P3 × 6）
- 发现：
  - [P1] REQ:134（关联 :70）｜CSRF 校验要求 `Origin` 与请求 `Host` 同源；按 §1 的 Next 同源 rewrite（代理转发改写 `Host`）时，浏览器发出的所有 POST（登录、登出）都会 403｜D-016、流程规范 §六证据分档｜写明代理下比对基准（`APP_ORIGIN` 或不依赖 `Host` 的方式），并补经 rewrite 的路由级用例；:70 断言标待核验
  - [P2] 决策台账:15｜D-009「同一来源+账号」与 D-015「按来源 IP 统一计数」冲突仍标生效｜台账填写规则:30｜标已替代并写替代关系
  - [P2] REQ:40、135、96｜第 10 次失败是 401 还是 429、窗口起点、成功清零是否重置窗口未定，`Retry-After` 不可稳定断言｜场景 8、D-015｜写清边界与计算
  - [P2] REQ:36、146-149｜「时延一致（容差内）」无测试方法与容差，dummy 哈希未要求同参数｜清单：验收可执行｜改结构断言 + 可选统计用例
  - [P2] REQ:43｜场景 11「迁移后恰 1 Workspace+1 User」与场景 1/2 及 §5 启动初始化矛盾｜D-011｜改「首次初始化后」并区分迁移后空表
  - [P2] REQ:95、135｜`X-Forwarded-For` 解析未定（最左可伪造）；`TRUST_PROXY=false` 经 rewrite 时来源恒为 web 服务 IP，节流成全局｜D-015｜定取址规则并写明来源口径
  - [P2] REQ:140｜`redirect` 仅拒 `//`，未拒 `/\` 与控制字符；未写 `/` 跳 `/login` 时 `redirect` 参数如何生成｜场景 13｜按 URL 解析校验并补用例
  - [P2] REQ:129｜argon2id 运行时降级 bcrypt 隐含双依赖、双格式校验未写｜D-014｜固定单算法或写明按前缀分发
  - [P2] REQ:86-98｜环境变量契约缺 `apps/web`（rewrite 目标、端口）；非正整数/非法布尔值行为未定｜范围:23｜补 web 契约与 fail-fast
  - [P2] REQ:119、41、130｜登录输入「超长」上限未定（是否复用 1–64/8–128）｜场景 9｜写明登录校验规则
  - [P2] REQ:128｜先查 User 后校验 `DATABASE_URL` 顺序不可行；未限定只捕获 P2002｜D-011｜先校验配置再查库，仅唯一冲突按已初始化
  - [P2] REQ:113｜占位路由 `GET /api/workspace/summary` 未列入范围「做」，且易被当域二契约｜清单：范围｜范围补列并注明临时占位
  - [P3] REQ:16｜预设 nestjs-prisma-next 错引 D-010（应为 D-002）｜返修记录写「已修正」不实｜改引用
  - [P3] REQ:131｜登出清 Cookie 未要求与签发同名同属性｜D-013｜复用同一选项
  - [P3] REQ:80｜多会话不设上限且无过期会话清理｜D-012｜定义清理策略
  - [P3] REQ:141、78｜首页展示 `workspace.name` 默认 "personal" 与「个人空间」文案不一致｜术语表｜默认值改「个人空间」
  - [P3] REQ:44｜场景 12 未列构建命令；http 端到端需 `COOKIE_SECURE=false` 未写入 §7｜D-017｜补构建命令与测试环境说明
  - [P3] REQ:70、82、129｜框架行为断言未逐处标证据等级｜清单：证据分档｜逐处标注
- 已核对维度：返修闭环（第 1 轮 6 项 P1 与 P2/P3 均已闭环，残余见上）、口径出处（D-004~D-017 可溯源，D-009/D-015 冲突）、边界、影响面、验收、文档与检查（无新增 md；只读跑 check-stale-claims、check-markdown、check-doc-links、check-issues、check-trace 均通过；无需新增 stale-claims 规则）
- 未核对或无法核对：仓库无 apps/packages 代码，Next rewrite 的 Host 行为、Prisma/argon2 细节仅文档核对（待核验）；审查人未运行 gate.mjs
- 主会话复核（2026-12-27）：核实 P1 属实（Next rewrite 转发改写 `Host`、浏览器 `Origin` 保持站点源，按 `Host` 比对会误杀全部 POST）；按状态机回退 `draft` 并逐项返修，详见下节

### 返修记录（2026-12-27，第 2 轮→第 3 轮之间）

- P1 闭环：删去 `Origin` 对 `Host` 的比对，改为规范化后与新增必填环境变量 `APP_ORIGIN` 精确比较（设计 §3/§5、场景 3/10/越权、D-018）；Next rewrite 改写 `Host` 的断言待实测（场景 3、设计 §1、§7）；实现后已于 2026-12-27 实测确认（Next 源码 `changeOrigin: true`，E2E 经 rewrite 登录通过）。
- P2 闭环：决策台账 D-009 标「已替代（被 D-015 替代）」并注明计数口径由 D-015/D-019 细化；节流边界写入场景 8 与 §5（第 1–MAX 次 401，其后 429，窗口起点、`Retry-After` 公式、成功清零并重置窗口，D-019）；假哈希改结构断言（场景 4、§5、§7）；场景 11/12 区分「迁移后空表」与「首次初始化后 1+1」，D-017 措辞修正；`X-Forwarded-For` 取最右项并写明单层代理与默认直连口径（§3/§5、D-019）；`redirect` 校验与 `/login?redirect=%2F` 写入场景 13 与 §6；密码哈希固定单算法、去掉运行时降级（§5）；补齐 Web 环境变量契约与启动校验 fail-fast（§3）；登录输入边界写清（场景 9、§5）；初始化顺序与仅捕获 P2002 写入 §5；占位路由补入范围「做」并注明临时性（范围、§4）。
- P3 闭环：D-002 引用修正（范围、口径依据）；登出/401 清 Cookie 复用签发选项（§5、场景 6）；过期会话登录时惰性清理（§2、场景 7）；`Workspace.name` 默认「个人空间」并首页展示（§2、场景 13、§6）；场景 12 补 `pnpm build` 与 e2e http 需 `COOKIE_SECURE=false`（场景 12、§7）；关键设计断言补标证据等级。
- 状态：恢复 `confirmed`，待第 3 轮需求审查复核（仅复核修复点与新增影响）。

### 需求审查（第 3 轮，2026-12-27）

- 审查对象：`docs/需求/REQ-20261227-account-workspace.md` @ `cbfa2ad`
- 结论：**通过**（阻断项 0 个：P0 × 0、P1 × 0；非阻断 P2 × 5、P3 × 5）
- 发现（均为非阻断，已在进入开发前修掉）：
  - [P2] REQ:105-110｜Web 环境变量表缺 `APP_ORIGIN`（§6 redirect 校验依赖它）｜建议 Web 表补必填项
  - [P2] REQ:156｜「401 且非会话过期」无法判定（未登录与过期同为固定 401）｜建议统一跳转
  - [P2] REQ:149、96｜「规范化」未定义；带路径 `APP_ORIGIN` 是启动拒绝还是比对未说明
  - [P2] REQ:143、145｜初始化存去空白用户名，登录未写是否同样去空白
  - [P2] REQ:150｜`TRUST_PROXY=true` 时 XFF 缺失/空/非法项的回退未写
  - [P3] REQ:230｜场景 3 未标 `待核验`（仅 §1 标注）
  - [P3] 决策台账:21｜D-015 替代关系未写「替代 D-009」，时延表述未与场景 4 同步
  - [P3] 决策台账:24-25｜D-018/D-019 出处未标依据等级
  - [P3] REQ:112、145｜初始化必填变量未排除已初始化后的 `ADMIN_*`；400 与 429 校验顺序未写
  - [P3] 技术现状:29｜未写入 `TRUST_PROXY=false` 经 rewrite 时来源为 web 服务地址的限制
- 已核对维度：第 2 轮 P1 已闭环（§1/§3/§4/§5、场景 3/10/越权、D-018 自洽）；P2 × 11、P3 × 6 均有落点（残余见上）；新增影响见上；git status 无改动
- 未核对或无法核对：无 apps 代码，rewrite 改写 Host 仅文档核对；审查人未运行 gate.mjs
- 主会话处置（2026-12-27）：复核结论为通过；进入开发前把 5 项 P2 与 5 项 P3 一并修掉（见下节）；批次置 `in-dev`

### 返修记录（2026-12-27，第 3 轮审查后、进入开发前）

- Web 环境变量表补 `APP_ORIGIN` 必填项及缺失处理（§3）。
- `/` 未登录或登录态失效统一重定向 `/login?redirect=%2F`（§6）。
- Origin 规范化写明取 `new URL(origin).origin`、`null`/不可解析视为不一致；`APP_ORIGIN` 启动校验拒绝带路径/查询/hash（§3/§5/§7）。
- 登录用户名去首尾空白后比对（场景 9、§5）。
- `TRUST_PROXY=true` 时 XFF 缺失/空/非法项回退直连对端地址（§5）。
- 场景 3 补 `待核验` 标注；`ADMIN_*` 仅未初始化必填、登录先 400 后 429 写入 §3/§5；技术现状域一补来源 IP 限制（见域一「缺口与已知限制」）。
- 决策台账：D-015 替代关系写「替代 D-009」并同步时延表述；D-018/D-019 出处补依据等级。
- 状态：`confirmed → in-dev`（2026-12-27）。

### 实现记录（2026-12-27）

- 实现范围：按设计 §1–§7 落地两个包与初始迁移；实际选型：NestJS 11 + Prisma 6.12.0 + `@node-rs/argon2`（argon2id，m=19MiB, t=2, p=1，固定单一算法无运行时降级）+ Next.js 15.5.31/React 19；未建 `packages/*`、未交付 Docker 文件。
- 设计取舍记录：Prisma 固定 `6.12.0`（6.15+ 经 `@prisma/config → c12 → dotenv` 引入 `dotenv`，在本机被文件拦截规则阻挡，见问题与规避 #6）；测试运行器改用 Node 内置 `node:test` + `tsc` 编译（不引入 vitest/vite，避免额外依赖与 dotenv 链）；依赖安装与构建脚本白名单写入根 `package.json` 的 `pnpm.onlyBuiltDependencies`（问题与规避 #4）。
- 契约实现确认：错误码与响应体、Cookie 属性、表结构、环境变量与默认值、路由白名单均与 §3/§4/§5 一致；`GET /api/workspace/summary` 为占位受保护路由；`/api/auth/logout` 仅 POST；错误体额外覆盖框架级 404/405（`NOT_FOUND`/`METHOD_NOT_ALLOWED`）与框架/解析层 4xx（非法 JSON、载荷过大等，统一按 400 `VALIDATION_ERROR` 返回），不改变已约定错误码。
- 代理下 Origin 校验（D-018）实测：Next 15.5.31 源码 `proxy-request.js` 使用 `changeOrigin: true` 并设置 `x-forwarded-host`，转发后 `Host` 变为 API 目标；E2E 经 rewrite 登录（`Origin` 为站点源）返回 200，跨站 `Origin` 返回 403。

### 代码审查（第 1 轮，2026-12-27）

- 审查对象：`142490c`、`01c7380`（`apps/api`、`apps/web` 全部实现与测试）
- 结论：**通过**（P0 × 0、P1 × 0；非阻断 P2 × 6、P3 × 8）
- 发现：
  - [P2] `http-exception.filter.ts`｜非法 JSON（400）与请求体超限（413）由框架/解析层抛出且不带 `code`，原逻辑落入 `INTERNAL_ERROR` 或 5xx｜统一按 400 `VALIDATION_ERROR` 返回，并补集成与单测用例
  - [P2] `auth/rate-limiter.ts`、`auth/auth.service.ts`｜先校验后记录的写法在并发下可突破失败上限｜改为预占/完成模型（`reserve` / `completeFailure` / `completeSuccess` / `release`），补并发单测
  - [P2] `bootstrap.ts`｜未启用关闭钩子，进程退出时不释放资源｜补 `app.enableShutdownHooks()`
  - [P2] 启动失败路径｜缺少进程级用例证明退出码非零且不回显密码｜新增 `test/integration/startup.integration.test.ts`（缺 `DATABASE_URL`/`APP_ORIGIN`、空库缺/非法 `ADMIN_*`、数据库不可达）
  - [P2] `apps/web/test/e2e.mjs`｜缺回跳参数过滤、已登录访问 `/login` 重定向、登录失败用例，也无「日志不含密码」断言｜补齐（含错误密码 401 不设 Cookie、日志不含密码/令牌）
  - [P2] `auth/auth.guard.ts`｜会话续期用 `update`，会话被并发删除时抛 P2025 → 500｜改 `updateMany`，`count === 0` 时清 Cookie 返回 401，并补单测
  - [P3] 节流计数 `Map` 无上限｜条目超过 1024 时清理过期条目
  - [P3] 未知异常日志记录完整 `req.url`（含查询串）｜只记录 pathname
  - [P3] 启动失败使用 `process.exit(1)` 可能截断输出｜改 `process.exitCode = 1`
  - [P3] 迁移重复执行断言过宽｜收紧为匹配 `No pending migrations to apply`
  - [P3] 日志脱敏仅有口径、无断言｜E2E 断言 API/Web 输出不含管理员密码、错误密码与会话令牌；过滤器单测断言日志不含查询串与错误内容
  - [P3] 文档残留：REQ 内多处 `待核验`、单测文件数/用例数、`auth/service.ts` 路径（应为 `auth/auth.service.ts`）｜全部修正
  - [P3] 技术现状「本机与 CI 安装」缺少 CI 实测依据｜改为如实表述并标注 `待核验`，CI 通过后再回填
  - [P3] 登录表单 `method="post" action="/login"` 与客户端 `onSubmit` 分离｜去掉 `method`/`action`
- 已核对维度：错误体统一性、并发与竞态、生命周期与退出码、测试真实性与覆盖、日志与文档口径均已核对
- 未核对或无法核对：lint 未接入（配置显式 SKIP）；审查人未运行 gate.mjs
- 主会话复核（2026-12-27）：P0/P1 为 0；P2 默认先修再提交，全部修复并补测试；P3 全部修复（见下节）

### 代码审查返修记录（2026-12-27，第 1 轮→第 2 轮之间）

- 过滤器：`http-exception.filter.ts` 对无 `code` 的 `HttpException` 按状态分流（404 → `NOT_FOUND`、405 → `METHOD_NOT_ALLOWED`、其余 4xx（含 Nest 包装的非法 JSON 400 与载荷过大 413）→ 400 `VALIDATION_ERROR`），未预期异常只记录方法与 pathname；新增 `test/unit/http-exception.filter.test.ts`（6 用例）与集成用例「场景 3 补充」。
- 节流并发：`rate-limiter.ts` 改预占/完成模型（`reserve` 预占名额并返回是否放行、`completeFailure` 确认失败计数、`completeSuccess` 清零、`release` 释放名额），`auth.service.ts` 按「预占 → 校验 → 完成/释放」执行，异常路径确保释放；`test/unit/rate-limiter.test.ts` 覆盖并发突发与边界。
- 续期竞态：`auth.guard.ts` 续期改 `updateMany` 并按 `count === 0` 清 Cookie 返回 401；新增 `test/unit/auth-guard.test.ts`。
- 生命周期与启动：`bootstrap.ts` 启用 `enableShutdownHooks()`；`main.ts` 改 `process.exitCode = 1` 并把 `createDummyHash`/`createApp` 纳入错误处理；新增 `startup.integration.test.ts`（3 用例）。
- 测试补强：`e2e.mjs` 增加回跳参数过滤（合法 `/workspace` 保留、跨站 `//evil.example/steal` 回退 `/`）、错误密码 401、已登录访问 `/login` 重定向 `/`、运行日志不含密码与令牌断言；`auth.integration.test.ts` 新增加载损坏 JSON/200KB 请求体/未知路径用例，迁移断言收紧为 `No pending migrations to apply`。
- 前端：`LoginForm.tsx` 表单去掉 `method="post" action="/login"`，仅走客户端 `onSubmit`。
- 文档：REQ 清除 `待核验` 残留、修正单测统计与 `auth/auth.service.ts` 路径；技术现状按实际门禁与 CI 状态更新表述。

### 代码审查（第 2 轮，2026-12-27）

- 审查对象：`150431f`（基线 `01c7380`，仅复核第 1 轮返修点与新增影响）
- 结论：**通过**（P0 × 0、P1 × 0；非阻断 P2 × 2、P3 × 7）
- 发现：
  - [P2] `apps/web/src/app/login/LoginForm.tsx`｜去掉 `method` 后表单默认 GET，脚本未加载/被禁用时原生提交会把密码放进查询串，违反「密码不出现在 URL」｜保留 `method="post"`（`onSubmit` 已 `preventDefault`）
  - [P2] `apps/api/src/auth/auth.service.ts`｜预占/释放编排与并发上限缺 service 级用例（原仅 limiter 自身同步模拟）｜补 deferred `verify` 并发与异常释放用例
  - [P3] `auth/rate-limiter.ts`｜预占不绑定请求身份，成功清零会抹掉在途预占（风险低）｜在代码、REQ 与技术现状记为已知限制
  - [P3] `auth/rate-limiter.ts`｜窗口实际自首次预占起算，REQ 与 D-019 仍写「首次失败」｜同步口径
  - [P3] `http-exception.filter.ts`｜无 `code` 的 4xx 一律降为 400，将来未编码的 401/403/429 会被误降级｜仅对 400/413/415/431 降级，其余保留原状态码
  - [P3] `apps/web/test/e2e.mjs`｜`targetOf` 依赖 Next RSC 双转义写法｜正则兼容转义与未转义两种形式
  - [P3] `apps/web/test/e2e.mjs`｜日志不含敏感值的断言近乎恒真（API 无请求日志、Web 未断言令牌）｜先断言确实采集到服务输出，再断言不含密码与令牌，并补 Web 侧令牌断言
  - [P3] `test/unit/auth-guard.test.ts`、`http-exception.filter.test.ts`｜「防误删」断言无实质内容、过滤器用例标题与覆盖不符｜改用真实 `@Public()` 装饰器 + `Reflector` 验证放行与拦截；补未编码 401/403/429 保留状态码用例
  - [P3] 文档｜技术现状仍写「待独立代码审查」、REQ「提交：待补」｜收尾时同步
- 已核对维度：第 1 轮 P2×6/P3×8 均有落点且无回归（无名额泄漏/重复释放、`updateMany` 语义等价、启动失败退出码 1 且不回显敏感值）；统计数字与门禁记录一致；无范围外改动
- 未核对或无法核对：审查人未运行 gate 与测试（复用本机全量门禁记录）；未联网核实 CI 声明；无真实浏览器交互验证
- 主会话复核（2026-12-27）：结论为通过；按约定把 2 项 P2 与 7 项 P3 修复后再置状态（见下节）

### 代码审查返修记录（2026-12-27，第 2 轮后）

- 前端 `LoginForm.tsx` 恢复 `method="post"`（保留客户端 `onSubmit` 拦截，密码不会经原生 GET 进入 URL）。
- `auth-service.test.ts` 新增 2 个用例：deferred `verify` 并发 3 请求仅 2 次进入校验、第 3 次 429；`findUnique`/`verify` 抛错后释放名额且不计失败（仍可失败 2 次后 429）。
- `http-exception.filter.ts` 降级集合限定为 400/413/415/431，其余未编码 4xx 保留原状态码并补单测。
- `auth-guard.test.ts` 改用真实 `@Public()` 装饰器与 `Reflector`：公开路由放行且不查库，未标记路由被拦并查库。
- `e2e.mjs`：`targetOf` 兼容转义/未转义；日志断言前先确认已采集到 API 启动日志与 Web 输出，并补 Web 侧令牌断言。
- 口径同步：REQ 场景 8/§5 与 D-019 窗口起算改为「首次登录尝试（预占名额）起算」；节流预占不绑定请求身份的已知限制与过滤器降级边界写入 REQ、技术现状。
- 状态：`in-dev → reviewed`（2026-12-27，第 2 轮代码审查通过、返修完成）。

- 未运行或跳过的检查及原因：lint 未接入（`ai-eng.config.json` 显式 SKIP）；其余阶段均实跑通过

## 验证结果

- 证据等级：`实测`（2026-12-27 本机 Node 22.23.4 / pnpm 10.0.0 / PostgreSQL 16）
- 验收对照：

| 验收场景 | 实现位置 | 测试位置 |
| --- | --- | --- |
| 1 初始化 | `apps/api/src/admin-init.ts` | `auth.integration.test.ts`「场景 1 + 11」 |
| 2 初始化幂等与失败 | `apps/api/src/admin-init.ts` | 「场景 2」（含真实并发与重启后旧会话有效）；`test/unit/admin-init.test.ts` |
| 3 登录成功 | `apps/api/src/auth/auth.service.ts`、`auth.controller.ts` | 「场景 1 + 11」与 E2E 步骤 3/4 |
| 4 失败防枚举 | `auth.service.ts`（假哈希路径） | 「场景 3 + 4 + 9」；`test/unit/auth-service.test.ts`（spy 断言校验调用次数与参数） |
| 5 鉴权守卫 | `auth/auth.guard.ts`、`auth/public.decorator.ts` | 「场景 5」 |
| 6 登出 | `auth.controller.ts`、`auth/cookie.ts` | 「场景 6」与 E2E 步骤 7/8 |
| 7 会话过期与续期 | `auth/auth.guard.ts`、`auth/auth.service.ts` | 「场景 7」；`test/unit/auth-guard.test.ts` |
| 8 节流 | `auth/rate-limiter.ts`、`auth/auth.service.ts` | 「场景 8」；`test/unit/rate-limiter.test.ts`、`auth-service.test.ts` |
| 9 输入边界 | `auth/input.ts` | 「场景 3 + 4 + 9」；`test/unit/input.test.ts` |
| 10 Origin / CSRF | `auth/origin.ts`、`auth/origin.guard.ts` | 「场景 10」；`test/unit/origin.test.ts`；E2E 步骤 6 |
| 11 数据归属 | `prisma/schema.prisma`、`admin-init.ts` | 「场景 1 + 11」 |
| 12 迁移与骨架 | `prisma/migrations/`、各包 `package.json` | 「场景 12」；`test/integration/startup.integration.test.ts`；`pnpm build`/`typecheck`/`test:unit` 输出均含包名 |
| 13 前端 | `apps/web/src/app/*`、`src/lib/redirect.ts` | `apps/web/test/redirect.test.ts`（5 用例）；E2E 步骤 1/2/2.1/4/4.1/7 |
| 越权 / 隔离 | 全局 `OriginGuard` + `AuthGuard`、占位受保护路由 | 「场景 5」「场景 10」；`test/unit/origin.test.ts` |

- 门禁运行记录：`node scripts/gate.mjs` 全量 **PASS**（2026-12-27；运行记录 `.ai-eng/reports/gate-20261227T140307553Z.json`，9 阶段通过、lint 按配置显式 SKIP）；子项耗时：typecheck 7.5s、单元 7s、集成 34.5s、e2e 41s（API 单元 60 用例、Web 单元 5 用例、集成 13 用例）。
- 测试环境要求：集成/E2E 需 PostgreSQL 16，`TEST_DATABASE_URL`（默认 `postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test`）；GitHub Actions 已加 postgres 服务，Gitee 流水线改为容器内启动 postgres（`实测`：2026-12-27 GitHub Actions 对提交 `150431f` 的 `pnpm install --frozen-lockfile` 与全量门禁通过；`待核验`：Gitee Go 环境是否具备 docker 权限）。
- 提交：`142490c`（实现与测试）、`150431f`（代码审查第 1 轮 P2/P3 返修）、`6d08674`（代码审查第 2 轮 P2/P3 返修，批次置 `reviewed`）；收尾置 `done` 的文档提交信息同样含批次编号。
