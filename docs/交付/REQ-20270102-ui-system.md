# REQ-20270102-ui-system 设计系统收口（确认对话框、令牌、焦点圈闭、播报语义与模型引导）

状态：draft
类型：REQ
日期：2027-01-02
流程级别：A 简版（仅 Web 组件、样式、无障碍语义与用户文案；不改 API 契约、数据模型、环境变量与错误码）

## 背景与目标

- 要解决的问题：UI 设计评审（2027-01-02，报告 `ui-design-review.html`）16 项发现中，P0（`562f791`）与 P1（`42d1674`、`2b72fca`）已落地，剩余 P2 设计系统与无障碍债务未收口：13 处原生 `window.confirm` 与夜读界面割裂且文案口径不一（F-03）；19 档字号、中文表单标签用等宽 10.5px（F-12）；`:root` 外仍有 28 处颜色字面量、无表面/圆角/间距令牌、`.inbox-item*` 复制 `.mem-item*`、四个抽屉各写一遍焦点圈闭（F-13）；消息区 `aria-live="polite"` 挂在整块消息列表上、助手身份只靠 emoji（F-14）；模型未配置仍是提示条，未给两步引导卡片与帮助链接（错误矩阵目标 P2）。另 P1 收尾自查发现 `ChatDrawer` 仍有 6 处 catch 用旧文案「网络错误，请稍后再试」、2 处「服务暂时不可用，请稍后重试」、1 处列表加载失败文案未统一，`ServiceUnavailable` 文案与错误矩阵目标不一致，`MEMORY_ERROR_TEXT` 未并入 `messages.ts`。
- 目标结果：原生 `confirm` 归零，统一走自定义确认对话框（标题=动词+对象、正文=后果、按钮=取消+动词、危险主按钮实底 `--danger`，复用焦点圈闭与 Esc）；字号收口为 8 档令牌（中文标签 sans 12px 无字距、元信息下限 11px）；`:root` 外颜色字面量归零并补齐表面/遮罩/阴影/高亮/间距/圆角/`--on-danger` 令牌，`.inbox-item*` 复用 `.mem-item*` 规则；焦点圈闭抽成 `useFocusTrap` hook 供四个抽屉与确认对话框复用；消息区改 `role="log" aria-relevant="additions"` 并补助手/用户 `sr-only` 角色文案；模型未配置改两步引导卡片（标准词 + 三项配置 + 帮助文档链接 + 数据流向说明）；`ChatDrawer` 残留兜底、`ServiceUnavailable` 文案与 `MEMORY_ERROR_TEXT` 一并收口到 `messages.ts`。

## 范围

