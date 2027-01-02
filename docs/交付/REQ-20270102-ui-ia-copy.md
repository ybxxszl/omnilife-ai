# REQ-20270102-ui-ia-copy 界面信息架构收敛与错误文案收口（P1）

状态：done
类型：REQ
日期：2027-01-02
流程级别：A 简版（仅 Web 界面结构、样式与用户文案；不改 API 契约、数据模型、环境变量与错误码）

## 背景与目标

- 要解决的问题：UI 设计评审（2026-01-02，报告 `ui-design-review.html`）指出 16 项问题；P0 一致性 7 项已由 `562f791` 修复。剩余 P1 四项信息架构问题与一项文案问题未收口：首页首屏放不下且同一入口出现三次（顶栏、01 卡片、右侧悬浮按钮）；对话抽屉头部三层叠加、侧栏头部折行、窄屏首屏被会话列表占掉一半；收件箱 10 个控件平铺、低频筛选常驻；助手与定时任务列表暴露 slug / 排序 / 人格字数 / cron 前缀等工程信息；`ChatDrawer` 与 `LoginForm` 各有一份 `ERROR_TEXT`，20 处「请稍后再试」兜底与错误矩阵目标文案不一致。
- 目标结果：首页收敛为 3 个行动入口 + 1 条空间与账号摘要条，1440×900 首屏完整，移除右侧悬浮入口；对话抽屉去 overline、加宽、侧栏标题中文化，≤820px 会话列表默认折叠；收件箱任务与时间筛选折叠进「筛选」开关（默认收起）；助手与定时任务列表只展示用户语言；新增 `apps/web/src/lib/messages.ts` 统一登录与对话错误文案并按错误矩阵替换兜底文案；同步设计文档、错误矩阵现状、术语表、决策台账、技术现状、旅程地图、交付索引与相关测试。

## 范围

- 做：
  - 首页（`HomeView.tsx`、`globals.css`）：3 张行动卡（01 对话中心 / 02 记忆管理 / 03 平台管理）+ `.home-meta` 空间与账号摘要条（工作空间名、当前空间、账号、登录方式、已登录）；移除 02 个人空间与 03 账号卡；移除 `.chat-fab` 及其样式与「抽屉打开时隐藏悬浮按钮」逻辑；保留顶栏四个入口与「退出登录」。
  - 对话抽屉（`ChatDrawer.tsx`、`globals.css`）：四个抽屉头部去掉 `OmniLife AI` overline；抽屉宽 `min(860px, 100vw)`、侧栏 280px；侧栏标题改为「会话」；≤820px 时侧栏头新增「会话列表」切换按钮（`aria-expanded`），会话列表与空态默认折叠。
  - 收件箱（`InboxDrawer.tsx`、`globals.css`）：任务筛选与开始/结束时间包进可折叠区，工具条新增「筛选」开关（`aria-expanded`、已应用高级筛选时显示数量），默认收起；关键词、搜索、清空条件、未读计数、全部标为已读、导出、清空收件箱保持可见；勾选后的批量删除仍随勾选出现。
  - 平台管理（`AgentsPanel.tsx`、`ScheduledTasksPanel.tsx`）：助手列表元信息去掉 `slug ·`、`排序 N`、`人格 x/y/z 字`；定时任务列表去掉 `cron ·` 前缀；表单 cron 说明改为示例优先的措辞。
  - 错误文案（新增 `apps/web/src/lib/messages.ts`、`LoginForm.tsx`、`ChatDrawer.tsx`、`test/messages.test.ts`）：按错误与降级矩阵统一 `ERROR_TEXT`、`tooManyAttemptsText`、`NETWORK_ERROR_TEXT`、`GENERIC_ERROR_TEXT`；登录读取 `Retry-After` 换算分钟；模型未配置提示改为「模型服务尚未配置：按帮助文档配好三项配置并重启 API，就能开始对话了。」（保留「模型服务尚未配置」标准词）。
  - 测试：新增 `apps/web/test/messages.test.ts`；更新 `apps/web/test/e2e.mjs`（首页入口与 `/chat`、`/memory` 不再断言 `.chat-fab`）与 `apps/web/test/browser-e2e.mjs`（入口改用顶栏「对话中心」、收件箱筛选先展开「筛选」、窄屏会话列表折叠断言）。
- 不做：
  - 不改 API、数据模型、迁移、环境变量与错误码；不做自定义 ConfirmDialog、字号令牌体系、`aria-live` 语义调整与模型未配置引导卡片（留 P2）；不做收件箱未读筛选 UI；不改记忆/平台管理抽屉的标签页结构；不改 P0 已完成的危险色、控件高度、焦点轮廓与热区规则。

