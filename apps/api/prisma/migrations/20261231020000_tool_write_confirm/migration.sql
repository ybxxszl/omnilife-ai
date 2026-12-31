-- 写入工具与确认交互（REQ-20261231-tool-write，D-059）
-- 记忆条目来源新增 tool；新增写入工具待确认记录表（流式端轮询等待用户允许/拒绝）

ALTER TYPE "MemoryEntrySource" ADD VALUE 'tool';

CREATE TYPE "ToolConfirmationStatus" AS ENUM ('pending', 'approved', 'denied', 'expired', 'cancelled');

CREATE TABLE "ToolConfirmation" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "toolCallId" TEXT NOT NULL,
    "toolName" TEXT NOT NULL,
    "arguments" TEXT NOT NULL,
    "status" "ToolConfirmationStatus" NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "ToolConfirmation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ToolConfirmation_workspaceId_conversationId_status_idx" ON "ToolConfirmation"("workspaceId", "conversationId", "status");

CREATE INDEX "ToolConfirmation_expiresAt_idx" ON "ToolConfirmation"("expiresAt");

ALTER TABLE "ToolConfirmation" ADD CONSTRAINT "ToolConfirmation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ToolConfirmation" ADD CONSTRAINT "ToolConfirmation_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
