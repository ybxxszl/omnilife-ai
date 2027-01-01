/**
 * 写入工具确认（REQ-20261231-tool-write，D-059）：
 * 模型请求写入类工具时先落一条待确认记录（ToolConfirmation），由流式端轮询等待用户决定；
 * 用户经 POST /api/conversations/:id/tool-confirmations/:confirmationId 提交允许/拒绝；
 * 超时未确认自动过期；客户端中止时置为 cancelled。多实例共享数据库时确认状态一致。
 */

import { Inject, Injectable } from '@nestjs/common';
import { logError } from '../observability/logger';

import { ChatAbortedError } from '../chat/upstream';
import { AppConfig } from '../config';
import { notFound, validationError } from '../errors';
import { PrismaService } from '../prisma.service';
import { APP_CONFIG } from '../tokens';

export const CONFIRMATION_POLL_MS = 150;

export type ToolConfirmationStatusValue = 'pending' | 'approved' | 'denied' | 'expired' | 'cancelled';

export interface ToolConfirmationView {
  id: string;
  status: ToolConfirmationStatusValue;
}

export interface ToolConfirmationDecision {
  approved: boolean;
  reason?: 'denied' | 'timeout';
}

export interface ConfirmationCallInput {
  id: string;
  name: string;
  arguments: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

@Injectable()
export class ToolConfirmationsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** 为一次写入工具调用创建待确认记录，返回确认 id 与过期时间。 */
  async create(
    workspaceId: string,
    conversationId: string,
    call: ConfirmationCallInput,
  ): Promise<{ id: string; expiresAt: Date }> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.config.toolConfirmationTtlSec * 1000);
    const row = await this.prisma.toolConfirmation.create({
      data: {
        workspaceId,
        conversationId,
        toolCallId: call.id,
        toolName: call.name,
        arguments: call.arguments,
        status: 'pending',
        createdAt: now,
        expiresAt,
      },
      select: { id: true, expiresAt: true },
    });
    return { id: row.id, expiresAt: row.expiresAt };
  }

  /**
   * 提交用户决定（approve / deny）：仅 pending 且未过期时生效；
   * 已处理/已过期/已取消按当前状态幂等返回，不覆盖已有决定；不存在或他空间/他会话 404。
   */
  async decide(
    workspaceId: string,
    conversationId: string,
    confirmationId: string,
    body: unknown,
  ): Promise<{ confirmation: ToolConfirmationView }> {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw validationError();
    const decision = (body as Record<string, unknown>).decision;
    if (decision !== 'approve' && decision !== 'deny') throw validationError();

    const row = await this.prisma.toolConfirmation.findFirst({
      where: { id: confirmationId, workspaceId, conversationId },
    });
    if (!row) throw notFound();

    const now = new Date();
    if (row.status === 'pending') {
      if (row.expiresAt.getTime() <= now.getTime()) {
        await this.prisma.toolConfirmation.updateMany({
          where: { id: row.id, status: 'pending' },
          data: { status: 'expired', resolvedAt: now },
        });
      } else {
        const target: ToolConfirmationStatusValue = decision === 'approve' ? 'approved' : 'denied';
        await this.prisma.toolConfirmation.updateMany({
          where: { id: row.id, status: 'pending' },
          data: { status: target, resolvedAt: now },
        });
      }
    }

    const current = await this.prisma.toolConfirmation.findFirst({
      where: { id: row.id, workspaceId, conversationId },
      select: { id: true, status: true },
    });
    if (!current) throw notFound();
    return { confirmation: { id: current.id, status: current.status as ToolConfirmationStatusValue } };
  }

  /**
   * 流式端等待确认结果：轮询数据库直到 approved / denied / expired / cancelled 或中止；
   * 超时把 pending 置为 expired；中止把 pending 置为 cancelled 并抛 ChatAbortedError。
   */
  async waitForDecision(
    workspaceId: string,
    conversationId: string,
    confirmationId: string,
    signal?: AbortSignal,
  ): Promise<ToolConfirmationDecision> {
    for (;;) {
      if (signal?.aborted) {
        await this.markCancelled(confirmationId);
        throw new ChatAbortedError();
      }
      const row = await this.prisma.toolConfirmation.findFirst({
        where: { id: confirmationId, workspaceId, conversationId },
        select: { id: true, status: true, expiresAt: true },
      });
      if (!row) return { approved: false, reason: 'denied' };
      if (row.status === 'approved') return { approved: true };
      if (row.status === 'denied' || row.status === 'cancelled') {
        return { approved: false, reason: 'denied' };
      }
      if (row.status === 'expired') return { approved: false, reason: 'timeout' };
      if (row.expiresAt.getTime() <= Date.now()) {
        await this.prisma.toolConfirmation.updateMany({
          where: { id: row.id, status: 'pending' },
          data: { status: 'expired', resolvedAt: new Date() },
        });
        return { approved: false, reason: 'timeout' };
      }
      await sleep(CONFIRMATION_POLL_MS);
    }
  }

  private async markCancelled(confirmationId: string): Promise<void> {
    try {
      await this.prisma.toolConfirmation.updateMany({
        where: { id: confirmationId, status: 'pending' },
        data: { status: 'cancelled', resolvedAt: new Date() },
      });
    } catch {
      logError('tools.confirmation_cancel_failed', { message: '标记工具确认取消失败' });
    }
  }
}
