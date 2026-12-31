-- REQ-20261231-skills（D-057）：技能表
-- 全局技能 agentId 为空；助手级技能归属 Agent；sourceKey 为导入幂等键（同空间唯一）
-- 同空间同范围 slug 唯一：全局与按助手各一条部分唯一索引

-- CreateTable
CREATE TABLE "Skill" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "agentId" TEXT,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "attachments" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sourceKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Skill_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Skill_workspaceId_sourceKey_key" ON "Skill"("workspaceId", "sourceKey");
CREATE INDEX "Skill_workspaceId_agentId_enabled_idx" ON "Skill"("workspaceId", "agentId", "enabled");
CREATE UNIQUE INDEX "Skill_workspace_global_slug_key" ON "Skill"("workspaceId", "slug") WHERE "agentId" IS NULL;
CREATE UNIQUE INDEX "Skill_workspace_agent_slug_key" ON "Skill"("workspaceId", "agentId", "slug") WHERE "agentId" IS NOT NULL;

-- AddForeignKey
ALTER TABLE "Skill" ADD CONSTRAINT "Skill_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Skill" ADD CONSTRAINT "Skill_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
