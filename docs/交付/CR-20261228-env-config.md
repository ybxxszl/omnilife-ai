# CR-20261228-env-config 本地启动配置外置

状态：done
类型：CR
日期：2026-12-28
流程级别：B 级（局部常规变更：本地启动配置方式调整，不改业务逻辑、接口与数据模型）

## 背景与目标

- 要解决的问题：当前本地启动 API 与 Web 只能在命令行逐一传入环境变量（`DATABASE_URL`、`APP_ORIGIN`、`ADMIN_USERNAME`、`ADMIN_PASSWORD`、`API_PORT`、`COOKIE_SECURE`、`API_INTERNAL_URL` 等），容易漏项或填错源地址，也不便于本机反复使用与交接。
- 目标结果：每个应用用包内 `.env` 文件承载本地配置，仓库提供可提交的 `.env.example` 模板，真实 `.env` 不入库；启动命令直接读取该文件，命令行不再拼接变量。

## 现象 / 复现 / 预期 / 根因

- 现象：按现行文档启动需在命令行手动传入多个变量；Web 侧漏设 `APP_ORIGIN` 只能看到启动告警并回退拒绝回跳，漏设 `API_INTERNAL_URL` 则静默回落默认地址。
- 复现：不设置任何环境变量直接执行 `pnpm --filter @omnilife/api start` → 启动失败并提示 `DATABASE_URL 缺失或格式非法`。
- 预期及依据：本地配置放在受版本控制之外的独立文件，模板可提交、真实凭据不入库（与 D-007、D-014 的凭据治理取向一致）；键名、默认值与校验规则沿用 REQ-20261227-account-workspace §3 的环境变量契约，本次只改「从哪里读」。
- 根因：API 的 `loadConfig(process.env)` 与 Web 的 `process.env` 读取前没有加载任何本地配置文件，启动入口也未约定文件加载方式。

## 范围

- 做：
  - 新增 `apps/api/.env.example`、`apps/web/.env.example` 模板（键名、说明、默认值，不含真实凭据）。
  - `.gitignore` 忽略 `.env`、`.env.local`、`.env.*.local` 等本地配置。
  - `apps/api` 的 `start` 脚本改为 `node --env-file-if-exists=.env dist/main.js`（Node 22 原生能力，不引入 dotenv）。
  - Web 改用 Next.js 原生 `.env.local` 加载，不改脚本。
  - 同步 `README.md`、`README.en.md`、`docs/现状/技术现状.md`「运行与部署」与决策台账 D-020。
  - 本机生成不入库的 `apps/api/.env`、`apps/web/.env.local` 供实测与本地使用。
- 不做：
  - 不改业务代码逻辑、接口、鉴权与数据模型；既有业务测试断言不变，仅调整进程级启动失败用例的入参方式以规避 Prisma 自动加载 `.env`（见踩坑台账 #7）。
  - 不引入 dotenv / cross-env 等新依赖，不改 `pnpm-lock.yaml`。
  - 不做 Dockerfile / docker-compose（留部署批次）。
  - 不提交任何真实凭据或生产配置。

## 口径与依据

- 决策：D-020（本地启动配置文件化：包内 `.env` / `.env.local` + `.env.example` 模板 + 原生加载）。
- 用户确认：2026-12-28 用户在三个备选方案中选定「包内 `.env` + 模板」（方案 1）。
- 环境变量契约：沿用 REQ-20261227-account-workspace §3（键名、默认值、启动校验不变）。
- 涉及术语：以[术语表](../台账/术语表.md)为准（本批次无新增术语）。

## 验收场景

