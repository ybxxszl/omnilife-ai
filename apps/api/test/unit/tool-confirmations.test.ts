import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ChatAbortedError } from '../../src/chat/upstream';
import { loadConfig } from '../../src/config';
import { PrismaService } from '../../src/prisma.service';
import {
  ToolConfirmationStatusValue,
  ToolConfirmationsService,
} from '../../src/tools/tool-confirmations.service';

const BASE_ENV = {
  DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test',
  APP_ORIGIN: 'http://localhost:3000',
} as NodeJS.ProcessEnv;

interface FakeRow {
  id: string;
  workspaceId: string;
  conversationId: string;
  toolCallId: string;
  toolName: string;
  arguments: string;
  status: ToolConfirmationStatusValue;
  createdAt: Date;
  expiresAt: Date;
  resolvedAt: Date | null;
}

function createFakePrisma() {
  const rows: FakeRow[] = [];
  let seq = 0;
  const matches = (row: FakeRow, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(([key, value]) => (row as unknown as Record<string, unknown>)[key] === value);
  const pick = <T extends FakeRow>(row: T, select?: Record<string, boolean>): Partial<T> | T => {
    if (!select) return row;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(select)) {
      if (select[key]) out[key] = (row as unknown as Record<string, unknown>)[key];
    }
    return out as Partial<T>;
  };
  const prisma = {
    toolConfirmation: {
      create: async (args: { data: Omit<FakeRow, 'id' | 'resolvedAt'>; select?: Record<string, boolean> }) => {
        seq += 1;
        const row: FakeRow = { id: `conf-${seq}`, resolvedAt: null, ...args.data };
        rows.push(row);
        return pick(row, args.select);
      },
      findFirst: async (args: { where: Record<string, unknown>; select?: Record<string, boolean> }) => {
        const row = rows.find((item) => matches(item, args.where));
        return row ? pick(row, args.select) : null;
      },
      updateMany: async (args: { where: Record<string, unknown>; data: Partial<FakeRow> }) => {
        let count = 0;
        for (const row of rows) {
          if (matches(row, args.where)) {
            Object.assign(row, args.data);
            count += 1;
          }
        }
        return { count };
      },
    },
  };
  return { prisma: prisma as unknown as PrismaService, rows };
}

function service(prisma: PrismaService, ttl = '120'): ToolConfirmationsService {
  return new ToolConfirmationsService(prisma, loadConfig({ ...BASE_ENV, TOOL_CONFIRMATION_TTL_SEC: ttl }));
}

const CALL = { id: 'call_1', name: 'save_memory', arguments: '{"content":"喜欢喝咖啡"}' };

test('create：写入 pending 记录并按 TTL 计算过期时间', async () => {
  const { prisma, rows } = createFakePrisma();
  const confirmations = service(prisma, '30');
  const before = Date.now();
  const created = await confirmations.create('personal', 'conv-1', CALL);
  const after = Date.now();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'pending');
  assert.equal(rows[0].workspaceId, 'personal');
  assert.equal(rows[0].conversationId, 'conv-1');
  assert.equal(rows[0].toolCallId, 'call_1');
  assert.equal(rows[0].toolName, 'save_memory');
  assert.equal(rows[0].arguments, CALL.arguments);
  assert.equal(created.id, rows[0].id);
  assert.ok(created.expiresAt.getTime() >= before + 30_000);
  assert.ok(created.expiresAt.getTime() <= after + 30_000);
});

test('decide：approve/deny 生效；重复确认幂等返回当前状态不覆盖；非法 body 400；不存在或跨空间/会话 404', async () => {
  const { prisma, rows } = createFakePrisma();
  const confirmations = service(prisma);
  const { id } = await confirmations.create('personal', 'conv-1', CALL);

  // 非法 body
  for (const bad of [null, 'approve', [], {}, { decision: 'yes' }, { decision: 1 }]) {
    await assert.rejects(confirmations.decide('personal', 'conv-1', id, bad), (error: unknown) => {
      return (error as { getStatus?: () => number }).getStatus?.() === 400;
    });
  }
  // 不存在或跨空间/会话 → 404
  for (const args of [
    ['personal', 'conv-1', 'missing'],
    ['other', 'conv-1', id],
    ['personal', 'conv-2', id],
  ] as const) {
    await assert.rejects(confirmations.decide(args[0], args[1], args[2], { decision: 'approve' }), (error: unknown) => {
      return (error as { getStatus?: () => number }).getStatus?.() === 404;
    });
  }

  const approved = await confirmations.decide('personal', 'conv-1', id, { decision: 'approve' });
  assert.deepEqual(approved, { confirmation: { id, status: 'approved' } });
  assert.equal(rows[0].status, 'approved');
  assert.ok(rows[0].resolvedAt instanceof Date);

  // 重复确认幂等：不覆盖已有决定
  const again = await confirmations.decide('personal', 'conv-1', id, { decision: 'deny' });
  assert.deepEqual(again, { confirmation: { id, status: 'approved' } });
  assert.equal(rows[0].status, 'approved');

  const second = await confirmations.create('personal', 'conv-1', { ...CALL, id: 'call_2' });
  const denied = await confirmations.decide('personal', 'conv-1', second.id, { decision: 'deny' });
  assert.deepEqual(denied, { confirmation: { id: second.id, status: 'denied' } });
  assert.equal(rows[1].status, 'denied');
});

