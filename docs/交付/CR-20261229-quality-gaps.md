# CR-20261229-quality-gaps 补齐四项质量缺口

状态：done
类型：CR
日期：2026-12-29
流程级别：A 级简版（跨模块、改门禁配置与前端行为，有同域样板且规则明确；用户于 2026-12-29 指定四项修复，等同确认）

## 背景与目标

- 要解决的问题：项目全面分析发现的四项质量缺口——前端交互未用真实浏览器驱动、未对真实模型服务商联调、静态检查门禁显式跳过、API 临时故障被页面呈现为登录失效。
- 目标结果：四项按优先级 1–4 落地并验证；现行文档、门禁配置与台账同批更新，未运行的检查如实记录。

## 范围

- 做：
  - 补真实浏览器端到端用例（抽屉开关/焦点循环、发送与流式渲染、停止生成、重命名与删除）。
  - 用本机已有的真实模型服务配置做一次上游联调并记录结论。
  - 接入 ESLint 静态检查，把 `gate.lint.enabled` 打开并把 lint 追加为真实门禁阶段。
  - 区分「登录失效」与「服务不可用」：仅 401 重定向登录，其余错误显示服务不可用提示，并补单测。
- 不做：不改认证/鉴权/数据模型/上游协议；不改既有 HTTP 级 E2E 断言；不新增运行时第三方依赖；不跑全量门禁（按项目约定需用户明确说明）。

## 口径与依据

- 业务规则：沿用 D-016（默认拒绝 + 白名单）、D-020（包内 env 配置）、D-023（SSE）、D-025（落库与并发）、D-031（环境变量模型服务配置）、D-032（对话抽屉）。
- 新决策：D-033（ESLint flat config 接入门禁）、D-034（Chrome + CDP 浏览器级 E2E 形态）、D-035（`ApiResult` 失败语义）。
- 用户确认记录：2026-12-29 用户指定「修复 1 2 3 4」，对应分析结论中的建议优先级 1–4。
- 涉及术语：以[术语表](../台账/术语表.md)为准——对话抽屉、登录会话、模型服务配置、交付批次。

## 验收场景

- [x] 场景 1（浏览器端到端）：真实 Chrome + CDP 登录后，抽屉开关与 ARIA、焦点圈闭（具体元素断言）、Esc/焦点归还、新建会话、发送与流式渲染、停止生成与部分保留、重命名、删除二次确认、390×844 窄屏命中均通过；后端故障显示服务不可用提示且不跳登录页。经 rewrite 的 SSE 逐段增量渲染已跑通（`no-transform` 绕过压缩层，D-036、踩坑 #15 已解决），本场景断言流式光标与完整中间态序列 `'' → '浏览器' → '浏览器流式' → '浏览器流式渲染完成'`，连跑 3 次稳定（见「交付后复验（二）」）。
- [x] 场景 2（真实上游）：用本机 `apps/api/.env` 的 DeepSeek 配置直连非流式返回 HTTP 200、回复 `OK`（0.429517s）；直连流式观察到真实 SSE `data:` 事件（含 `reasoning_content`）；产品链路登录 → 建会话 → SSE 发消息得到 14 个 `delta` + 1 个 `done` + 0 个 `error`，落库标题「用一句话介绍你自己，不超过30字」、2 条消息、assistant 为「我是DeepSeek，一个乐于助你解答问题的AI助手。」；浏览器 E2E 另断言 API/Web 日志不含管理员密码与模型 Key，直连响应与页面不含 Key。
- [x] 场景 3（静态检查）：新增 `eslint.config.mjs`（ESLint 9 flat config），`pnpm -r lint` 执行 API/Web 两个包且 PASS；`ai-eng.config.json` 把 lint 加为 `quick: true` 的真实阶段、`gate.lint.enabled` 置 true；快速门禁由「7 PASS + lint SKIP」变为 8 阶段全 PASS 且无 SKIP。
- [x] 场景 4（失败语义）：`apps/web/src/lib/server-api.ts` 改为 `ApiResult<T>`；无 Cookie 与 401 才为 `unauthenticated`，5xx/403/网络异常/JSON 解析失败/200 但结构异常均为 `unavailable`；`/`、`/login`、`/chat` 分别渲染 `ServiceUnavailable` 或重定向登录；`/chat` 详情失败不再吞成空会话；`ChatDrawer` 的 `loadDetail` 对非 2xx 与网络异常给出错误提示；单测 `apps/web/test/server-api.test.ts`（6 项）+ Web 单元 13/13。
- [x] 反向 / 边界：`server-api.test.ts` 覆盖 401/5xx/403/网络异常/非 JSON/无 Cookie/成功透传 Cookie；`fetchChatStatus` 失败仍按已配置渲染不致误导；200 但 `conversations` 非数组判为 `unavailable` 而非空列表；浏览器 E2E 覆盖 API 进程被杀后的首页故障页；`TEST_DATABASE_URL` 指向不可达端口时浏览器 E2E 非零退出（不把 SKIP 记成 PASS）。
- [x] 越权 / 隔离（如涉及）：本批不改鉴权与数据归属，沿用 `chat.integration.test.ts` 场景 9 的跨空间隔离用例；本批未重跑集成阶段，见「未运行或跳过的检查及原因」。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| — | 四项修复范围与顺序由用户指定，无需再确认口径 | 用户确认记录 2026-12-29 | — |

