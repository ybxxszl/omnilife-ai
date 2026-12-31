# REQ-20261231-tool-write P4 第二批：写入工具与用户确认交互

状态：draft
类型：REQ
日期：2026-12-31
流程级别：A 级完整版（新增 ToolConfirmation 表与迁移、MemoryEntrySource 新增 tool、新 SSE 事件 tool_confirmation、新确认 API 与前端确认操作）

## 背景与目标

- 要解决的问题：P4 第一批已落地工具调用框架与内置只读工具（D-058），写入类工具虽在策略上默认拒绝，但尚无真正的写入工具与用户确认机制；设计红线要求「有副作用的工具必须经用户确认后再执行」「不信任模型输出直接执行」，当前模型调用写入类工具时无确认流可走，也无法通过对话把值得长期记住的信息保存为记忆或追加日记。
- 目标结果：新增内置写入工具 `save_memory`（保存当前助手私有记忆条目）与 `append_daily_note`（追加当前助手今日日记）；写入类工具仍须显式列入助手 `allow` 且未被 `deny` 才可用；模型调用写入类工具时先产出 SSE `tool_confirmation` 并挂起等待用户确认（允许 / 拒绝 / 超时），确认经新 API 落库到 `ToolConfirmation` 表（支持多实例轮询）；允许后执行工具并继续生成，拒绝或超时则不执行并明确告知模型；前端对话抽屉展示「等待确认」状态与允许/拒绝按钮及写入内容预览；补单元、集成、E2E 与浏览器 E2E 测试；同步设计与台账文档。

## 范围

- 做：
  - 数据模型：新增 `ToolConfirmation` 表（`workspaceId` / `conversationId` / `toolCallId` / `toolName` / `arguments` / `status` / `expiresAt` / `resolvedAt`；状态 `pending|approved|denied|expired|cancelled`）与迁移；`MemoryEntrySource` 枚举新增 `tool`；无新依赖。
  - 配置：`TOOL_CONFIRMATION_TTL_SEC`（整数 1–600，默认 120，非法值启动失败只报变量名）；写入两处 `.env.example` 与 `docker-compose.yml`。
  - 内置写入工具（`kind=write`）：`save_memory`（参数 `content` 1–1000 字符、可选 `kind` 为 `fact|preference|lesson|decision` 默认 `fact`；写入当前助手私有 `MemoryEntry`，`privacyTier=private`、`source=tool`、`status=active`、`tags=[]`、`confidence=1`）；`append_daily_note`（参数 `content` 1–2000 字符；按现有日记规则追加到当前助手今天的日记，带 `### HH:mm` 小标题）。写入工具默认不可用，须显式列入 `allow` 且不在 `deny`；未授权时与只读工具一致返回不可用且不触发确认。
  - 确认流程：网关在工具循环中对 `kind=write` 的工具调用先调用确认创建回调、产出 SSE `tool_confirmation`（`{ id, confirmationId, name, arguments }`）并等待决定；允许后产出 `tool_call`、执行工具、产出 `tool_result` 并把结果以 `role=tool` 回传继续生成；拒绝或超时（不产出 `tool_call`、不执行工具）产出 `tool_result`（`ok:false`，`summary` 为「用户拒绝」或「确认超时」，附 `reason: 'denied'|'timeout'`），把拒绝说明以 `role=tool` 回传模型并继续生成；工具确认等待计入「已产出」，此后上游失败不回退备用模型；等待尊重中止信号（中止时把待确认记录置为 `cancelled` 并抛 `ChatAbortedError`）。
  - 确认 API：`POST /api/conversations/:id/tool-confirmations/:confirmationId`，请求体 `{ decision: 'approve' | 'deny' }`；需登录、写接口经全局 Origin 守卫、按空间与会话归属隔离（不存在或他空间/他会话 404 `NOT_FOUND`）；非法 decision 或非对象体 400 `VALIDATION_ERROR`；已过期/已处理按当前状态幂等返回 200（不覆盖已有决定）；不新增错误码。
  - 前端：对话抽屉工具状态新增 `confirming`（等待确认：工具名，展示写入内容预览与「允许」「拒绝」按钮，提交中禁用）、`denied`（已拒绝）、`expired`（确认超时）；`tool_confirmation` 事件进入等待确认态，`tool_call` 进入正在调用工具态，`tool_result` 按 `reason`/`ok` 进入已拒绝/确认超时/已完成/失败；沿用既有抽屉样式、`:root` 令牌与无障碍约束；生成结束清除工具状态。
  - 测试：写入工具校验与写入、确认服务（创建/决定/过期/中止/幂等）、网关确认事件序列、配置校验单元测试；确认流程（允许/拒绝/超时/中止/鉴权与隔离/策略默认拒绝）集成测试；HTTP 级 E2E 与浏览器级 E2E 覆盖确认交互。
  - 文档与台账：技术现状（域十扩展、总览配置、运行记录、已知缺口、域二/域四/域五/域八/域十证据）、旅程地图（新增 J-013 或更新 J-012）、决策台账 D-059、术语表（工具确认）、Agent平台设计、总体设计、AI交互模式、隐私与信任设计、错误与降级矩阵、设计系统、交付索引与工作日志。
