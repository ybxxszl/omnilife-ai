import { Injectable } from '@nestjs/common';
import { Agent } from '@prisma/client';

import { PrismaService } from '../prisma.service';

export interface AgentView {
  id: string;
  slug: string;
  name: string;
  emoji: string;
  theme: string;
  isDefault: boolean;
}

function toAgentView(row: Agent): AgentView {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    emoji: row.emoji,
    theme: row.theme,
    isDefault: row.isDefault,
  };
}

@Injectable()
export class AgentService {
  constructor(private readonly prisma: PrismaService) {}

  /** 启用助手列表（按 sortOrder 升序）；只返回展示字段，不回传人格正文。 */
  async listAgents(workspaceId: string): Promise<{ agents: AgentView[] }> {
    const rows = await this.prisma.agent.findMany({
      where: { workspaceId, enabled: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return { agents: rows.map(toAgentView) };
  }
}