- 做：
  - 确认对话框（新增 `apps/web/src/components/ConfirmDialog.tsx`、`apps/web/src/lib/confirm-texts.ts`，`layout.tsx` 挂载 Provider）：`ConfirmProvider` + `useConfirm()` 返回 `Promise<boolean>`；`role="alertdialog"`、`aria-modal="true"`、`aria-labelledby`/`aria-describedby`；初始焦点在「取消」、Tab 圈闭、Esc/遮罩/取消关闭并归还焦点；危险操作主按钮 `.btn--danger-solid`（实底 `--danger` + `--on-danger`）；替换 Inbox 3 处、Chat 1 处、Memory 4 处、Manage 5 处共 13 处 `window.confirm`，文案集中到 `confirm-texts.ts`（删除会话按钮「删除会话」，其余用「删除 / 清空收件箱 / 停用 / 导入 / 覆盖导入」）。
  - 焦点圈闭 hook（新增 `apps/web/src/lib/use-focus-trap.ts`）：抽出四个抽屉重复的初始焦点、Esc、Tab 圈闭、`focusin` 拉回、背景滚动锁定、卸载清理；支持 `escapeIgnoreSelector`（重命名输入框 Esc 只取消重命名）、`capture` 嵌套模式（确认对话框在抽屉之上时捕获阶段阻断外层圈闭，Esc 只关确认框）。
  - 字号与令牌（`apps/web/src/app/globals.css`）：新增 8 档字号令牌 `--text-xs/sm/md/lg/xl/2xl/title/display`（11 / 12 / 13 / 14.5 / 18 / 28 / `clamp(22px, 2.4vw, 28px)` / `clamp(34px, 4.8vw, 56px)`）；新增 `--surface-1/--surface-2/--overlay/--shadow-drawer/--highlight-bg/--mask-fade/--on-danger/--radius-xs/--radius-pill/--space-1..6`；`:root` 外颜色字面量全部改为令牌；中文表单标签（`.field-label`、`.mem-field > span`、`.mem-fieldset > legend`）改 sans 12px、去字距；元信息字号下限 11px；`.inbox-list/.inbox-item/.inbox-item-head/.inbox-item-title/.inbox-content` 复用 `.mem-*` 规则；新增 `.confirm-*`、`.sr-only`、`.model-guide*` 样式。
  - 播报语义（`ChatDrawer.tsx`）：`.chat-messages` 改 `role="log" aria-live="polite" aria-relevant="additions" aria-atomic="false"`；每条消息角色列视觉部分 `aria-hidden`，补 `<span className="sr-only">你</span>` / `助手 · <名称>`。
  - 模型未配置引导卡片（`ChatDrawer.tsx`、`messages.ts`）：`configMissing` 时展示 `.model-guide` 两步卡片——①「模型服务尚未配置」标准词 + 说明；② 具体三项配置（`MODEL_BASE_URL` / `MODEL_API_KEY` / `MODEL_NAME`，手动部署写 `apps/api/.env`，Docker Compose 写根目录 `.env`）与「重启 API 后刷新本页」；帮助文档链接（仓库 `HELP.md`）与一句数据流向说明；输入框仍禁用。
  - 文案收口（`messages.ts`、`memory-types.ts`、`ChatDrawer.tsx`、`ServiceUnavailable.tsx`）：`MEMORY_ERROR_TEXT`、`SERVICE_UNAVAILABLE_TEXT`、`UNKNOWN_ACTION_ERROR_TEXT`、`NETWORK_ERROR_TEXT` 统一由 `messages.ts` 导出，`memory-types.ts` 兼容再导出；`ChatDrawer` 6 处 catch 改 `NETWORK_ERROR_TEXT`、2 处服务不可用改 `SERVICE_UNAVAILABLE_TEXT`、列表加载失败改场景化兜底；`ServiceUnavailable` 文案改「后端暂时没响应，你的登录还在。稍等几秒再试一次。」。
  - 测试：新增 `apps/web/test/confirm-texts.test.ts`；`messages.test.ts` 补 `MEMORY_ERROR_TEXT` 与引导卡片步骤断言；`e2e.mjs` 更新未配置提示、消息区 `role="log"`、`sr-only` 断言；`browser-e2e.mjs` 13 处原生对话框改用点击确认框、记录原生对话框出现次数为 0，补确认框文案/焦点/取消/Esc 嵌套、引导卡片、`role="log"`、字号与颜色令牌断言。
  - 文档：设计系统、错误与降级矩阵、界面用词表、AI交互模式、风格设计、术语表、决策台账（新增 D-075）、技术现状、旅程地图、交付索引与批次记录；P1 批次补记残留文案修正。
- 不做：
  - 不改 API、数据模型、迁移、环境变量与错误码；不新增独立 `/help` 页面（引导卡片链接到仓库 `HELP.md`）；不做收件箱未读筛选 UI；不改抽屉结构与 P0/P1 已定的布局口径；不做全站间距全面重排（间距令牌先用于新组件与相邻改动处）。

## 设计增量

- 新增实体与归属：无数据实体；新增前端公共件 `ConfirmProvider`/`useConfirm`（`apps/web/src/components/ConfirmDialog.tsx`）、确认文案模块（`apps/web/src/lib/confirm-texts.ts`）、焦点圈闭 hook（`apps/web/src/lib/use-focus-trap.ts`），归属 Web 公共件。
- 是否复用 AI 网关：不涉及。
- 新增错误码与用户文案：不新增错误码；新增确认对话框文案与模型未配置引导卡片步骤文案（沿用标准词「模型服务尚未配置」与错误矩阵目标句）。
- 复用的 AI 交互模式 / 设计系统组件：复用抽屉焦点圈闭模式（抽成 hook）、`.btn`/`.btn--ghost`/`.btn--danger`/`.notice`、`:root` 令牌；新增确认对话框、引导卡片、`sr-only` 与字号/表面/圆角/间距令牌。
- 是否更新专项设计文档：更新设计系统、错误与降级矩阵、界面用词表、AI交互模式、风格设计、术语表、决策台账、技术现状与旅程地图。

## 口径与依据

- 业务规则：沿用 D-032（对话抽屉）、D-035（服务故障不伪装成登录失效）、D-061（管理界面错误映射）、D-063～D-068（收件箱）、D-074（界面信息架构与错误文案收口）；本批落地记录 D-075。
- 设计依据：[设计系统](../设计/设计系统.md)、[风格设计](../设计/风格设计.md)、[错误与降级矩阵](../设计/错误与降级矩阵.md)、[界面用词表](../设计/界面用词表.md)、[AI交互模式](../设计/AI交互模式.md)、[隐私与信任设计](../设计/隐私与信任设计.md)。
- 涉及术语：以[术语表](../台账/术语表.md)为准——确认对话框（新增）、模型未配置引导（新增）、对话抽屉、收件箱、模型服务。

## 验收场景

