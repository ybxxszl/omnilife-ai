-- REQ-20261230-memory-context（D-045 / D-051）：分层记忆物理模型
-- 记忆文档（长期/共享）、记忆条目、每日日记（只追加）、知识库页面；全部按 workspaceId 归属，agentId 为空表示共享

-- CreateEnum
CREATE TYPE "MemoryDocumentKind" AS ENUM ('memory', 'shared');
CREATE TYPE "MemoryEntryKind" AS ENUM ('fact', 'preference', 'lesson', 'decision');
CREATE TYPE "MemoryPrivacyTier" AS ENUM ('private', 'shared');
CREATE TYPE "MemoryEntrySource" AS ENUM ('manual', 'conversation', 'task', 'import');
CREATE TYPE "MemoryEntryStatus" AS ENUM ('active', 'archived', 'superseded');

-- CreateTable：记忆文档
CREATE TABLE "MemoryDocument" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "agentId" TEXT,
    "kind" "MemoryDocumentKind" NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "sourceKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MemoryDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable：记忆条目
CREATE TABLE "MemoryEntry" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "agentId" TEXT,
    "kind" "MemoryEntryKind" NOT NULL,
    "content" TEXT NOT NULL,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "privacyTier" "MemoryPrivacyTier" NOT NULL DEFAULT 'private',
    "source" "MemoryEntrySource" NOT NULL DEFAULT 'manual',
    "sourceRef" TEXT,
    "confidence" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "status" "MemoryEntryStatus" NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MemoryEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable：每日日记
CREATE TABLE "DailyNote" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "content" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DailyNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable：知识库页面
CREATE TABLE "KnowledgePage" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "pageType" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'active',
    "body" TEXT NOT NULL,
    "sourceIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sourceKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KnowledgePage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MemoryDocument_workspaceId_sourceKey_key" ON "MemoryDocument"("workspaceId", "sourceKey");
CREATE INDEX "MemoryDocument_workspaceId_agentId_kind_idx" ON "MemoryDocument"("workspaceId", "agentId", "kind");

CREATE INDEX "MemoryEntry_workspaceId_agentId_status_idx" ON "MemoryEntry"("workspaceId", "agentId", "status");
CREATE INDEX "MemoryEntry_workspaceId_status_updatedAt_idx" ON "MemoryEntry"("workspaceId", "status", "updatedAt");

CREATE UNIQUE INDEX "DailyNote_workspaceId_agentId_date_key" ON "DailyNote"("workspaceId", "agentId", "date");

CREATE UNIQUE INDEX "KnowledgePage_workspaceId_sourceKey_key" ON "KnowledgePage"("workspaceId", "sourceKey");
CREATE INDEX "KnowledgePage_workspaceId_pageType_idx" ON "KnowledgePage"("workspaceId", "pageType");

-- AddForeignKey
ALTER TABLE "MemoryDocument" ADD CONSTRAINT "MemoryDocument_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MemoryDocument" ADD CONSTRAINT "MemoryDocument_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MemoryEntry" ADD CONSTRAINT "MemoryEntry_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MemoryEntry" ADD CONSTRAINT "MemoryEntry_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DailyNote" ADD CONSTRAINT "DailyNote_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DailyNote" ADD CONSTRAINT "DailyNote_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "KnowledgePage" ADD CONSTRAINT "KnowledgePage_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
