# BUG-20270102-ci-browser-e2e-inbox-race CI 浏览器端到端用例在收件箱筛选步骤超时

状态：done
类型：BUG
日期：2027-01-02
流程级别：B 级（预期明确的缺陷：浏览器 E2E 用例竞态导致 CI 全量门禁 `browser-e2e` 阶段失败，不改产品逻辑）

## 背景与目标

- 现象：GitHub Actions 全量门禁在 `browser-e2e` 阶段失败（run 111，commit `f082b01`），报错 `Error: 等待页面条件超时：时间范围无匹配空态（最后取值 false；页面 http://127.0.0.1:<port>/inbox | fab=true | drawer=false | ready=complete ...）`（`实测`）。
- 复现：本机在临时用例副本里对 `/api/inbox?...` 列表请求注入 400ms 延迟（不改产品代码），同样在 `时间范围无匹配空态` 超时，页面快照与 CI 一致（`实测`）；修复过程中正常时序下又在 `收件箱搜索无结果空态` 偶发超时一次（`实测`）。
- 预期及依据：浏览器 E2E 的等待必须落在「上一轮请求完成 / 受控输入已提交」之后；产品在加载中禁用搜索按钮是既定行为（`InboxDrawer.tsx` 的 `disabled={loading}`），测试不应把这个正常行为当成缺陷。
- 根因：点击搜索后 `appliedQuery` 同步提交，`<mark>` 高亮与旧列表立即渲染，此时 `/api/inbox` 请求可能仍在进行、`.inbox-search-btn` 处于 `loading` 禁用态。用例在高亮条件刚成立时立刻设置开始时间并再次点击搜索，点击落在禁用按钮上被吞掉，时间筛选从未提交，等待「没有找到匹配的收件箱内容。」超时。另一条同源路径是 `cdp.fill` 或原生 setter 改值后受控输入状态尚未提交就点击，`submitSearch` 闭包读到旧值，提交了上一轮查询。
- 影响：仅影响测试用例稳定性与 CI 全量门禁结果，不涉及产品逻辑、接口与数据。

## 范围

- 做：`apps/web/test/browser-e2e.mjs` 新增 `Cdp.settle()`（让出两帧，最多 100ms 兜底），`fill`/`typeText`/`setInboxInput` 之后等待受控输入提交；8.59d 关键词搜索点击后先等 `/api/inbox?` 且带 `q=` 的请求完成（Resource Timing 条目出现）与搜索按钮恢复可点，再断言高亮并继续后续步骤。
- 不做：不改产品代码/接口/CSS；不改门禁阶段、CI 配置与超时阈值；不放宽既有断言。

## 验收场景

- [x] 场景 1（原失败路径）：临时副本对 `/api/inbox?...` 请求注入 400ms 延迟，修复前复现 `等待页面条件超时：时间范围无匹配空态`；修复后同一慢速副本通过（`实测`）。
- [x] 场景 2（正常时序稳定性）：修复后在正常时序连续运行 `pnpm --filter @omnilife/web test:browser` 2 次均通过（耗时 83s、108s，含构建；`实测`）。
- [x] 场景 3（受控输入提交）：`fill`/`typeText`/`setInboxInput` 后等待两帧（rAF，100ms 兜底），headless 实测 rAF 路径生效（约 13ms，`实测`）。
- [x] 场景 4（不改变产品语义）：产品代码与既有断言未改；`pnpm -r lint`、快速门禁 8 阶段通过（`实测`）。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| — | — | 用户报告 CI 失败与报错信息，按 B 级缺陷修复，无需额外确认 | — |

## 实现与测试位置

- 代码（仅测试用例）：`apps/web/test/browser-e2e.mjs`——`Cdp.settle()`（rAF 两帧 + 100ms 兜底）、`Cdp.fill`/`Cdp.typeText` 调用 `settle`、8.59d `setInboxInput` 调用 `settle`、关键词搜索点击后新增 `关键词搜索请求完成` 等待（`performance.getEntriesByType("resource")` 出现 `/api/inbox?` 且 `q=` 条目，同时 `.inbox-search-btn` 非禁用）。
- 文档：`docs/台账/踩坑台账.md` #24、速查表与主题表；`docs/交付/README.md` 索引；本记录；路径预登记见 `scripts/markdown-policy.json`（提交 `69bfa8a`）。
- 测试：无新增产品测试；以浏览器 E2E 本身与临时慢速副本（本地注入 `fetch` 延迟，未入库）验证。

## 审查记录

- 需求审查：B 级不要求。
- 代码审查：自审（同轮）。对照 `apps/web/src/app/inbox/InboxDrawer.tsx` 的 `submitSearch` 与 `disabled={loading}` 确认根因；改动只在测试用例，无产品行为变化；`settle` 用 rAF + 100ms 超时兜底，避免 headless 无帧时卡死（实测 rAF 生效）；慢速副本仅本地验证未入库。
- 未运行或跳过的检查及原因：全量门禁本机未运行（本次只改浏览器 E2E 用例，按项目约定日常只跑快速门禁与定向浏览器 E2E，推送后由 CI 执行；CI run 113 已通过）；gitee 远端已推送（`d965602`）。

## 验证结果

- 证据等级：`实测`（复现、修复后慢速/正常时序运行、快速门禁均为 2027-01-02 本机实测；CI 失败为远端运行记录）。
- 定向实测：
  - 修复前慢速复现：临时副本注入 400ms 延迟 → `Error: 等待页面条件超时：时间范围无匹配空态`，快照 `.../inbox | fab=true | drawer=false | ready=complete`，与 CI 报错一致。
  - 修复后：慢速副本（400ms 延迟）1 次通过；正常时序连续 2 次通过（83s、108s）。期间未加 `settle` 前正常时序曾在 `收件箱搜索无结果空态` 偶发超时 1 次，加入 `settle` 后未再复现。
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：快速门禁 8 阶段 PASS `gate-20270102T120426017Z.json`（此前 `gate-20270102T120154704Z.json`、`gate-20270102T120319426Z.json` 同为 8 阶段 PASS；`check-pitfalls` 24 条、`check-doc-policy` 34 文件 0 命中、`check-doc-links` 73 文件 0 失效、`check-md-approval`、`check-req-trace` 33 个 done 批次均 PASS）；全量门禁本机未运行，推送后由 `.github/workflows/ci.yml` 执行。
- CI 远端实测：GitHub Actions run 113（commit `d965602`，含本批用例修复）全量门禁 `SUCCESS`（5m 5s）；修复前同一用例 run 111 失败、仅预登记路径的 run 112（用例代码未变）通过，佐证原失败为用例时序偶发（`实测`，2027-01-02）。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：预登记 `69bfa8a`；骨架 `785edb0`；用例修复、台账与记录回填 `55d7326`；置 done 与索引回填提交信息含 `BUG-20270102-ci-browser-e2e-inbox-race`。
