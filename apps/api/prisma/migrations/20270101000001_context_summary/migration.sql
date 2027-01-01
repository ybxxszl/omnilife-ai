-- 上下文自动摘要（REQ-20270101-context-summary，D-064）
-- 会话记录较早消息的自动摘要与已覆盖的最早消息条数；空摘要表示尚未生成

ALTER TABLE "Conversation" ADD COLUMN "contextSummary" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Conversation" ADD COLUMN "contextSummaryMessageCount" INTEGER NOT NULL DEFAULT 0;
