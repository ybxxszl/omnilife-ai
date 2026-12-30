-- REQ-20261230-memory-autofill（D-054）：后台任务定义与执行记录
-- Job 每空间每类型一行（memory_extract 对话记忆提炼、daily_autofill 每日自动填充）；JobRun 记录每次执行结果

-- CreateEnum
CREATE TYPE "JobType" AS ENUM ('memory_extract', 'daily_autofill');
CREATE TYPE "JobRunStatus" AS ENUM ('running', 'success', 'failed', 'skipped');
CREATE TYPE "JobRunTrigger" AS ENUM ('event', 'schedule', 'manual');

-- CreateTable：任务定义
CREATE TABLE "Job" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "type" "JobType" NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "schedule" TEXT,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    "cursor" TEXT,
    "lockedUntil" TIMESTAMP(3),
    "lastRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Job_pkey" PRIMARY KEY ("id")
);

-- CreateTable：任务执行记录
CREATE TABLE "JobRun" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "status" "JobRunStatus" NOT NULL,
    "trigger" "JobRunTrigger" NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "summary" TEXT,
    "error" TEXT,
    "details" JSONB,

    CONSTRAINT "JobRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Job_workspaceId_type_key" ON "Job"("workspaceId", "type");
CREATE INDEX "Job_workspaceId_type_idx" ON "Job"("workspaceId", "type");

CREATE INDEX "JobRun_jobId_startedAt_idx" ON "JobRun"("jobId", "startedAt");
CREATE INDEX "JobRun_workspaceId_startedAt_idx" ON "JobRun"("workspaceId", "startedAt");

-- AddForeignKey
ALTER TABLE "Job" ADD CONSTRAINT "Job_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "JobRun" ADD CONSTRAINT "JobRun_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "JobRun" ADD CONSTRAINT "JobRun_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
