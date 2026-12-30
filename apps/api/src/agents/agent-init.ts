import { Prisma } from '@prisma/client';

import { PrismaService } from '../prisma.service';
import { AGENT_SEEDS, DEFAULT_USER_PROFILE } from './agent-seed';

export interface AgentInitResult {
  created: number;
  updated: number;
}

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/**
 * 启动时幂等补齐助手种子与用户画像（REQ-20261230-agent-persona）：
 * - 缺失的助手创建；升级迁移插入的空人格 main 占位补齐正文；
 * - 已有助手（含用户修改过的人格）不覆盖；
 * - 并发启动的唯一约束冲突忽略，不吞其它错误。
 */
export async function ensureAgentsInitialized(
  prisma: PrismaService,
  workspaceId?: string,
): Promise<AgentInitResult> {
  const workspaces = workspaceId
    ? [{ id: workspaceId }]
    : await prisma.workspace.findMany({ select: { id: true } });

  let created = 0;
  let updated = 0;

  for (const workspace of workspaces) {
    for (const seed of AGENT_SEEDS) {
      const existing = await prisma.agent.findUnique({
        where: { workspaceId_slug: { workspaceId: workspace.id, slug: seed.slug } },
      });
      if (!existing) {
        try {
          await prisma.agent.create({
            data: {
              workspaceId: workspace.id,
              slug: seed.slug,
              name: seed.name,
              emoji: seed.emoji,
              theme: seed.theme,
              identity: seed.identity,
              soul: seed.soul,
              rules: seed.rules,
              isDefault: seed.isDefault,
              sortOrder: seed.sortOrder,
            },
          });
          created += 1;
        } catch (error) {
          if (!isUniqueConstraintError(error)) throw error;
        }
        continue;
      }
      // 升级迁移创建的 main 占位（人格正文为空）补齐种子；非空人格视为已有内容，不覆盖
      if (existing.identity.trim() === '' && existing.soul.trim() === '') {
        await prisma.agent.update({
          where: { id: existing.id },
          data: {
            name: seed.name,
            emoji: seed.emoji,
            theme: seed.theme,
            identity: seed.identity,
            soul: seed.soul,
            rules: seed.rules,
            isDefault: seed.isDefault,
            sortOrder: seed.sortOrder,
          },
        });
        updated += 1;
      }
    }

    const profile = await prisma.userProfile.findUnique({ where: { workspaceId: workspace.id } });
    if (!profile) {
      try {
        await prisma.userProfile.create({
          data: { workspaceId: workspace.id, content: DEFAULT_USER_PROFILE },
        });
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error;
      }
    }
  }

  return { created, updated };
}
