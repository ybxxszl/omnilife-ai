# REQ-20270101-multi-instance 多实例调度加固与外部队列评估

状态：done
类型：REQ
日期：2027-01-01
流程级别：B 级（多实例调度租约语义与可靠性加固、外部队列评估结论，不改数据模型与前端界面）

## 背景与目标

- 要解决的问题：后台调度（`JobsSchedulerService` 每分钟 tick）与任务租约（`Job.lockedUntil`、`ScheduledTask.lockedUntil`，5 分钟）目前只按单实例部署验证：[总体设计](../设计/总体设计.md)「外部队列与多实例调度」仍列为后续候选、[Agent平台设计](../设计/Agent平台设计.md)只写「单机多实例或高并发 → 再评估外部队列（当前不引入）」。多实例同库部署时存在三个具体缺口：
  1. 长耗时执行（模型调用超过 5 分钟租约）期间租约无续期，租约过期后另一实例（或下一轮 tick）可重入同一任务，造成重复执行与重复收件箱投递。
  2. 定时触发遇到租约被占用时记录一条 `skipped`「任务正在执行，跳过」并由 `runDueTasks` 兜底推进 `nextRunAt`：其他实例每次 tick 都会写入跳过记录；若持锁实例中途崩溃，该次调度会被直接跳过而不再补跑。
  3. 同一进程内上一轮 `tick()` 尚未结束（任务执行超过 60 秒）时，`setInterval` 会再次触发 `tick()`，与上一轮重叠。
- 目标结果：为 `daily_autofill` 与定时任务执行增加租约心跳续期；定时触发的租约冲突改为静默跳过且不推进 `nextRunAt`（手动触发保持 `skipped` 记录）；调度器定时回调防重入；给出外部队列/Redis 的评估结论与再评估触发条件（决策台账 D-073），并同步设计文档、技术现状、错误与降级矩阵与术语表。

## 范围

- 做：
  - 租约心跳：新增 `apps/api/src/jobs/lease.ts`（`LeaseKeeper`：按间隔以「当前租约值」条件续期，丢失或失败回调，`stop()` 等待在途续期）；`jobs.service.ts` 的 `runDailyAutofill` 与 `scheduled-tasks.service.ts` 的 `executeTask` 接入心跳并按最终租约值条件释放。
  - 租约冲突语义：定时触发（`trigger=schedule`）遇到租约被占用时不记录跳过执行记录、不推进 `nextRunAt`（由持锁实例完成后推进；持锁实例崩溃则租约过期后下一 tick 重入补跑）；手动触发（`trigger=manual`）仍记录 `skipped`「任务正在执行，跳过」并返回。
  - 调度器防重入：`JobsSchedulerService` 的定时器回调在上一轮 tick 未结束时跳过本轮。
  - 测试：API 单元 `lease.test.ts`（新增）、`jobs-scheduler.test.ts`（新增防重入用例）；集成 `scheduled-tasks.integration.test.ts`（更新租约互斥场景并新增多实例并发与心跳场景）、`scheduled-tasks-exec-adv.integration.test.ts`（更新租约冲突场景）。
  - 文档与台账：交付记录、决策台账 D-073、术语表（租约心跳）、技术现状（域六、已知缺口、运行记录、证据等级）、总体设计、Agent平台设计、错误与降级矩阵、旅程地图（门禁计数）、交付索引与工作日志。
- 不做：不引入 Redis、外部队列或第三方依赖；不新增数据表、迁移、环境变量、错误码与接口；不做调度器 leader 选举；不改对话记忆提炼的进程内串行排队（记录为已知限制）；不改前端界面。

## 口径与依据

- 业务规则：D-039（多实例共享数据库时生成锁互斥）、D-054（后台任务 DB 租约）、D-063（定时任务租约互斥）、D-067（租约冲突保留重试状态到下一个 tick）、D-072（结构化日志）；本批新增 D-073（多实例调度与外部队列评估口径）。
- 设计依据：[总体设计](../设计/总体设计.md)、[Agent平台设计](../设计/Agent平台设计.md)、[错误与降级矩阵](../设计/错误与降级矩阵.md)。
- 涉及术语：以[术语表](../台账/术语表.md)为准——租约心跳（本批新增）。

## 验收场景

- [x] 场景 1（租约心跳）：`daily_autofill` 与定时任务执行期间按间隔以当前租约值条件续期（租约 5 分钟、心跳 100 秒），续期失败记录结构化告警且不中断执行，租约丢失后停止续期；执行结束按最终租约值条件释放，不误删其他实例的租约。单元 `lease.test.ts`、集成多实例场景覆盖。
- [x] 场景 2（定时触发租约冲突）：定时触发遇到租约被占用时静默跳过（不新增跳过执行记录、不推进 `nextRunAt`、不改 `retryAt`/`retryCount`），持锁实例完成后正常推进；持锁实例释放或租约过期后下一 tick 可重入执行；手动触发租约冲突仍返回 `skipped`「任务正在执行，跳过」。集成 `scheduled-tasks.integration.test.ts`、`scheduled-tasks-exec-adv.integration.test.ts` 覆盖。
- [x] 场景 3（调度器防重入）：上一轮 tick 未结束时定时器再次触发不会并发执行第二轮；直接调用 `tick()` 的测试语义不变。单元 `jobs-scheduler.test.ts` 覆盖。
- [ ] 场景 4（多实例与评估结论）：模拟两个调度器实例共享同一数据库，同一到期任务只执行一次、无跳过记录噪声、`nextRunAt` 正确推进；评估结论（暂不引入外部队列/Redis、再评估触发条件与候选方案）写入决策台账 D-073 与设计文档；全量门禁 11 阶段 PASS。

