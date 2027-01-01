-- 定时任务与站内收件箱（REQ-20270101-scheduled-tasks，D-063）
-- 新增用户自定义定时任务、执行记录与站内收件箱条目；会话增加隔离标记（定时任务执行创建，不进用户会话列表与整包导出）

CREATE TYPE "ScheduledTaskDelivery" AS ENUM ('none', 'inbox');

CREATE TABLE "ScheduledTask" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "schedule" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    "delivery" "ScheduledTaskDelivery" NOT NULL DEFAULT 'none',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "nextRunAt" TIMESTAMP(3),
    "lockedUntil" TIMESTAMP(3),
    "lastRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScheduledTask_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ScheduledTaskRun" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "status" "JobRunStatus" NOT NULL,
    "trigger" "JobRunTrigger" NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "summary" TEXT,
    "error" TEXT,
    "conversationId" TEXT,
    "inboxItemId" TEXT,
    "details" JSONB,

    CONSTRAINT "ScheduledTaskRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "InboxItem" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "taskId" TEXT,
    "runId" TEXT,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InboxItem_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "Conversation" ADD COLUMN "isolated" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "Conversation_workspaceId_isolated_updatedAt_idx" ON "Conversation"("workspaceId", "isolated", "updatedAt");

CREATE INDEX "ScheduledTask_workspaceId_createdAt_idx" ON "ScheduledTask"("workspaceId", "createdAt");

CREATE INDEX "ScheduledTask_enabled_nextRunAt_idx" ON "ScheduledTask"("enabled", "nextRunAt");

CREATE INDEX "ScheduledTaskRun_taskId_startedAt_idx" ON "ScheduledTaskRun"("taskId", "startedAt");

CREATE INDEX "ScheduledTaskRun_workspaceId_startedAt_idx" ON "ScheduledTaskRun"("workspaceId", "startedAt");

CREATE INDEX "InboxItem_workspaceId_createdAt_idx" ON "InboxItem"("workspaceId", "createdAt");

CREATE INDEX "InboxItem_workspaceId_readAt_idx" ON "InboxItem"("workspaceId", "readAt");

ALTER TABLE "ScheduledTask" ADD CONSTRAINT "ScheduledTask_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ScheduledTask" ADD CONSTRAINT "ScheduledTask_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ScheduledTaskRun" ADD CONSTRAINT "ScheduledTaskRun_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "ScheduledTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ScheduledTaskRun" ADD CONSTRAINT "ScheduledTaskRun_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "InboxItem" ADD CONSTRAINT "InboxItem_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "InboxItem" ADD CONSTRAINT "InboxItem_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "ScheduledTask"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "InboxItem" ADD CONSTRAINT "InboxItem_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ScheduledTaskRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;