## 实现与测试位置

- 代码：
  - 失败语义（修复 4）：`apps/web/src/lib/server-api.ts`（`ApiFailure` / `ApiResult<T>` / `ApiFetchOptions.fetchImpl` 注入点；`getJson` 按状态与解析结果分流；`fetchConversations` 校验 `conversations` 为数组）、新增 `apps/web/src/components/ServiceUnavailable.tsx`（`role="alert"`、说明「这不是登录失效，无需重新登录」）、`apps/web/src/app/page.tsx`、`login/page.tsx`、`chat/page.tsx`（按 `failure` 分流，详情失败渲染故障页）、`apps/web/src/app/chat/ChatDrawer.tsx`（`loadDetail` 错误提示）、`apps/web/src/app/globals.css`（`.service-error` 样式）。
  - 静态检查（修复 3）：新增 `eslint.config.mjs`（`@eslint/js` + `typescript-eslint` + `globals`）；根 `package.json` 加 `lint` 与 devDependencies；`apps/api/package.json`、`apps/web/package.json` 加 `lint`；`ai-eng.config.json` 加 `lint` 阶段并置 `gate.lint.enabled=true`；`pnpm-lock.yaml` 同步（新增 106 包）。ESLint 首轮 5 处告警顺带修净：`apps/api/src/admin-init.ts`、`apps/api/test/integration/auth.integration.test.ts` 删未用导入，`chat.integration.test.ts`、`rate-limiter.test.ts` 改 `const`，`ChatDrawer.tsx` 删除不存在的 `react-hooks/exhaustive-deps` 禁用注释。
  - 浏览器 E2E（修复 1）：新增 `apps/web/test/browser-e2e.mjs`（Node 22 内置 `WebSocket` 连 CDP，本地可控 OpenAI 兼容替身上游，临时测试库重置、API/Web 构建与拉起、Chrome headless 启动与清理）；`apps/web/package.json` 加 `test:browser`、根 `package.json` 加 `test:browser`，`ai-eng.config.json` 加 `browser-e2e` 阶段（`quick: false`）；`.github/workflows/ci.yml` 加「浏览器端到端前置检查」显式定位 Chrome 并写 `CHROME_PATH`；`apps/web/src/app/globals.css` 修窄屏抽屉侧栏被压缩；`apps/web/tsconfig.test.json` 补 `DOM` / `DOM.Iterable` 与 `server-api.ts`。
- 测试：
  - 新增 `apps/web/test/server-api.test.ts`（6 项），Web 单元由 7/7 增至 13/13（`tsc -p tsconfig.test.json && node --test dist-test/test/*.test.js`）。
  - 新增 `apps/web/test/browser-e2e.mjs`，在临时容器 `omnilife-pg-browser-e2e`（`postgres:16-alpine`，`127.0.0.1:55432`）上多次实跑，最终 PASS；前置缺失（无 Chrome / 测试库不可达）以 `assert.ok` 非零退出，`waitFor` 严格判 200。
  - 既有 `apps/web/test/e2e.mjs`（HTTP 级）与 `apps/api/test/**` 断言未改，仅做 lint 兼容的极小的 `const` / 导入清理。
- 文档更新：
  - 决策台账新增 D-033、D-034、D-035（D-034 按审查返修改为「前置缺失非零退出」）。
  - 踩坑台账新增 #11~#17 并更新速查表与主题表（`#17`：门禁按退出码判定，SKIP 后退出 0 会被记为 PASS）。
  - 技术现状（核对日期、质量门禁 8/11 阶段与静态检查口径、域一/域二实现与测试位置、域二 `ApiResult` 与 SSE 限制、证据等级）、旅程地图（J-001~J-004 补浏览器级覆盖与真实联调证据位置）、`scripts/doc-policy.json`（`lint-not-enabled`、`stale-failure-semantics` 两条旧口径扫描规则）、`scripts/markdown-policy.json`（批次路径预登记）。