## 待确认问题（一次确认）

| 问题 | 默认建议 | 依据 | 用户答复 |
| --- | --- | --- | --- |
| 是否引入外部队列/Redis | 暂不引入：保留进程内调度 + PostgreSQL DB 租约；多实例同库依赖租约互斥与心跳续期；出现多实例常态部署、高吞吐、需跨实例队列/优先级/延迟队列时再评估（优先 PostgreSQL 队列，其次自托管 Redis） | 当前部署为单实例自托管；PostgreSQL 已在栈内；引入 Redis 增加运维、备份与依赖成本；隐私与信任设计不引入第三方服务 | 按默认建议执行（2027-01-01「除 P6 外 完成剩余可推进项」后「继续」） |
| 定时触发租约冲突语义 | 改为静默跳过且不推进 `nextRunAt`（由持锁实例完成后推进，崩溃则租约过期后补跑）；手动触发保持记录 `skipped`「任务正在执行，跳过」 | 消除多实例下的跳过记录噪声；避免持锁实例崩溃导致该次调度被永久跳过 | 按默认建议执行（2027-01-01「除 P6 外 完成剩余可推进项」后「继续」） |
| 长任务租约续期方式 | 新增 `LeaseKeeper` 心跳（租约 5 分钟、每 100 秒以当前租约值条件续期，结束时按最终租约值释放），不新增环境变量 | 与既有租约时长一致；条件更新避免误续或误删其他实例租约 | 按默认建议执行（2027-01-01「除 P6 外 完成剩余可推进项」后「继续」） |

## 实现与测试位置

- 代码：
  - 租约心跳：`apps/api/src/jobs/lease.ts`（新增）、`apps/api/src/jobs/jobs.service.ts`、`apps/api/src/jobs/scheduled-tasks.service.ts`。
  - 租约冲突语义：`apps/api/src/jobs/scheduled-tasks.service.ts`（`executeTask`、`runDueTasks`、`runTask`）。
  - 调度器防重入：`apps/api/src/jobs/jobs-scheduler.service.ts`。
- 测试：
  - API 单元：`apps/api/test/unit/lease.test.ts`（新增 4 个用例：续期与不重叠、丢失回调、异常回调、stop 等待在途续期）、`apps/api/test/unit/jobs-scheduler.test.ts`（新增防重入 1 个用例）。
  - API 集成：`apps/api/test/integration/scheduled-tasks.integration.test.ts`（更新场景 3 + 4 租约互斥为静默跳过并补手动触发冲突记录；新增场景 8 多实例并发（两个调度器实例共享数据库，延迟上游使两轮 tick 重叠）与场景 9 租约心跳（真实数据库条件续期、丢失告警与不误删其他实例租约））、`apps/api/test/integration/scheduled-tasks-exec-adv.integration.test.ts`（更新场景 5 租约冲突为静默跳过并保留重试状态与到期状态）。
  - 端到端与浏览器 E2E：无接口与界面改动，既有用例全量回归。
- 文档更新：交付记录、决策台账（D-073）、术语表、技术现状、总体设计、Agent平台设计、错误与降级矩阵、旅程地图、交付索引、工作日志。

## 审查记录

- 需求审查：范围、口径与 3 项待确认问题均在批次骨架中按默认建议一次确认；不新增依赖、数据表、迁移、环境变量、错误码与接口；定时触发租约冲突改为静默跳过并保留 `nextRunAt`/`retryAt`/`retryCount`，手动触发保持 `skipped` 记录；心跳只做条件续期与告警，不改变租约时长与调度周期；评估结论与再评估触发条件写入 D-073。
- 代码审查：自审通过；`LeaseKeeper` 续期始终以当前租约值做条件更新（`where id + lockedUntil`），续期成功即同步本地 `until`（即使期间已请求 stop，供调用方按最终值释放），续期失败只记 `jobs.lease_renew_failed`（含错误类型，不含任务内容与上游信息）并继续尝试，条件更新 0 行记 `jobs.lease_lost` 并停止续期；`stop()` 停止定时器并等待在途续期，释放用 `keeper.until` 条件更新避免误删其他实例租约；`executeTask` 定时触发租约冲突返回 `null`，`runDueTasks` 据此跳过且不推进 `nextRunAt`，未配置模型跳过仍按原逻辑兜底推进，手动触发（`runTask`）仍记录 `skipped`「任务正在执行，跳过」并返回；`runScheduledTick()` 以 `ticking` 标志防同进程重叠，直接调用 `tick()` 的测试语义不变；心跳定时器 `unref()`，不阻止进程退出；无新增日志敏感字段。
- 未运行或跳过的检查及原因：无（全量门禁 11 阶段已运行）。

## 验证结果

- 证据等级（实测 / 文档核对 / 待核验）：`实测`（单元、集成与全量门禁本机实际运行通过；临时 PostgreSQL 16 测试库 `omnilife-test-pg` + 本机 Chrome；服务接入的 100 秒心跳间隔由 `LeaseKeeper` 单元用例与真实数据库条件续期集成用例覆盖，未在测试中实等 100 秒）。
- 门禁运行记录（`.ai-eng/reports/` 文件名或摘要）：全量门禁 11 阶段 PASS `__FULL_GATE__`；回填后快速门禁 `__QUICK_GATE__`。
- 提交（SHA 或短哈希；提交信息含编号时也可留空）：预登记 `9711014`、骨架 `893fee6`、实现与文档 `__IMPL_COMMIT__`、回填（本批）。
