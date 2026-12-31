-- REQ-20261231-tools（D-058）：按助手工具授权策略
-- toolPolicy 为 JSON：{ allow: string[] | null, deny: string[] }；NULL 为默认策略（只读允许、写入拒绝）

-- AlterTable
ALTER TABLE "Agent" ADD COLUMN "toolPolicy" JSONB;
