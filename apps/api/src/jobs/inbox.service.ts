import { Injectable } from '@nestjs/common';
import { InboxItem, Prisma } from '@prisma/client';

import { notFound, validationError } from '../errors';
import { PrismaService } from '../prisma.service';
import {
  INBOX_DEFAULT_LIMIT,
  INBOX_EXPORT_MAX,
  INBOX_MAX_LIMIT,
  parseBooleanParam,
  parseInboxBulkIds,
  parseInboxCursorParam,
  parseInboxQueryParam,
  parseInboxTaskFilterParam,
  parseInboxTimeParam,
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

export interface InboxExportResult {
  generatedAt: string;
  total: number;
  truncated: boolean;
  items: InboxItemView[];
}

interface InboxFilters {
  unread?: boolean;
  keyword?: string;
  taskFilter?: string;
  from?: string;
  to?: string;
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
 * 站内收件箱（D-063，REQ-20270101-scheduled-tasks；D-065，REQ-20270101-inbox-enhance；
 * D-066，REQ-20270101-inbox-bulk；D-068，REQ-20270101-inbox-filter）：列表（关键词搜索、
 * 按任务与时间范围筛选、游标分页）、未读数、标为已读、全部已读、单条/批量删除、清空与导出；按空间隔离。
 */
@Injectable()
export class InboxService {
  constructor(private readonly prisma: PrismaService) {}

  /** 解析列表与导出共用的筛选条件（q / unread / taskId / from / to），非法统一 400。 */
  private parseFilters(query: Record<string, unknown>): InboxFilters {
    const unread = parseBooleanParam(query.unread);
    if (unread === null) throw validationError();
    const keyword = parseInboxQueryParam(query.q);
    if (keyword === null) throw validationError();
    const taskFilter = parseInboxTaskFilterParam(query.taskId);
    if (taskFilter === null) throw validationError();
    const from = parseInboxTimeParam(query.from);
    if (from === null) throw validationError();
    const to = parseInboxTimeParam(query.to);
    if (to === null) throw validationError();
    if (from !== undefined && to !== undefined && Date.parse(from) > Date.parse(to)) {
      throw validationError();
    }
    return { unread, keyword, taskFilter, from, to };
  }

  private buildWhere(workspaceId: string, filters: InboxFilters): Prisma.InboxItemWhereInput {
    const { unread, keyword, taskFilter, from, to } = filters;
    return {
      workspaceId,
      ...(unread ? { readAt: null } : {}),
      ...(taskFilter !== undefined ? { taskId: taskFilter === 'none' ? null : taskFilter } : {}),
      ...(from !== undefined || to !== undefined
        ? {
            createdAt: {
              ...(from !== undefined ? { gte: new Date(from) } : {}),
              ...(to !== undefined ? { lte: new Date(to) } : {}),
            },
          }
        : {}),
      ...(keyword
        ? {
            OR: [
              { title: { contains: keyword, mode: 'insensitive' } },
              { content: { contains: keyword, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
  }

  async list(workspaceId: string, query: Record<string, unknown>): Promise<InboxListResult> {
    const limit = parseLimitParam(query.limit, INBOX_DEFAULT_LIMIT, INBOX_MAX_LIMIT);
    if (limit === null) throw validationError();
    const filters = this.parseFilters(query);
    const cursor = parseInboxCursorParam(query.cursor);
    if (cursor === null) throw validationError();

    if (cursor !== undefined) {
      const cursorItem = await this.prisma.inboxItem.findFirst({
        where: { id: cursor, workspaceId },
        select: { id: true },
      });
      if (!cursorItem) throw validationError();
    }

    const where = this.buildWhere(workspaceId, filters);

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

  /** 批量删除（D-066）：只删当前空间命中的 id，忽略不存在或他空间的 id，返回实际删除数与剩余未读数。 */
  async bulkRemove(workspaceId: string, body: unknown): Promise<{ deleted: number; unreadCount: number }> {
    const raw = body !== null && typeof body === 'object' ? (body as { ids?: unknown }).ids : undefined;
    const ids = parseInboxBulkIds(raw);
    if (ids === null) throw validationError();
    const result = await this.prisma.inboxItem.deleteMany({ where: { workspaceId, id: { in: ids } } });
    const unreadCount = await this.prisma.inboxItem.count({ where: { workspaceId, readAt: null } });
    return { deleted: result.count, unreadCount };
  }

  /** 清空收件箱（D-066）：删除当前空间全部条目，未读必然归零；他空间不受影响。 */
  async clear(workspaceId: string): Promise<{ deleted: number; unreadCount: number }> {
    const result = await this.prisma.inboxItem.deleteMany({ where: { workspaceId } });
    return { deleted: result.count, unreadCount: 0 };
  }

  /** 导出收件箱（D-066、D-068）：按 q / unread / taskId / from / to 筛选，排序与列表一致，最多 2000 条并标记是否截断。 */
  async exportItems(workspaceId: string, query: Record<string, unknown>): Promise<InboxExportResult> {
    const filters = this.parseFilters(query);
    const rows = await this.prisma.inboxItem.findMany({
      where: this.buildWhere(workspaceId, filters),
      include: { task: { select: { name: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: INBOX_EXPORT_MAX + 1,
    });
    const truncated = rows.length > INBOX_EXPORT_MAX;
    const items = (truncated ? rows.slice(0, INBOX_EXPORT_MAX) : rows).map(toInboxView);
    return { generatedAt: new Date().toISOString(), total: items.length, truncated, items };
  }
}
