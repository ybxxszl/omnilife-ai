import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpException } from '@nestjs/common';

import { PrismaService } from '../../src/prisma.service';
import { acquireGenerationLock, GENERATION_LOCK_HEARTBEAT_MS, GENERATION_LOCK_STALE_MS } from '../../src/chat/generation-lock';

type LockPrisma = Pick<PrismaService, 'conversation'>;
type ExpectedGeneratingAt = null | Date | { lt: Date };

interface LockRow {
  generatingAt: Date | null;
}

interface LockUpdateManyArgs {
  where: {
    id: string;
    workspaceId?: string;
    generatingAt?: ExpectedGeneratingAt;
    OR?: { generatingAt: ExpectedGeneratingAt }[];
  };
  data: { generatingAt: Date | null };
}

/** 内存版生成锁存储：语义对齐 Prisma 的 updateMany 条件更新（generatingAt 为空 / 早于阈值 / 等于指定时间戳）。 */
function createFakeLockStore() {
  const rows = new Map<string, LockRow>();
  let renewBlocker: { promise: Promise<void> } | null = null;
  let notifyRenew: (() => void) | null = null;

  function matches(current: Date | null, expected: ExpectedGeneratingAt): boolean {
    if (expected === null) return current === null;
    if (expected instanceof Date) return current !== null && current.getTime() === expected.getTime();
    return current !== null && current.getTime() < expected.lt.getTime();
  }

  const prisma = {
    conversation: {
      async updateMany(args: LockUpdateManyArgs): Promise<{ count: number }> {
        const row = rows.get(args.where.id);
        if (!row) return { count: 0 };
        const { where } = args;
        const matched =
          (where.generatingAt === undefined || matches(row.generatingAt, where.generatingAt)) &&
          (!where.OR || where.OR.some((condition) => matches(row.generatingAt, condition.generatingAt)));
        if (!matched) return { count: 0 };
        // 心跳续期（where.generatingAt 为 Date 且 data.generatingAt 为 Date）可被阻塞，用于构造「释放与在途心跳竞态」
        if (where.generatingAt instanceof Date && args.data.generatingAt instanceof Date) {
          notifyRenew?.();
          if (renewBlocker) await renewBlocker.promise;
        }
        row.generatingAt = args.data.generatingAt;
        return { count: 1 };
      },
      async findFirst(args: { where: { id: string } }): Promise<{ id: string } | null> {
        return rows.has(args.where.id) ? { id: args.where.id } : null;
      },
    },
  };

  return {
    prisma: prisma as unknown as LockPrisma,
    rows,
    /** 阻塞下一次心跳续期，返回「已进入心跳」与「放行心跳」两个控制点。 */
    blockRenew(): { started: Promise<void>; finish: () => void } {
      let resolveBlocker: () => void = () => undefined;
      const promise = new Promise<void>((resolve) => {
        resolveBlocker = resolve;
      });
      let resolveStarted: () => void = () => undefined;
      const started = new Promise<void>((resolve) => {
        resolveStarted = resolve;
      });
      renewBlocker = { promise };
      notifyRenew = () => resolveStarted();
      return {
        started,
        finish: () => {
          resolveBlocker();
          renewBlocker = null;
          notifyRenew = null;
        },
      };
    },
  };
}

function isHttpStatus(status: number) {
  return (error: unknown): boolean => error instanceof HttpException && error.getStatus() === status;
}

async function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`等待超时：${label}`)), 1_000);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test('默认心跳间隔 30 秒、过期阈值 120 秒（D-039）', () => {
  assert.equal(GENERATION_LOCK_HEARTBEAT_MS, 30_000);
  assert.equal(GENERATION_LOCK_STALE_MS, 120_000);
});

test('原子获取：空闲会话写入 generatingAt；进行中再获取 409；会话不存在 404', async () => {
  const store = createFakeLockStore();
  store.rows.set('conv-1', { generatingAt: null });
  const scope = { workspaceId: 'personal', conversationId: 'conv-1' };

  const lock = await acquireGenerationLock(store.prisma, scope, { heartbeatMs: 60_000 });
  assert.ok(store.rows.get('conv-1')?.generatingAt instanceof Date);

  await assert.rejects(acquireGenerationLock(store.prisma, scope, { heartbeatMs: 60_000 }), isHttpStatus(409));
  await assert.rejects(
    acquireGenerationLock(store.prisma, { workspaceId: 'personal', conversationId: 'missing' }),
    isHttpStatus(404),
  );

  await lock.release();
  assert.equal(store.rows.get('conv-1')?.generatingAt, null);
  // 释放后可再次获取
  const again = await acquireGenerationLock(store.prisma, scope, { heartbeatMs: 60_000 });
  await again.release();
});

test('过期锁回收：generatingAt 早于阈值视为过期，可被新请求重新获取', async () => {
  const store = createFakeLockStore();
  const staleAt = new Date(Date.now() - 5_000);
  store.rows.set('conv-1', { generatingAt: staleAt });

  const lock = await acquireGenerationLock(
    store.prisma,
    { workspaceId: 'personal', conversationId: 'conv-1' },
    { heartbeatMs: 60_000, staleMs: 1_000 },
  );
  const renewed = store.rows.get('conv-1')?.generatingAt;
  assert.ok(renewed instanceof Date);
  assert.ok(renewed.getTime() > staleAt.getTime());
  await lock.release();
  assert.equal(store.rows.get('conv-1')?.generatingAt, null);
});

test('心跳续期：持有期间按间隔刷新 generatingAt，超过原阈值仍保持锁定', async () => {
  const store = createFakeLockStore();
  store.rows.set('conv-1', { generatingAt: null });
  const scope = { workspaceId: 'personal', conversationId: 'conv-1' };

  const lock = await acquireGenerationLock(store.prisma, scope, { heartbeatMs: 10, staleMs: 60 });
  const acquiredAt = store.rows.get('conv-1')?.generatingAt?.getTime();
  assert.ok(acquiredAt !== undefined);

  await sleep(35);
  const renewedAt = store.rows.get('conv-1')?.generatingAt?.getTime();
  assert.ok(renewedAt !== undefined);
  assert.ok(renewedAt > acquiredAt, `心跳应刷新时间戳（原 ${acquiredAt}，现 ${renewedAt}）`);
  // 原获取时刻已超过 staleMs，但续期后仍不可被抢占
  await assert.rejects(acquireGenerationLock(store.prisma, scope, { heartbeatMs: 10, staleMs: 60 }), isHttpStatus(409));

  await lock.release();
  assert.equal(store.rows.get('conv-1')?.generatingAt, null);
});

test('释放与在途心跳竞态：等待在途续期落库后按最新时间戳释放，不残留锁', async () => {
  const store = createFakeLockStore();
  store.rows.set('conv-1', { generatingAt: null });
  const scope = { workspaceId: 'personal', conversationId: 'conv-1' };

  const lock = await acquireGenerationLock(store.prisma, scope, { heartbeatMs: 10, staleMs: 60 });
  const blocker = store.blockRenew();
  await withTimeout(blocker.started, '心跳进入续期');

  // 心跳请求仍在途时开始释放：必须先等它落库，再按续期后的新时间戳清锁
  const released = lock.release();
  await sleep(5);
  blocker.finish();
  await withTimeout(released, '释放完成');

  assert.equal(store.rows.get('conv-1')?.generatingAt, null);
  // 释放后不再有心跳续期
  await sleep(30);
  assert.equal(store.rows.get('conv-1')?.generatingAt, null);
});