- 不做：
  - 不做 MCP 客户端与外部工具接入（P4 第三批）；不做共享记忆/知识库页面写入工具（先做私有低副作用写入）；不做工具调用持久化与历史回放；不做工具管理界面与助手策略界面；不做批量/并行确认（同一轮多写入工具串行逐个确认）；不引入新依赖；不新增错误码。

## 口径与依据

- 业务规则：D-043（隐私与信任承诺）、D-044、D-045、D-047、D-048、D-051、D-052、D-053、D-057、D-058；本批落地记录 D-059（写入工具与确认口径）。
- 设计依据：[Agent平台设计](../设计/Agent平台设计.md)（工具与 MCP、副作用确认、P4 路线）、[AI交互模式](../设计/AI交互模式.md)（工具调用与引用）、[隐私与信任设计](../设计/隐私与信任设计.md)（工具调用先确认、不信任模型输出直接执行）、[错误与降级矩阵](../设计/错误与降级矩阵.md)、[设计系统](../设计/设计系统.md)。
- 涉及术语：以[术语表](../台账/术语表.md)为准——工具、工具策略、工具调用、工具确认、记忆条目、每日日记。

## 验收场景

- [ ] 场景 1（写入工具注册与默认拒绝）：`GET /api/tools` 列出 5 个内置工具（3 个只读 + `save_memory`、`append_daily_note` 两个写入）；默认策略与仅允许只读的助手不向上游发送写入工具，模型强行调用写入工具时返回不可用且不产生 `tool_confirmation`、不写库。
- [ ] 场景 2（确认允许后写入）：策略显式允许 `save_memory` 后，模型调用 `save_memory` 时 SSE 先产出 `tool_confirmation` 并挂起；POST 确认 `approve` 返回 200 `approved` 后继续产出 `tool_call`、`tool_result`（`ok:true`）、后续 `delta` 与 `done`；数据库新增当前助手私有记忆条目（`source=tool`、`privacyTier=private`、`status=active`、内容与类型符合参数）；仅最终 assistant 文本落库，上游第二轮请求含 `role=tool` 结果。
- [ ] 场景 3（拒绝不执行）：POST 确认 `deny` 后不产出 `tool_call`、不执行工具、不写库；SSE 产出 `tool_result`（`ok:false`、`summary='用户拒绝'`、`reason='denied'`），上游第二轮请求含拒绝说明，模型继续生成最终文本并正常 `done`。
- [ ] 场景 4（确认超时）：超过 `TOOL_CONFIRMATION_TTL_SEC` 未确认时自动过期并继续生成（`tool_result` `ok:false`、`summary='确认超时'`、`reason='timeout'`），不执行工具、不写库；超时后再确认返回当前状态 `expired` 且不改变记录。
- [ ] 场景 5（中止与并发）：等待确认期间客户端中止时停止等待、把待确认记录置为 `cancelled`、不执行工具、不保存空回复并释放生成锁；确认 API 非法 body 400、不存在或他空间/他会话 404、未登录 401、非法 Origin 403；重复确认幂等返回当前状态，不覆盖已有决定。
- [ ] 场景 6（追加日记）：策略允许 `append_daily_note` 并确认允许后，向当前助手今天的日记追加带 `### HH:mm` 的段落；再次调用继续追加而非覆盖；参数非法（空内容/超长）返回参数不合法工具结果且不写库。
- [ ] 场景 7（前端确认交互）：对话抽屉在写入工具调用时展示「等待确认：工具名」、写入内容预览与「允许」「拒绝」按钮；点击允许后状态变为「正在调用工具」再变为「已完成」，点击拒绝后变为「已拒绝」；流式结束清除工具状态，不破坏既有抽屉交互与浏览器 E2E。
- [ ] 场景 8（配置与上下文边界）：`TOOL_CONFIRMATION_TTL_SEC` 默认 120、非法值启动失败只报变量名；`# 工具` 分区列出写入工具（仅在助手策略允许时）且说明工具结果是参考数据；写入工具说明与描述包含需确认语义；不泄露模型 Key 与内部错误细节。

