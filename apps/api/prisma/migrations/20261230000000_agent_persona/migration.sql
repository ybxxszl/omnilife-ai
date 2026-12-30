-- REQ-20261230-agent-persona（D-044 / D-046）：助手实体、用户画像与会话归属
-- 历史会话归默认助手 main；升级时先插入最小 main 占位（人格正文由启动初始化幂等补齐）

-- CreateTable：助手
CREATE TABLE "Agent" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "emoji" TEXT NOT NULL,
    "theme" TEXT NOT NULL,
    "identity" TEXT NOT NULL DEFAULT '',
    "soul" TEXT NOT NULL DEFAULT '',
    "rules" TEXT NOT NULL DEFAULT '',
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Agent_pkey" PRIMARY KEY ("id")
);

-- CreateTable：用户画像（全局唯一，跨助手共享）
CREATE TABLE "UserProfile" (
    "workspaceId" TEXT NOT NULL,
    "content" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserProfile_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateIndex
CREATE UNIQUE INDEX "Agent_workspaceId_slug_key" ON "Agent"("workspaceId", "slug");
CREATE INDEX "Agent_workspaceId_sortOrder_idx" ON "Agent"("workspaceId", "sortOrder");

-- AddForeignKey
ALTER TABLE "Agent" ADD CONSTRAINT "Agent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserProfile" ADD CONSTRAINT "UserProfile_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 升级回填：为每个已有空间创建 main 占位（空人格正文由启动时 ensureAgentsInitialized 补齐）
INSERT INTO "Agent" ("id", "workspaceId", "slug", "name", "emoji", "theme", "identity", "soul", "rules", "isDefault", "enabled", "sortOrder", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, w."id", 'main', '豆沙包', '🥟', '', '', '', '', true, true, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Workspace" w;

-- 会话归属：新增必填 agentId，历史会话统一归 main
ALTER TABLE "Conversation" ADD COLUMN "agentId" TEXT;
UPDATE "Conversation" c
SET "agentId" = a."id"
FROM "Agent" a
WHERE a."workspaceId" = c."workspaceId" AND a."slug" = 'main';
ALTER TABLE "Conversation" ALTER COLUMN "agentId" SET NOT NULL;

-- CreateIndex / AddForeignKey
CREATE INDEX "Conversation_workspaceId_agentId_updatedAt_idx" ON "Conversation"("workspaceId", "agentId", "updatedAt");
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