- [x] 场景 1（API 模板与加载）：`apps/api/.env.example` 覆盖 9 个环境变量及说明；复制为 `apps/api/.env` 填好后，在 `apps/api` 下执行 `pnpm start` 能读到文件并正常启动；无 `.env` 时仍按原校验报错，行为不回退。
- [x] 场景 2（Web 模板与加载）：`apps/web/.env.example` 覆盖 `APP_ORIGIN`、`API_INTERNAL_URL`；复制为 `apps/web/.env.local` 后，`next build` 的 rewrite 目标取自该文件，`next start` 运行期读取 `APP_ORIGIN`。
- [x] 场景 3（不入库）：`git check-ignore` 验证 `.env`、`.env.local` 被忽略且 `.env.example` 不被忽略；跟踪文件与提交历史中无真实密码、连接串等凭据。
- [x] 场景 4（端到端实测）：仅靠 `.env` / `.env.local`（不额外传环境变量）启动 PostgreSQL + API + Web，经 Web 同源 rewrite 登录 `POST /api/auth/login` 返回 200，首页展示管理员用户名与个人空间。
- [x] 反向 / 边界：`.env` 不存在时 `start` 不因文件缺失报错而仍进入原配置校验；`.env` 中给出非法值时仍按原规则报具体变量名且不回显敏感值；外部环境变量与文件同名项的优先级实测确认并写入文档。
- [x] 回归：既有 API 单元 60、Web 单元 5、集成 13、E2E 用例保持通过；`node scripts/gate.mjs` 全量 PASS。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| 启动配置以何种形式独立存放 | 包内 `.env` + `.env.example` 模板（方案 1） | 改动最小、不引入依赖、与现有变量契约一致 | 已确认：选择方案 1（2026-12-28） |

## 实现与测试位置

- 实现：`.gitignore`（忽略 `.env` 与 `.env.*`，保留 `.env.example`）、`apps/api/.env.example`、`apps/web/.env.example`、`apps/api/package.json`（`start` 脚本）、根 `package.json`（`engines.node >= 22.9`）、`apps/api/test/integration/startup.integration.test.ts`（新增 start 脚本环境加载机制用例；修正启动失败用例入参）。
- 本机不入库配置：`apps/api/.env`、`apps/web/.env.local`。
- 文档：`README.md`、`README.en.md`、`docs/现状/技术现状.md`、`docs/台账/决策台账.md`（D-020）、`docs/台账/踩坑台账.md`（#7）、本批次记录、`scripts/markdown-policy.json`（批次路径登记）。
- 测试：新增 1 个集成用例（包 `start` 脚本约定与 `--env-file-if-exists` 机制，不依赖本机 `.env`）；修正 2 个进程级启动失败用例的入参（空串规避 Prisma 自动加载 `.env`）；修正场景 2 并发初始化用例对固定胜者的假设（改为按实际入库账号断言，见踩坑台账 #8）；端到端与边界以手工实测 + 全量门禁回归，实测证据写入「验证结果」。

## 审查记录

- 需求审查：B 级不要求（用户已确认方案）。
- 代码审查：通过（2026-12-28，独立审查；无 P0/P1，非阻断 P2×2、P3×4）。审查对象为基线 `8ce4a1f` 之后的改动（含登记提交 `744d78b`）。
  - P2 已修：根 `package.json` 增 `engines.node >= 22.9` 并写入 README 中/英前置；新增 start 脚本与 `--env-file-if-exists` 机制的集成用例（此前仅手工实测）。
  - P3 已修：`.gitignore` 改为忽略 `.env` 与 `.env.*` 并保留 `.env.example`；本记录「不做」措辞与测试修改对齐；补测 Web 运行期读取 `APP_ORIGIN`（见验证结果）；`.env.example` 用法补充先 `build` 提示。
  - 已核对维度：模板字段与 `config.ts` 9 个变量一致；空串与缺失走同一分支不丢覆盖；文档/台账/索引与实测一致；无凭据被跟踪；Markdown 先行登记、B 级状态与记录合规。
  - 未核对或无法核对：审查方未重跑门禁与测试、未启动服务；列出但未逐行核对的集成测试 DB 连接目标由全量门禁通过间接佐证。
