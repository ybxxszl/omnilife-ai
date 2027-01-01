import { generationInProgress, notFound } from '../errors';
import { logError } from '../observability/logger';
import { PrismaService } from '../prisma.service';

/** 生成锁心跳间隔：生成期间每 30 秒续期一次。 */
export const GENERATION_LOCK_HEARTBEAT_MS = 30_000;
/** 生成锁过期阈值：超过 120 秒未续期视为持有进程已异常退出，可被新请求回收（D-039）。 */
export const GENERATION_LOCK_STALE_MS = 120_000;

export interface GenerationLockHandle {
  release(): Promise<void>;
}

export interface GenerationLockOptions {
  /** 心跳间隔（毫秒），默认 {@link GENERATION_LOCK_HEARTBEAT_MS}；单测可注入更短值。 */
  heartbeatMs?: number;
  /** 过期阈值（毫秒），默认 {@link GENERATION_LOCK_STALE_MS}；单测可注入更短值。 */
  staleMs?: number;
}

type LockStore = Pick<PrismaService, 'conversation'>;

/**
 * 原子获取会话生成锁（D-039）：仅当 `Conversation.generatingAt` 为空或早于过期阈值时写入当前时间，
 * 多实例共享数据库时同一会话仍互斥。获取失败时区分会话不存在（404）与已有进行中的生成（409）。
 * 持有期间按心跳续期；释放时先等在途心跳落库，再按最新时间戳条件清空，避免把已续期的锁留到过期。
 */
export async function acquireGenerationLock(
  prisma: LockStore,
  scope: { workspaceId: string; conversationId: string },
  options: GenerationLockOptions = {},
): Promise<GenerationLockHandle> {
  const heartbeatMs = options.heartbeatMs ?? GENERATION_LOCK_HEARTBEAT_MS;
  const staleMs = options.staleMs ?? GENERATION_LOCK_STALE_MS;
  const { workspaceId, conversationId } = scope;

  const now = new Date();
  const staleBefore = new Date(now.getTime() - staleMs);
  const acquired = await prisma.conversation.updateMany({
    where: {
      id: conversationId,
      workspaceId,
      OR: [{ generatingAt: null }, { generatingAt: { lt: staleBefore } }],
    },
    data: { generatingAt: now },
  });
  if (acquired.count === 0) {
    const exists = await prisma.conversation.findFirst({
      where: { id: conversationId, workspaceId },
      select: { id: true },
    });
    if (!exists) throw notFound();
    throw generationInProgress();
  }

  let stamp = now;
  let releasing = false;
  let pending: Promise<void> | null = null;
  const heartbeat = setInterval(() => {
    if (releasing || pending) return;
    const next = new Date();
    pending = prisma.conversation
      .updateMany({ where: { id: conversationId, generatingAt: stamp }, data: { generatingAt: next } })
      .then((result) => {
        if (result.count > 0) stamp = next;
      })
      .catch(() => {
        logError('generation_lock.heartbeat_failed', { message: '生成锁心跳续期失败' });
      })
      .finally(() => {
        pending = null;
      });
  }, heartbeatMs);
  heartbeat.unref?.();

  return {
    release: async () => {
      releasing = true;
      clearInterval(heartbeat);
      // 等在途心跳结束：若它已把锁续期到新时间戳，按最新 stamp 释放才不会留下未清掉的锁
      if (pending) await pending;
      await prisma.conversation
        .updateMany({ where: { id: conversationId, generatingAt: stamp }, data: { generatingAt: null } })
        .catch(() => {
          logError('generation_lock.release_failed', { message: '释放生成锁失败' });
        });
    },
  };
}