## 审查记录

- 需求审查：本批为 A 级简版，用户 2026-12-29 的「修复 1 2 3 4」等同确认，未另派独立需求审查；验收场景在同批逐步回填。
- 代码审查：2026-12-29 对未提交工作区改动做一轮独立只读审查，结论「有条件通过」（P0 0、P1 0、P2 6、P3 2），由主会话逐项核实并返修：
  - P2-1：技术现状仍写旧的 `getJson` 失败语义 → 改为 `ApiResult` / D-035，并加 `stale-failure-semantics` 扫描规则。
  - P2-2：浏览器 E2E 缺 Chrome / 测试库时打印 SKIP 后退出 0，会被门禁记为 PASS → 改 `assert.ok` 非零退出，CI 加 Chrome 前置检查，D-034 与踩坑 #17 固化。
  - P2-3：`/chat` 详情请求失败被吞成空会话 → `chat/page.tsx` 按 `detail.failure` 分流；`ChatDrawer.loadDetail` 对非 2xx / catch 设置错误提示。
  - P2-4：焦点圈闭断言不具体 → 计算抽屉内可聚焦元素并精确断言第一/最后一个与循环回归。
  - P2-5：批次记录仍 `draft` 未回填 → 本记录逐节回填，实现提交时置 `reviewed`，实现落地后另起 docs 提交置 `done` 并回填索引。
  - P2-6：200 但结构异常被归一为成功空列表 → `fetchConversations` 判 `!Array.isArray(...)` 为 `unavailable`，单测断言同步更新。
  - P3-1：`waitFor` 以 `<500` 判就绪、故障页等待条件含 `|| ..."欢迎回来"` 过宽 → 改为严格 `status === 200`（含消费响应体）与只认「服务暂时不可用」。
  - P3-2：浏览器逐段增量未覆盖 → 不虚构通过，断言「流式光标 + 空占位变完整回复」，限制如实写入技术现状、旅程地图与踩坑 #15（原因 `待核验`）。
- 交付后复验（2026-12-29，用户明确确认跑全量门禁）：首轮全量门禁 10 阶段 PASS、`browser-e2e` 因页面内 30ms 采样与 CDP `waitFor` 竞态失败（采样只得到 `['']`，但等待条件已见完整回复），由主会话核实为**用例竞态而非产品缺陷**：把采样函数挂到 `window.__recordStreamSample`，取样本时同一次 evaluate 内同步补采最终态再 `clearInterval`；连跑 3 次浏览器 E2E 稳定通过，坑固化为 #18。未放宽任何断言、未把失败阶段记为通过。
- 交付后复验（二）（2026-12-29，用户要求「继续测试，把 SSE 一次性呈现也跑通」）：分层测时序定位到经 rewrite 的响应带 `content-encoding: gzip`——Next 的 `next/dist/compiled/compression` 中间件默认按 `compressible(Content-Type)` 决定是否压缩，`text/event-stream` 也会被压缩，gzip 把小 chunk 缓冲到 `res.end()` 才吐出；直连 API 逐段 +335/+728/+1130/+1546ms 到达，rewrite 侧 +1466ms 一次性给出全部事件（`实测`）。`shouldTransform()` 会跳过 `Cache-Control` 含 `no-transform` 的响应，因此把 SSE 响应头改为 `no-cache, no-transform`（D-036），其余页面/静态资源仍保留 gzip；修复后 rewrite 侧 `content-encoding` 为空、逐段 +239/+633/+1036/+1443ms 到达。浏览器 E2E 断言从「流式光标 + 空占位变完整回复」升级为完整中间态序列 `['', '浏览器', '浏览器流式', '浏览器流式渲染完成']`，连跑 3 次稳定 PASS；断言未放宽，审查 P3-2 至此闭环。踩坑 #15 由第一区移到第二区，原因由 `待核验` 更正为 `实测` 定位（更正留痕于本段），并新增 `sse-buffered-once` 口径扫描规则防回退。
- 未运行或跳过的检查及原因：交付时全量门禁 `node scripts/gate.mjs` 按项目约定未运行（用户当时未明确要求），推送后由 `.github/workflows/ci.yml` 执行；2026-12-29 交付后用户明确要求「停止服务 继续测试」并确认跑全量门禁，已在本机临时 PostgreSQL 容器（`omnilife-pg-full-gate`）上复验，结果见「验证结果」；`pnpm install --frozen-lockfile` 于 2026-12-29 本机核对通过（Lockfile is up to date）。

## 验证结果