- [ ] 场景 1（确认对话框）：代码中 `window.confirm` = 0；浏览器 E2E 全程未触发原生 JavaScript 对话框；删除会话/收件箱条目/批量删除/清空收件箱/记忆条目/记忆文档/知识页/记忆导入（普通与覆盖）/停用助手/删除技能/技能导入（普通与覆盖）/删除 MCP 服务/删除定时任务共 13 处均弹出 `.confirm-dialog`（`role="alertdialog"`、`aria-modal="true"`），标题为动词+对象、正文说清后果、按钮为「取消」+ 动词；危险操作主按钮计算背景为 `--danger`、文字为 `--on-danger`；取消或 Esc 不执行操作并归还焦点；抽屉上弹出时 Esc 只关确认框不关抽屉。
- [ ] 场景 2（字号与令牌）：`globals.css` 字号声明全部使用 `var(--text-*)` 且档位 ≤ 8；`:root` 外颜色字面量（`#hex`/`rgb()`/`rgba()`）计数 = 0；中文表单标签 `.mem-field > span` 计算字体为 sans、12px、字距 0；元信息类字号 ≥ 11px；`.inbox-item*` 复用 `.mem-*` 规则无重复声明。
- [ ] 场景 3（焦点圈闭 hook）：四个抽屉与确认对话框均经 `useFocusTrap`；抽屉打开初始焦点在关闭按钮、Tab/Shift+Tab 圈闭、焦点落到外部被拉回、关闭后归还触发元素、背景滚动锁定；行为与改动前一致。
- [ ] 场景 4（播报语义）：`.chat-messages` 具 `role="log"`、`aria-live="polite"`、`aria-relevant="additions"`；用户消息含 `.sr-only`「你」，助手消息含 `.sr-only`「助手 · <名称>」；视觉角色 emoji 标 `aria-hidden="true"`；`.sr-only` 视觉隐藏但可被读屏读取。
- [ ] 场景 5（模型未配置引导卡片）：未配置模型时 `/chat` 渲染 `.model-guide`（`role="status"`），含「模型服务尚未配置」、三步配置项（`MODEL_BASE_URL` / `MODEL_API_KEY` / `MODEL_NAME`）、重启提示、帮助文档链接（`HELP.md`）与数据流向说明；输入框与发送按钮禁用；不再出现裸 `.notice` 提示条。
- [ ] 场景 6（文案收口）：`apps/web/src` 不再出现「网络错误，请稍后再试」「服务暂时不可用，请稍后重试」；`MEMORY_ERROR_TEXT`、`SERVICE_UNAVAILABLE_TEXT`、`UNKNOWN_ACTION_ERROR_TEXT`、`NETWORK_ERROR_TEXT` 由 `messages.ts` 单一导出并被 `memory-types.ts` 再导出；`ServiceUnavailable` 展示「后端暂时没响应，你的登录还在。稍等几秒再试一次。」；`confirm-texts.test.ts` 与 `messages.test.ts` 覆盖确认文案、记忆错误文案与引导卡片步骤。
- [ ] 场景 7（兼容与回归）：快速门禁与全量门禁（含 E2E、浏览器 E2E）通过；抽屉互斥与焦点归还、窄屏会话列表折叠、收件箱筛选折叠与批量操作、导出、工具确认等既有行为不变。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| P2 范围 | 按评审报告 P2 剩余五项（F-03/F-12/F-13/F-14 + 模型未配置引导卡片）一次落地，并顺带修正 P1 残留兜底文案、`ServiceUnavailable` 文案与 `MEMORY_ERROR_TEXT` 合并 | 用户在 P1 收尾后回复「继续」；错误矩阵与 AI交互模式已写明目标 | 按默认建议执行（2027-01-02「继续」） |
| 确认对话框实现方式 | 全局 `ConfirmProvider` + `useConfirm()` 返回 `Promise<boolean>`，文案集中 `confirm-texts.ts`；危险主按钮实底 `--danger`，初始焦点在「取消」 | 13 处调用分散在四个抽屉与面板，全局 Provider 只渲染一个模态；风格设计目标「取消 / 删除会话」 | 按默认建议执行（2027-01-02「继续」） |
| 帮助文档链接 | 引导卡片链接到仓库 `HELP.md`（GitHub 主仓库），不新增独立 `/help` 页面 | 自托管者即部署者，帮助文档在仓库根；避免在 Web 内复制 HELP 正文 | 按默认建议执行（2027-01-02「继续」） |
| 字号档位 | 8 档令牌：11 / 12 / 13 / 14.5 / 18 / 28 / `clamp(22px, 2.4vw, 28px)` / `clamp(34px, 4.8vw, 56px)` | 评审建议 7 档 + 入口标题档；8 档覆盖现有 19 档且满足「档位 ≤ 8」验收 | 按默认建议执行（2027-01-02「继续」） |

## 实现与测试位置

- 代码：待回填
- 测试：待回填
- 文档更新：待回填

## 审查记录

- 需求审查：待回填
- 代码审查：待回填
- 未运行或跳过的检查及原因：待回填

## 验证结果

- 证据等级（实测 / 文档核对 / 待核验）：待回填
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：待回填
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：待回填