## 口径与依据

- 业务规则：沿用 D-032（对话抽屉）、D-035（服务故障不伪装成登录失效）、D-063～D-068（收件箱）、D-061（管理界面错误映射）；本批落地记录 D-074。
- 设计依据：[设计系统](../设计/设计系统.md)、[风格设计](../设计/风格设计.md)、[错误与降级矩阵](../设计/错误与降级矩阵.md)、[界面用词表](../设计/界面用词表.md)、[产品原则](../设计/产品原则.md)。
- 涉及术语：以[术语表](../台账/术语表.md)为准——对话抽屉（本批更新入口描述）、个人空间、会话列表、收件箱。

## 验收场景

- [x] 场景 1（首页收敛）：1440×900 下首页 `scrollHeight ≤ 900`，展示 3 张行动卡与 1 条空间/账号摘要条，含「个人空间」「打开记忆管理」「打开平台管理」「展开对话」「欢迎回来」；页面不存在 `.chat-fab`；顶栏与 01 卡片可打开对话抽屉。
- [x] 场景 2（对话抽屉）：抽屉宽 `min(860px,100vw)`、侧栏 280px；侧栏标题为「会话」且头部不折行；390×844 下会话列表默认折叠、首条消息顶部 y ≤ 300，点「会话列表」可展开；桌面端列表常显。
- [x] 场景 3（收件箱筛选折叠）：默认只显示关键词、搜索、清空条件与「筛选」开关；展开后可设任务与时间范围，应用后开关显示数量；校验与清空条件行为不变。
- [x] 场景 4（去掉工程信息）：助手列表不出现 `slug ·`、`排序`、`人格 x/y/z 字`；定时任务列表不出现 `cron ·` 前缀。
- [x] 场景 5（错误文案）：`messages.ts` 单测覆盖全部错误码与 `Retry-After` 换算；登录 TOO_MANY_ATTEMPTS 展示「密码试错次数有点多，约 X 分钟后再试吧。」；对话 NOT_FOUND / GENERATION_IN_PROGRESS / 模型未配置按矩阵文案；前端不再出现「请稍后再试」兜底。
- [x] 场景 6（兼容与回归）：快速门禁与全量门禁（含 E2E、浏览器 E2E）通过；`/chat`、`/memory`、`/manage`、`/inbox` 直达与抽屉互斥、焦点归还不变。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| P1 范围 | 按评审报告 P1 五项（F-04/F-05/F-06/F-07/F-15）一次落地 | 用户在评审报告后回复「继续」 | 按默认建议执行（2027-01-02「继续」） |
| 是否移除右侧悬浮对话按钮 | 移除，入口收敛为顶栏「对话中心」与首页 01 卡片 | 首页收敛后一屏可放下，无需滚动期悬浮入口；评审 F-04/F-02 | 按默认建议执行（2027-01-02「继续」） |
| 文案收口方式 | 新增 `apps/web/src/lib/messages.ts` 统一映射并补单测 | 错误矩阵现状已明确目标：收口到 `messages.ts` 并单测覆盖 | 按默认建议执行（2027-01-02「继续」） |

## 实现与测试位置

- 代码：`apps/web/src/app/HomeView.tsx`（3 张行动卡 + `.home-meta` 摘要条，移除 02/03 卡与 `.chat-fab`）、`apps/web/src/app/chat/ChatDrawer.tsx`（去 overline、侧栏「会话」、窄屏 `.chat-side-toggle` 折叠开关、`messages.ts` 错误文案）、`apps/web/src/app/memory/MemoryDrawer.tsx` / `manage/ManageDrawer.tsx` / `inbox/InboxDrawer.tsx`（去 overline；收件箱「筛选」折叠区与已应用数量）、`apps/web/src/app/manage/AgentsPanel.tsx`（去 slug / 排序 / 人格字数）、`apps/web/src/app/manage/ScheduledTasksPanel.tsx`（去 `cron ·` 前缀，说明改示例优先）、`apps/web/src/app/login/LoginForm.tsx`（统一文案与 `Retry-After` 换算）、`apps/web/src/lib/messages.ts`（新增统一错误文案）、`apps/web/src/app/globals.css`（抽屉宽 860 / 侧栏 280、`.chat-side-*`、`.inbox-adv-filters` / `.inbox-filter-toggle`、`.home-meta`）
- 测试：`apps/web/test/messages.test.ts`（新增 6 用例）、`apps/web/test/e2e.mjs`（首页入口、`/chat` 侧栏标题、`/memory` 无 `.chat-fab`）、`apps/web/test/browser-e2e.mjs`（顶栏入口替代 `.chat-fab`、收件箱筛选展开与数量、窄屏会话列表折叠与首条消息位置）
- 文档更新：`docs/设计/设计系统.md`（移除悬浮入口、首页摘要条与对话抽屉 860/280/窄屏折叠、收件箱筛选折叠区、抽屉头去 overline）、`docs/设计/界面用词表.md`（对话入口表述、会话列表开关、筛选与筛选（N））、`docs/设计/错误与降级矩阵.md`（文案收口 `messages.ts`、`MODEL_NOT_CONFIGURED` 标准词与现状）、`docs/台账/决策台账.md`（新增 D-074）、`docs/台账/术语表.md`（对话抽屉、收件箱、记忆管理/平台管理卡片编号）、`docs/现状/技术现状.md`（目录结构、域二/域十一/域十二入口与收件箱描述、运行记录）、`docs/现状/旅程地图.md`（J-001 错误文案单测、J-003 入口与窄屏折叠）、`docs/交付/README.md`（索引追加）、本批次记录与工作日志。