## 设计增量

- 新增实体/字段：`ToolConfirmation` 表与枚举 `ToolConfirmationStatus`；`MemoryEntrySource` 新增 `tool`；无其他表变更。
- 外部读取边界：写入工具只写当前空间数据库（当前助手私有记忆条目与今日日记），不访问外部网络、不执行脚本、不读写文件；写入前必须经用户确认。
- AI 网关复用：确认流由 `AiGateway.streamChatWithTools` 扩展（`shouldConfirm` / `createConfirmation` / `waitForConfirmation` 回调）承担，对话仍经网关；主备回退规则不变（确认开始后不回退）。
- 错误码与用户文案：无新增错误码，沿用 400 `VALIDATION_ERROR`、404 `NOT_FOUND`、401 `UNAUTHENTICATED`、403 `FORBIDDEN_ORIGIN`、`UPSTREAM_ERROR`；前端新增确认状态文案（「等待确认」「已拒绝」「确认超时」）与确认失败提示。
- 界面与交互模式：复用[AI交互模式](../设计/AI交互模式.md)「工具调用与引用」并补充确认交互；确认按钮在流式尾消息内、随停止生成取消；无新增页面。
- 设计文档同步：技术现状（域十扩展）、旅程地图、决策台账 D-059、术语表、Agent平台设计、总体设计、AI交互模式、隐私与信任设计、错误与降级矩阵、设计系统、交付索引、工作日志。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| 写入工具范围 | 内置两个低副作用写入工具：`save_memory`（当前助手私有记忆条目）与 `append_daily_note`（当前助手今日日记）；共享记忆与知识库页面写入放后续 | 先跑通确认边界；写入只影响当前助手私有数据，风险低、可回滚（删除条目/日记只增） | 待确认 |
| 确认机制形态 | 新增 `ToolConfirmation` 表持久化待确认记录，流式端轮询等待决定；确认经 `POST /api/conversations/:id/tool-confirmations/:confirmationId` 提交；等待超时默认 120 秒（`TOOL_CONFIRMATION_TTL_SEC` 可配 1–600） | DB 单一事实源（D-045）、多实例共享数据库时确认不丢；轮询实现简单且可测试；超时避免流长期挂起 | 待确认 |
| 拒绝与超时语义 | 拒绝/超时均不执行工具、不产出 `tool_call`，以 `tool_result`（`ok:false`、`reason`）告知模型并继续生成最终回复；确认开始后不回退备用模型 | 不信任模型输出直接执行（D-043）；明确告知模型避免反复重试；避免重复确认或重复写入 | 待确认 |
| 前端确认交互 | 在现有工具状态列表内展示「等待确认」、写入内容预览与「允许」「拒绝」按钮；不新增页面，流式结束清除状态 | 复用 P4 第一批工具状态 UI 与抽屉无障碍约束；最小改动可测试 | 待确认 |

## 实现与测试位置

- 代码：待实现。
- 测试：待实现。
- 文档更新：待实现。

## 审查记录

- 需求审查：待审查。
- 代码审查：待审查。
- 未运行或跳过的检查及原因：待验证。

## 验证结果

- 证据等级（实测 / 文档核对 / 待核验）：待验证。
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：待运行。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：预登记 `92015d6`、骨架（见提交信息含 `REQ-20261231-tool-write`）。
