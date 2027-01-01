# REQ-20270101-remember-command 对话内「记住」指令（显式保存私有记忆与当日日记）

状态：done
类型：REQ
日期：2027-01-01
流程级别：B 标准（对话消息解析与确定性回复、记忆写入事务、单元/集成/E2E 与文档同步；不新增数据表、迁移、环境变量与错误码）

## 背景与目标

- 要解决的问题：设计约定「对话中用户说『记住』或出现明确的长期事实 → 追加当日日记；需要长期保留的提炼为记忆条目（默认私有）」，但当前只有模型经 `save_memory` 写入工具（需用户确认）与后台自动提炼，用户显式说「记住：…」时没有确定性的保存路径，模型不调用工具或未开启工具时信息会丢失；技术现状也把「对话内显式『记住』指令」列为已知缺口。
- 目标结果：用户消息以「记住」或「/记住」加分隔符开头时，服务端直接解析并确定性地写入当前助手的一条私有记忆条目（`kind=fact`、`privacyTier=private`、`source=manual`）与当日日记（`记住：…`），保存用户消息与固定回复（`好的，记住了：…`）并走既有 SSE 契约，不调用模型、不触发自动提炼、不创建工具确认；未配置模型时该指令仍可用；内容长度上限 500 字；补单元、集成、E2E 测试并同步文档。

## 范围

- 做：
  - 解析：`apps/api/src/chat/chat-input.ts` 新增 `REMEMBER_COMMAND_MAX=500` 与 `parseRememberCommand(content)`（`记住` 或 `/记住` 后接 `：`/`:`/`，`/`,`/空格/制表，内容去空白后 1–500 字，允许换行与制表、拒绝其他控制字符；不匹配返回 null，按普通消息处理）。
  - 记忆写入：`apps/api/src/memory/memory.service.ts` 新增 `rememberExplicit(workspaceId, agentId, content, sourceRef)`，单事务写入 `MemoryEntry` 与当日 `DailyNote`（Asia/Shanghai，`### HH:mm` 分块，只追加）。
  - 对话服务：`apps/api/src/chat/chat.service.ts` 在用户消息落库后、上下文装配与模型调用前拦截「记住」指令，调用 `rememberExplicit`、保存助手回复、推进会话 `updatedAt` 并通过 `handlers.start/delta/done` 返回；不调用上游、不触发记忆提炼；未配置模型时仅「记住」指令跳过 `MODEL_NOT_CONFIGURED` 预检（普通消息仍 400 `MODEL_NOT_CONFIGURED`）。
  - 测试：API 单元（`chat-input.test.ts` 新增解析用例）、集成（新增 `remember-command.integration.test.ts`）、端到端 `e2e.mjs`（5.1g 扩展）。
  - 文档与台账：技术现状、旅程地图（J-006）、决策台账 D-069、术语表、记忆系统设计、Agent平台设计、总体设计、AI交互模式、错误与降级矩阵、界面用词表、隐私与信任设计、交付索引与工作日志。
- 不做：
  - 不做自然语言模糊识别（如「帮我记一下」）、不做指令内容去重/合并、不做共享记忆或知识库写入、不做编辑/撤销指令、不做工具确认交互、不做模型调用或自动提炼；不新增错误码、数据表、迁移、环境变量与第三方依赖。

## 口径与依据

- 业务规则：D-045（记忆事实源与存储形态）、D-051（检索注入与预算）、D-054（自动提炼）、D-059（写入工具确认）、D-064（自动摘要）；本批落地记录 D-069。
- 设计依据：[记忆系统设计](../设计/记忆系统设计.md)、[Agent平台设计](../设计/Agent平台设计.md)、[总体设计](../设计/总体设计.md)、[AI交互模式](../设计/AI交互模式.md)、[错误与降级矩阵](../设计/错误与降级矩阵.md)、[界面用词表](../设计/界面用词表.md)、[隐私与信任设计](../设计/隐私与信任设计.md)。
- 涉及术语：以[术语表](../台账/术语表.md)为准——长期记忆、每日日记（本批更新）、记住指令（本批新增）。

## 验收场景

