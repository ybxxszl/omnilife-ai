# BUG-20261228-dev-web-stale-next next dev 复用生产构建 .next 报模块缺失

状态：reviewed
类型：BUG
日期：2026-12-28
流程级别：B 级（预期明确的缺陷：本地一键启动脚本在存在生产构建产物时启动报错）

## 背景与目标

- 现象：执行过 `pnpm --filter @omnilife/web build` 或 `pnpm --filter @omnilife/web test:e2e` 之后再运行 `pnpm dev:web`，访问 `/login` 抛出运行时错误 `Cannot find module './103.js'`（`Require stack: apps/web/.next/server/webpack-runtime.js` → `.../app/login/page.js`）。
- 复现：`pnpm --filter @omnilife/web build`（或跑 E2E）后执行 `pnpm dev:web`，浏览器打开 `http://localhost:3000/login`（`实测`，2026-12-28）。
- 预期及依据：本地一键启动承诺 `pnpm dev:web` 开箱可用，不应因上一次 `next build` / E2E 的残留产物而失败；Next 在 dev 与 build 间切换前需清理 `.next`；同类问题见踩坑台账 #9（E2E 覆盖本地构建）。
- 根因：`next dev` 与 `next build` / E2E 共用 `apps/web/.next`。生产构建会写 `apps/web/.next/BUILD_ID`，`startWeb()` 启动前未检查该标记，dev 在混合产物上启动后 webpack-runtime 引用的 chunk 已不存在。
- 影响：仅影响本地开发启动（不影响生产构建、数据与已部署服务）；每次 build / E2E 之后必现，需手工删除 `.next` 才能恢复。

## 范围

- 做：`scripts/dev.mjs` 的 `startWeb()` 在端口检查通过后、启动 `next dev` 前，若存在 `apps/web/.next/BUILD_ID` 则清理 `.next` 并打印提示；`HELP.md` / `HELP.en.md` §3.4 与 §8 同步；踩坑台账 #10；本记录与交付索引。
- 不做：不改 `next build`、E2E 的构建方式与产物位置；不碰业务代码、接口、数据模型；不处理 Next 其他缓存（`.turbo` 等）；直接运行 `pnpm --filter @omnilife/web dev`（不经 `dev.mjs`）不在守卫范围，已在 HELP 注明需手动删 `.next`。

## 验收场景

- [x] 场景 1（清理后启动）：写入 `apps/web/.next/BUILD_ID` 模拟生产构建残留后运行 `node scripts/dev.mjs web`，日志打印「检测到生产构建产物（apps/web/.next/BUILD_ID），清理后启动开发服务器…」，随后 `BUILD_ID` 文件不存在，`GET /login` 返回 200（`实测`）。
- [x] 场景 2（未登录跳转与页面回归）：开发服务器下 `GET /`、`/chat`、`/model` 返回 307 并跳转 `/login?redirect=...`，`GET /login` 返回 200，API `GET /api/health` 返回 200（`实测`）。
- [x] 反向 / 边界（`文档核对`，`scripts/dev.mjs` 对照）：无 `.next` 或仅有 dev 产物时 `BUILD_ID` 不存在，不触发清理；端口占用检查在清理之前，不误删产物；清理改为先原子改名再删除，改名失败时原目录不变并退出（退出码 1），残留临时目录删除失败仅告警不阻塞启动。未做权限失败的手工实测。
- [x] 文档同步：HELP 中英 §3.4 说明与 §8 排障行、踩坑台账 #10、速查表与本记录一致。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| — | — | B 级缺陷修复，按预期直接处理，无需确认 | — |

## 实现与测试位置

- 代码：`scripts/dev.mjs`（`startWeb()` 清理守卫：存在 `apps/web/.next/BUILD_ID` 时先 `renameSync` 再 `rmSync` 清理）。
- 文档：`HELP.md`、`HELP.en.md`（§3.4、§8）、`docs/台账/踩坑台账.md`（#10 与速查表）、`docs/交付/README.md`；路径预登记见基线提交 `ce03692`（`scripts/markdown-policy.json`）。
- 测试：脚本无自动化用例；以定向实测（场景 1、2）与快速门禁为准。
- 判定边界：以 `BUILD_ID` 是否存在判定是否需要清理；若 `next build` 中途失败未写出 `BUILD_ID`（`.next` 已被清空）或另一端口同时运行 dev/build，守卫不会介入，按常规手工清 `.next` 处理。

## 审查记录

- 需求审查：B 级不要求。
- 代码审查：通过（2026-12-28，独立只读审查；无 P0/P1，P2×3、P3×4）。
  - P2 已修：清理改为先原子改名再删除（避免半删除后 `BUILD_ID` 消失导致重跑不再触发清理，残留目录删除失败改为告警不阻塞）；HELP §3.4 注明直接 `pnpm --filter @omnilife/web dev` 不经守卫需手动删 `.next`；边界验收项按证据等级如实标注（未实测项写 `文档核对`）。
  - P3 已修：台账速查表补 #10（已解决）；收敛台账末尾空行；记录注明预登记见 `ce03692` 与判定边界；回填验证结果与审查记录。
  - 已核对维度：检查顺序（env → 端口 → 清理 → 启动）与清理作用范围（仅固定 `apps/web/.next`）、dev 重启无误删、失败退出码、文档/台账一致性、台账编号连续与分区状态、技术现状未描述 `dev:web`（无过时口径）、`scripts/doc-policy.json` 无需新扫描规则。
  - 未核对或无法核对：审查方未运行门禁、构建与测试，复用开发定向实测与既有门禁报告。
- 未运行或跳过的检查及原因：lint 未接入（配置显式 SKIP）；全量门禁与 E2E 未运行（改动仅本地启动脚本与文档，未触及 API/Web 业务代码，按默认约定只跑快速门禁）。

## 验证结果

- 证据等级（实测 / 文档核对 / 待核验）：场景 1、2 与门禁为 `实测`（2026-12-28 本机）；反向/边界为 `文档核对`（对照 `scripts/dev.mjs` 分支与 `fail()` 退出码），未做权限失败手工实测。
- 定向实测：写入 `apps/web/.next/BUILD_ID` 后运行 `node scripts/dev.mjs web`，日志输出「检测到生产构建产物（apps/web/.next/BUILD_ID），清理后启动开发服务器…」，随后 `apps/web/.next/BUILD_ID` 不存在，`GET http://127.0.0.1:3000/login` 200；`GET /`、`/chat`、`/model` 未登录返回 307 → `/login?redirect=...`；`GET http://127.0.0.1:3001/api/health` 返回 `{"status":"ok"}`。
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：`node scripts/gate.mjs --quick` **PASS**（`gate-20261228T135931281Z.json`，7 阶段 PASS + lint 显式 SKIP）；全量门禁未运行。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：提交信息含 `BUG-20261228-dev-web-stale-next`（本记录提交与置 done 提交）。