- 未运行或跳过的检查及原因：lint 未接入（配置显式 SKIP）；Gitee Go 流水线未实测；真实浏览器交互未覆盖（沿用 E2E HTTP 级验证）。

## 验证结果

- 证据等级（实测 / 文档核对 / 待核验）：以下均为 `实测`（本机 2026-12-28）：
  - API 仅靠 `.env` 启动：`pnpm --filter @omnilife/api start` 输出「管理员初始化完成：已创建个人空间与管理员账号」「OmniLife API 已启动：端口 3001」；`GET /api/health` 200；`POST /api/auth/login`（Origin `http://localhost:3000`）200。
  - 无 `.env` 行为：临时移走 `.env` 后 `node --env-file-if-exists=.env dist/main.js` 输出 `.env not found. Continuing without it.` 与 `DATABASE_URL 缺失或格式非法（需要 postgresql:// 连接串）`，退出码 1。
  - 外部变量优先：显式 `DATABASE_URL=postgresql://bad:bad@127.0.0.1:1/none` 时进程内读到外部值、仍加载 `.env` 的 `API_PORT=3001`；`--env-file-if-exists` 不覆盖已存在变量（实测确认）。
  - Prisma 迁移读 `.env`：未传 `DATABASE_URL` 执行 `pnpm --filter @omnilife/api exec prisma migrate deploy` 成功应用初始迁移；重复执行输出 `No pending migrations to apply.`。
  - Web 构建读 `.env.local`：`.env.local` 临时设 `API_INTERNAL_URL=http://127.0.0.1:3999` 时 `.next/routes-manifest.json` 的 rewrite 目标为 `http://127.0.0.1:3999/api/:path*`；改回 `http://127.0.0.1:3001` 重新 build 后为 `http://127.0.0.1:3001/api/:path*`。
  - Web 运行期读 `.env.local` 的 `APP_ORIGIN`：不额外传 env 仅 `pnpm --filter @omnilife/web start`，`/login?redirect=%2Fworkspace` 页面回跳目标为 `/workspace`（保留站内），`/login?redirect=%2F%2Fevil.example%2Fsteal` 回退为 `/`（`实测`）。
  - 端到端：仅靠 `.env` / `.env.local`（不额外传变量）起 PostgreSQL 16 + API + Web，`POST http://localhost:3000/api/auth/login`（Origin `http://localhost:3000`）返回 200 与 `{ user.username: "admin", workspace: { id: "personal", name: "个人空间" } }`；携带返回 Cookie 访问 `http://localhost:3000/` 返回 200 且页面包含 `admin` 与 `个人空间`。
  - 忽略规则：`git check-ignore -v` 命中 `.env`、`.env.local`、`.env.production`、`.env.test`（`.env.*` 规则），`.env.example` 未被忽略（`!.env.example`）；`git status --short` 不显示真实 env 文件。
  - 发现与修复：本地存在 `apps/api/.env` 时，原「缺变量」进程级集成用例读到 `.env` 后启动成功并超时（`@prisma/client` 导入自动加载 `.env`）；已将 `startup.integration.test.ts` 中相关键改为显式空串阻止注入，并新增 start 脚本机制用例，集成 14/14 通过；记入踩坑台账 #7。门禁复跑另暴露场景 2 并发初始化用例偶发失败（假设 `admin` 必然先建成，实际另一并发调用可能先插入导致后续固定凭据 401），改为按实际入库账号与对应密码断言；记入踩坑台账 #8（已解决）。
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：`node scripts/gate.mjs` 全量 **PASS**（`gate-20261228T075828150Z.json`，9 阶段通过、lint 按配置显式 SKIP）；API 单元 60、Web 单元 5、集成 14、E2E 通过。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：`2e57047`（实现、独立审查修复与批次记录）；收尾提交（批次置 `done`、索引回填）提交信息同样含 `CR-20261228-env-config`。
