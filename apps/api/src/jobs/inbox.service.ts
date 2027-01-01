import { Injectable } from '@nestjs/common';
import { InboxItem, Prisma } from '@prisma/client';

import { notFound, validationError } from '../errors';
import { PrismaService } from '../prisma.service';
import {
  INBOX_DEFAULT_LIMIT,
  INBOX_MAX_LIMIT,
  parseBooleanParam,
  parseInboxCursorParam,
  parseInboxQueryParam,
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

export interface InboxListResult {
  items: InboxItemView[];
  unreadCount: number;
  nextCursor: string | null;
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

/**
 * 站内收件箱（D-063，REQ-20270101-scheduled-tasks；D-065，REQ-20270101-inbox-enhance）：
 * 列表（关键词搜索与游标分页）、未读数、标为已读、全部已读与删除；按空间隔离。
 */
@Injectable()
export class InboxService {
  constructor(private readonly prisma: PrismaService) {}

  async list(workspaceId: string, query: Record<string, unknown>): Promise<InboxListResult> {
    const limit = parseLimitParam(query.limit, INBOX_DEFAULT_LIMIT, INBOX_MAX_LIMIT);
    if (limit === null) throw validationError();
    const unread = parseBooleanParam(query.unread);
    if (unread === null) throw validationError();
    const keyword = parseInboxQueryParam(query.q);
    if (keyword === null) throw validationError();
    const cursor = parseInboxCursorParam(query.cursor);
    if (cursor === null) throw validationError();

    if (cursor !== undefined) {
      const cursorItem = await this.prisma.inboxItem.findFirst({
        where: { id: cursor, workspaceId },
        select: { id: true },
      });
      if (!cursorItem) throw validationError();
    }

    const where: Prisma.InboxItemWhereInput = {
      workspaceId,
      ...(unread ? { readAt: null } : {}),
      ...(keyword
        ? {
            OR: [
              { title: { contains: keyword, mode: 'insensitive' } },
              { content: { contains: keyword, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [rows, unreadCount] = await Promise.all([
      this.prisma.inboxItem.findMany({
        where,
        include: { task: { select: { name: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
        ...(cursor !== undefined ? { cursor: { id: cursor }, skip: 1 } : {}),
      }),
      this.prisma.inboxItem.count({ where: { workspaceId, readAt: null } }),
    ]);
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore ? page[page.length - 1].id : null;
    return { items: page.map(toInboxView), unreadCount, nextCursor };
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

  /** 删除条目：硬删除；不存在或属于他空间统一 404。 */
  async remove(workspaceId: string, id: string): Promise<void> {
    const result = await this.prisma.inboxItem.deleteMany({ where: { id, workspaceId } });
    if (result.count === 0) throw notFound();
  }
}