- [x] 场景 1（记住指令解析与写入）：`记住：…`、`记住 …`、`记住，…`、`/记住 …` 均解析出内容并写入当前助手私有记忆条目与当日日记；`记住了吗？`、`记住：`（空内容）、超 500 字按普通消息处理；内容控制字符拒绝；`chat-input.test.ts` 新增解析用例（共 8 用例）、`remember-command.integration.test.ts`（3 种指令变体、5 种非指令/超长内容、控制字符消息 400 `VALIDATION_ERROR`）。
- [x] 场景 2（SSE 契约与不调用模型）：指令走既有 SSE（`delta`/`done`），回复为「好的，记住了：<内容>」并保存为助手消息，用户消息与助手消息均落库，会话标题按既有规则推导，不调用上游模型、不创建 `ToolConfirmation`、不触发记忆提炼；`remember-command.integration.test.ts`（事件序列、消息落库、无工具确认、条目字段）、`e2e.mjs` 5.1g（上游请求数不变、SSE 回复与 `done`、记忆条目与日记可读回）。
- [x] 场景 3（未配置模型仍可用）：`MODEL_*` 全空时发送「记住：…」成功保存并回复；同一会话发送普通消息仍 400 `MODEL_NOT_CONFIGURED` 且不落库；`remember-command.integration.test.ts`（未配置模型环境下的指令成功与普通消息 400、消息条数不变）。
- [x] 场景 4（归属与隔离）：条目 `workspaceId` 为当前空间、`agentId` 为会话助手、`privacyTier=private`、`kind=fact`、`source=manual`、`sourceRef` 为会话 id；日记按当前助手与 Asia/Shanghai 当日追加；经既有记忆 API 可读回，他空间不可见；`remember-command.integration.test.ts`（条目字段、日记日期与分块、`GET /api/memory/entries` 与 `GET /api/memory/daily-notes` 读回、他空间隔离）。
- [x] 场景 5（鉴权与兼容）：未登录 401、非法 Origin 403；既有对话、记忆、工具、自动提炼与浏览器 E2E 全部回归通过；`remember-command.integration.test.ts`（401/403 且不落库）、全量门禁 11 阶段与既有浏览器 E2E 回归。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| 本批范围 | 对话内显式「记住」指令（确定性保存私有记忆条目与当日日记） | 用户「除 P6 外完成剩余可推进项」，按建议推进记忆域剩余缺口 | 按默认建议执行（2027-01-01「除 P6 外 完成剩余可推进项」） |
| 指令语法与内容上限 | `记住` 或 `/记住` 后接 `：`/`:`/`，`/`,`/空格/制表；内容 1–500 字，允许换行制表、拒绝其他控制字符 | 明确前缀避免误触（「记住了吗？」按普通消息）；500 字覆盖日常事实且回复简洁 | 按默认建议执行（2027-01-01「除 P6 外 完成剩余可推进项」） |
| 写入口径 | 当前助手私有记忆条目（`kind=fact`、`source=manual`、`sourceRef=会话 id`）+ 当日日记 `记住：…`；不调用模型、不触发自动提炼、未配置模型也可用 | 用户显式要求无需工具确认；确定性写入避免模型漏存；日记只追加 | 按默认建议执行（2027-01-01「除 P6 外 完成剩余可推进项」） |

## 实现与测试位置

- 代码：
  - 解析：`apps/api/src/chat/chat-input.ts`（`REMEMBER_COMMAND_MAX`、`REMEMBER_COMMAND`、`parseRememberCommand`）。
  - 记忆：`apps/api/src/memory/memory.service.ts`（`rememberExplicit`：单事务创建 `MemoryEntry` 与 `DailyNote` upsert）。
  - 对话：`apps/api/src/chat/chat.service.ts`（`streamReply` 预检放宽与拦截分支、`completeRememberCommand`）。
- 测试：
  - API 单元：`apps/api/test/unit/chat-input.test.ts`（8 用例，新增记住指令解析 1 用例）。
  - API 集成：`apps/api/test/integration/remember-command.integration.test.ts`（1 用例覆盖场景 1–5：未配置模型下指令成功与普通消息 400、SSE 事件、消息/条目/日记落库、API 读回、变体与边界、401/403 与空间隔离）。
  - 端到端：`apps/web/test/e2e.mjs` 5.1g（模型已配置时记住指令不调用上游、固定回复与 `done`、私有记忆条目与当日日记可读回并清理）。
  - 浏览器 E2E：无界面改动，既有 `browser-e2e.mjs` 全量回归通过。
- 文档更新：技术现状 / 旅程地图（J-006） / 决策台账（D-069） / 术语表（记住指令） / 设计文档（记忆系统设计、Agent平台设计、总体设计、AI交互模式、错误与降级矩阵、界面用词表、隐私与信任设计） / 交付索引 / 工作日志

## 审查记录

- 需求审查：范围、口径与 3 项待确认问题均在批次骨架中按默认建议一次确认；不新增错误码、数据表、迁移、环境变量与第三方依赖；指令前缀与分隔符显式，避免「记住了吗？」等误触；写入范围限定当前空间当前助手私有条目与当日日记。
- 代码审查：自审通过；`parseRememberCommand` 仅接受 `记住`/`/记住` + 显式分隔符（`：`/`:`/`，`/`,`/空格/制表，不含换行），空内容与超长内容返回 null 回退普通消息；`streamReply` 仅当解析出指令时跳过模型配置预检，普通消息保持原有校验顺序；`rememberExplicit` 在单事务内写条目与日记（`ON CONFLICT` 追加不覆盖），失败走 SSE `error` 且不保存回复；`completeRememberCommand` 在保存回复前先写记忆，客户端中止时保留已写入数据但不发送事件，会话并发删除按 `NOT_FOUND` 返回；不调用上游、不创建确认记录、不触发提炼；无前端改动。
- 未运行或跳过的检查及原因：无（全量门禁 11 阶段已运行）。

## 验证结果

- 证据等级（实测 / 文档核对 / 待核验）：`实测`（单元、集成、E2E 与全量门禁本机实际运行通过；临时 PostgreSQL 16 测试库 `omnilife-test-pg` + 本机 Chrome）。
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：全量门禁 11 阶段 PASS `gate-20270101T132715657Z.json`（API 单元 293、Web 单元 44、集成 118、E2E、浏览器 E2E）；回填后快速门禁 `gate-20270101T132822062Z.json`。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：预登记 `215f051`（`scripts/markdown-policy.json`，已推 origin/main）、骨架 `89a96c3`、实现与文档 `d81a1cd`、回填（本批）。
