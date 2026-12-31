-- 工具调用记录（REQ-20261231-gap-fill，D-062）
-- 新增工具调用记录表：助手消息落库后写入，会话详情与导出只读回放；级联空间、会话与消息

CREATE TABLE "ToolCallRecord" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "toolCallId" TEXT NOT NULL,
    "toolName" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "arguments" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ToolCallRecord_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ToolCallRecord_messageId_createdAt_idx" ON "ToolCallRecord"("messageId", "createdAt");

CREATE INDEX "ToolCallRecord_workspaceId_conversationId_idx" ON "ToolCallRecord"("workspaceId", "conversationId");

ALTER TABLE "ToolCallRecord" ADD CONSTRAINT "ToolCallRecord_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ToolCallRecord" ADD CONSTRAINT "ToolCallRecord_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ToolCallRecord" ADD CONSTRAINT "ToolCallRecord_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE CASCADE ON UPDATE CASCADE;