## 审查记录

- 需求审查：P1 五项（F-04/F-05/F-06/F-07/F-15）范围与 3 项待确认问题（P1 范围、移除右侧悬浮入口、`messages.ts` 收口）已在骨架按默认建议一次确认；不改 API、数据模型、环境变量与错误码；首页 3 入口 + 摘要条、抽屉加宽与窄屏折叠、收件箱筛选折叠、去工程信息、错误文案收口均与错误矩阵与界面用词表一致。
- 代码审查：自审通过。首页 3 张行动卡复用 `.entry--action`，摘要条 `.home-meta` 只读且窄屏可折行，`.chat-fab` 标记与样式全部移除（测试断言不存在）；抽屉头四个抽屉统一去掉 overline，`.drawer-head` 改垂直居中；对话抽屉 `.chat-side-toggle` 不带 `.btn--small` 以保持 `.chat-side-head .btn--small` 唯一命中「新建会话」，窄屏用 `hidden`/`is-open` 控制 `.chat-side-body` 且桌面端由 CSS 常显，`aria-expanded`/`aria-controls` 完整；收件箱 `#inbox-adv-filters` 始终渲染并以 `hidden` 折叠，`.inbox-adv-filters[hidden] { display: none; }` 防止网格覆盖，`advancedFilterCount` 只统计已应用的任务与时间范围，清空条件仍重置全部输入与已应用值；助手与定时任务列表只删展示字段，不删接口字段，定时任务移除未使用的 `formatTaskSchedule` 导入；`messages.ts` 纯函数无副作用，`ChatDrawer`/`LoginForm` 全部错误路径改经 `errorText`/`tooManyAttemptsText` 与场景化兜底，`Retry-After` 非法时回退 1 分钟；`messages.test.ts` 覆盖全部错误码、回退与换算边界。
- 未运行或跳过的检查及原因：无（全量门禁 11 阶段已运行；首次全量因 `e2e.mjs` 未配置提示断言仍检查环境变量名与浏览器窄屏首条消息 y=316.5 未过，已分别改为检查「按帮助文档配好三项配置并重启 API」并收紧窄屏抽屉头/侧栏/主区/消息区上边距后复跑通过）。

## 验证结果

- 证据等级（实测 / 文档核对 / 待核验）：`实测`（单元、集成、E2E、浏览器 E2E 与全量门禁本机实际运行通过；临时 PostgreSQL 16 容器 `omnilife-pg-p1` + 本机 Chrome；另用静态还原页无头 Chrome 量测：1440×900 首页 `scrollHeight` 900、抽屉宽 860 / 侧栏 280、390×844 侧栏折叠高 47 且首条消息顶部 y=235、收件箱默认可见输入框仅关键词 1 个）。
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：全量门禁 11 阶段 PASS `gate-20270102T132756198Z.json`（API 单元 307、Web 单元 50、集成 122、E2E、浏览器 E2E）；回填后快速门禁 `gate-20270102T133037834Z.json`（8 阶段 PASS）。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：预登记 `a46a8af`、骨架 `b7231ae`、实现与测试 `42d1674`、文档与回填（本批）。
- 后续补记（2027-01-02 REQ-20270102-ui-system）：本批遗留的 `ChatDrawer` 6 处 catch 旧文案「网络错误，请稍后再试」、2 处「服务暂时不可用，请稍后重试」、会话列表加载失败兜底、`ServiceUnavailable` 文案与 `MEMORY_ERROR_TEXT` 合并已由后续批次收口到 `messages.ts`（D-075）；错误矩阵与本批范围中「引导卡片、确认对话框留 P2」的差距已同步关闭。