- 证据等级：
  - `实测`（2026-12-29 本机，最终代码状态）：`pnpm -r lint` PASS；`pnpm --filter @omnilife/web test:unit` 13/13；`pnpm install --frozen-lockfile` PASS；`TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/omnilife_test pnpm --filter @omnilife/web test:browser` PASS（流式采样形态 `['', '浏览器流式渲染完成']`）；同一命令把 `TEST_DATABASE_URL` 指向 `127.0.0.1:59999` 时以 `AssertionError` 退出 1（前置缺失不留假 PASS）；`node scripts/gate.mjs --quick` 8 阶段全 PASS（API 单元 86/86 含在门禁内）；`check-pitfalls`（共 18 条）、`check-doc-policy`（23 文件 0 命中）、`check-doc-links`（34 文件 0 失效）、`check-md-approval`、`check-req-trace` 均 PASS。交付后返修状态另见下一条。
  - `实测`（2026-12-29 交付后返修的最终代码状态）：浏览器 E2E 连跑 3 次均 PASS（采样形态稳定为 `['', '浏览器流式渲染完成']`）；`TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test node scripts/gate.mjs` 全量门禁 11 阶段全 PASS（集成 55.3s、端到端 42.6s、浏览器端到端 50.5s）；结束后按 `apps/web/.env.local` 重新 `next build` 恢复生产构建、清理临时容器；`check-pitfalls` 18 条、`check-doc-policy`、`check-doc-links` 均 PASS。
  - `实测`（真实服务商联调）：直连非流式 HTTP 200、`OK`、0.429517s；直连流式见多个 `data:` 事件（大量 `reasoning_content`、`content` 为 null）；产品链路 14 `delta` + 1 `done` + 0 `error`，耗时约 1s，落库标题与 2 条消息核对通过；日志与响应无 API Key / 管理员密码回显。凭据取值不写入本记录。
  - `实测`（2026-12-29 交付后复验二，最终代码状态）：分层测时序确认 SSE 压缩缓冲根因与 `no-transform` 修复；浏览器 E2E 连跑 3 次采样形态均为 `['', '浏览器', '浏览器流式', '浏览器流式渲染完成']`；集成测试 `chat.integration.test.ts` 的 `cache-control` 断言同步为 `no-cache, no-transform` 并通过；全量门禁复验结果见下一条。
  - `文档核对`：CI 浏览器前置步骤与 `gate.mjs` 退出码语义、Next `compression` 的 `shouldCompress` / `shouldTransform` 判定均按源码对照确认；踩坑 #15 成因已由 `待核验` 转为 `实测` 定位（D-036）。
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：最终快速门禁 `.ai-eng/reports/gate-20261229T092912834Z.json`（PASS：文档口径 / Markdown 审批 / REQ 追溯 / 文档引用 / 踩坑台账 / 静态检查 / 类型检查 / 单元测试，共 8 阶段，无 SKIP）；接入 lint 后首次 `.ai-eng/reports/gate-20261229T083422275Z.json` 亦为 8 阶段全 PASS；交付后首轮全量门禁 `.ai-eng/reports/gate-20261229T094433919Z.json` 为 FAIL（10 PASS + `browser-e2e` 失败，如实保留）；采样竞态返修后的全量门禁 `.ai-eng/reports/gate-20261229T095258477Z.json` 为 **full PASS，11 阶段全通过、无 SKIP**；SSE 逐段增量跑通后的最终全量门禁 `.ai-eng/reports/gate-20261229T113220241Z.json` 同为 **full PASS，11 阶段全通过、无 SKIP**（集成 55.3s、端到端 41s、浏览器端到端 46.5s，浏览器阶段采样形态为 4 个中间态）；此后首次两次 pre-push 快速门禁 `gate-20261229T113523126Z.json` / `gate-20261229T113537986Z.json` 的 `unit` 阶段偶发 FAIL（exit 1，1.7s / 1.4s，如实保留），单独重跑 `pnpm test:unit`、`gate-20261229T113743604Z.json` 与重跑推送时 `gate-20261229T113826122Z.json` 均 PASS（unit 6.6–6.8s），未用 `--no-verify`；成因 `待核验`，记为踩坑 #19。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：实现与文档 `77652db`（`feat(CR-20261229-quality-gaps): 补浏览器 E2E、真实服务商联调、ESLint 门禁与失败语义`，27 文件）；本记录置 `done` 与回填索引的提交为其后续 docs 提交；采样竞态返修（踩坑 #18）与 SSE 逐段增量跑通（D-036、踩坑 #15 已解决）的提交信息同样含 `CR-20261229-quality-gaps`。