test('decide：pending 但已过期时置为 expired 并返回当前状态，不覆盖决定', async () => {
  const { prisma, rows } = createFakePrisma();
  const confirmations = service(prisma);
  const { id } = await confirmations.create('personal', 'conv-1', CALL);
  rows[0].expiresAt = new Date(Date.now() - 1000);
  const result = await confirmations.decide('personal', 'conv-1', id, { decision: 'approve' });
  assert.deepEqual(result, { confirmation: { id, status: 'expired' } });
  assert.equal(rows[0].status, 'expired');
  assert.ok(rows[0].resolvedAt instanceof Date);
});

test('waitForDecision：approved / denied / expired 状态直接返回对应决定', async () => {
  const { prisma, rows } = createFakePrisma();
  const confirmations = service(prisma);

  const a = await confirmations.create('personal', 'conv-1', CALL);
  rows[0].status = 'approved';
  assert.deepEqual(await confirmations.waitForDecision('personal', 'conv-1', a.id), { approved: true });

  const b = await confirmations.create('personal', 'conv-1', CALL);
  rows[1].status = 'denied';
  assert.deepEqual(await confirmations.waitForDecision('personal', 'conv-1', b.id), {
    approved: false,
    reason: 'denied',
  });

  const c = await confirmations.create('personal', 'conv-1', CALL);
  rows[2].status = 'cancelled';
  assert.deepEqual(await confirmations.waitForDecision('personal', 'conv-1', c.id), {
    approved: false,
    reason: 'denied',
  });

  const d = await confirmations.create('personal', 'conv-1', CALL);
  rows[3].status = 'expired';
  assert.deepEqual(await confirmations.waitForDecision('personal', 'conv-1', d.id), {
    approved: false,
    reason: 'timeout',
  });
});

test('waitForDecision：轮询等待用户决定；超时置 expired 并返回 timeout', async () => {
  const { prisma, rows } = createFakePrisma();
  const confirmations = service(prisma);

  const pending = await confirmations.create('personal', 'conv-1', CALL);
  setTimeout(() => {
    rows[0].status = 'approved';
    rows[0].resolvedAt = new Date();
  }, 40);
  assert.deepEqual(await confirmations.waitForDecision('personal', 'conv-1', pending.id), { approved: true });

  const timeout = await confirmations.create('personal', 'conv-1', { ...CALL, id: 'call_2' });
  rows[1].expiresAt = new Date(Date.now() - 10);
  assert.deepEqual(await confirmations.waitForDecision('personal', 'conv-1', timeout.id), {
    approved: false,
    reason: 'timeout',
  });
  assert.equal(rows[1].status, 'expired');
  assert.ok(rows[1].resolvedAt instanceof Date);

  // 记录不存在（被清理）按拒绝处理
  assert.deepEqual(await confirmations.waitForDecision('personal', 'conv-1', 'missing'), {
    approved: false,
    reason: 'denied',
  });
});

test('waitForDecision：等待期间中止时把 pending 置为 cancelled 并抛 ChatAbortedError', async () => {
  const { prisma, rows } = createFakePrisma();
  const confirmations = service(prisma);
  const { id } = await confirmations.create('personal', 'conv-1', CALL);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    confirmations.waitForDecision('personal', 'conv-1', id, controller.signal),
    ChatAbortedError,
  );
  assert.equal(rows[0].status, 'cancelled');
  assert.ok(rows[0].resolvedAt instanceof Date);

  // 已处理的决定不会被中止覆盖
  const resolved = await confirmations.create('personal', 'conv-1', { ...CALL, id: 'call_2' });
  rows[1].status = 'approved';
  await assert.rejects(
    confirmations.waitForDecision('personal', 'conv-1', resolved.id, controller.signal),
    ChatAbortedError,
  );
  assert.equal(rows[1].status, 'approved');
});
