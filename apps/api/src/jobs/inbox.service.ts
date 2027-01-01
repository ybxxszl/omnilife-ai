import { Injectable } from '@nestjs/common';
import { InboxItem } from '@prisma/client';

import { notFound, validationError } from '../errors';
import { PrismaService } from '../prisma.service';
import {
  INBOX_DEFAULT_LIMIT,
  INBOX_MAX_LIMIT,
  parseBooleanParam,
  parseLimitParam,
} from './scheduled-tasks-input';

export interface InboxItemView {
  id: string;
  title: string;
  content: string;
  taskId: string | null;
  taskName: string | null;
  runId: string | null;
  readAt: string | null;
  createdAt: string;
}

type InboxItemWithTask = InboxItem & { task: { name: string } | null };

function toInboxView(item: InboxItemWithTask): InboxItemView {
  return {
    id: item.id,
    title: item.title,
    content: item.content,
    taskId: item.taskId,
    taskName: item.task ? item.task.name : null,
    runId: item.runId,
    readAt: item.readAt ? item.readAt.toISOString() : null,
    createdAt: item.createdAt.toISOString(),
  };
}

/** 站内收件箱（D-063，REQ-20270101-scheduled-tasks）：只读列表、未读数、标为已读与全部已读；按空间隔离。 */
@Injectable()
export class InboxService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    workspaceId: string,
    query: Record<string, unknown>,
  ): Promise<{ items: InboxItemView[]; unreadCount: number }> {
    const limit = parseLimitParam(query.limit, INBOX_DEFAULT_LIMIT, INBOX_MAX_LIMIT);
    if (limit === null) throw validationError();
    const unread = parseBooleanParam(query.unread);
    if (unread === null) throw validationError();

    const [items, unreadCount] = await Promise.all([
      this.prisma.inboxItem.findMany({
        where: { workspaceId, ...(unread ? { readAt: null } : {}) },
        include: { task: { select: { name: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit,
      }),
      this.prisma.inboxItem.count({ where: { workspaceId, readAt: null } }),
    ]);
    return { items: items.map(toInboxView), unreadCount };
  }

  async unreadCount(workspaceId: string): Promise<{ unreadCount: number }> {
    const unreadCount = await this.prisma.inboxItem.count({ where: { workspaceId, readAt: null } });
    return { unreadCount };
  }

  /** 标为已读：幂等，已读条目再次标记直接返回原状态。 */
  async markRead(workspaceId: string, id: string): Promise<{ item: InboxItemView }> {
    const item = await this.prisma.inboxItem.findFirst({
      where: { id, workspaceId },
      include: { task: { select: { name: true } } },
    });
    if (!item) throw notFound();
    if (item.readAt) return { item: toInboxView(item) };
    const readAt = new Date();
    await this.prisma.inboxItem.updateMany({ where: { id, workspaceId, readAt: null }, data: { readAt } });
    return { item: toInboxView({ ...item, readAt }) };
  }

  async markAllRead(workspaceId: string): Promise<{ updated: number; unreadCount: number }> {
    const result = await this.prisma.inboxItem.updateMany({
      where: { workspaceId, readAt: null },
      data: { readAt: new Date() },
    });
    return { updated: result.count, unreadCount: 0 };
  }
}
