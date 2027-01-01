-- 定时任务执行增强（REQ-20270101-task-exec-adv，D-067）
-- 任务级模型覆盖、失败自动重试上限与重试状态

ALTER TABLE "ScheduledTask" ADD COLUMN "model" TEXT;
ALTER TABLE "ScheduledTask" ADD COLUMN "maxRetries" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ScheduledTask" ADD COLUMN "retryCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ScheduledTask" ADD COLUMN "retryAt" TIMESTAMP(3);
