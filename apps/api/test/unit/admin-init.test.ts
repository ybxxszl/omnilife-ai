import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AdminInitError, ensureAdminInitialized } from '../../src/admin-init';
import { PrismaService } from '../../src/prisma.service';

interface CreatedUser {
  workspaceId: string;
  username: string;
  passwordHash: string;
}

function createFakePrisma(options: {
  existingUsers?: { id: string }[];
  createError?: unknown;
  onSecondLookup?: { id: string } | null;
} = {}) {
  const createdUsers: CreatedUser[] = [];
  const createdWorkspaces: { id: string; name: string }[] = [];
  let lookups = 0;

  const tx = {
    workspace: {
      create: async ({ data }: { data: { id: string; name: string } }) => {
        createdWorkspaces.push(data);
        return data;
      },
    },
    user: {
      create: async ({ data }: { data: CreatedUser }) => {
        if (options.createError) throw options.createError;
        createdUsers.push(data);
        return { id: 'u1', ...data };
      },
    },
  };

  const prisma = {
    user: {
      findFirst: async () => {
        lookups += 1;
        if (lookups === 1) return options.existingUsers?.[0] ?? null;
        if (options.onSecondLookup !== undefined) return options.onSecondLookup;
        return options.existingUsers?.[0] ?? null;
      },
    },
    $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx),
  };

  return { prisma: prisma as unknown as PrismaService, createdUsers, createdWorkspaces };
}

const hasher = {
  hash: async (password: string) => `hashed:${password}`,
  verify: async () => true,
};

test('已有用户时正常返回，不再创建也不校验环境变量', async () => {
  const fake = createFakePrisma({ existingUsers: [{ id: 'u1' }] });
  const result = await ensureAdminInitialized(fake.prisma, {}, hasher);
  assert.deepEqual(result, { initialized: true, created: false });
  assert.equal(fake.createdUsers.length, 0);
});

test('未初始化且缺 ADMIN_USERNAME 时抛 AdminInitError，不泄露密码', async () => {
  const fake = createFakePrisma();
  await assert.rejects(
    ensureAdminInitialized(fake.prisma, { adminPassword: 'supersecret-1' }, hasher),
    (error: unknown) => {
      assert.ok(error instanceof AdminInitError);
      assert.match(error.message, /ADMIN_USERNAME/);
      assert.equal(error.message.includes('supersecret-1'), false);
      return true;
    },
  );
});

test('未初始化且 ADMIN_PASSWORD 不合法时抛 AdminInitError，不回显密码值', async () => {
  const fake = createFakePrisma();
  await assert.rejects(
    ensureAdminInitialized(fake.prisma, { adminUsername: 'admin', adminPassword: 'short' }, hasher),
    (error: unknown) => {
      assert.ok(error instanceof AdminInitError);
      assert.match(error.message, /ADMIN_PASSWORD/);
      assert.equal(error.message.includes('short'), false);
      return true;
    },
  );
  assert.equal(fake.createdUsers.length, 0);
});

test('首次初始化在事务中创建个人空间与管理员，用户名去首尾空白、密码存哈希', async () => {
  const fake = createFakePrisma();
  const result = await ensureAdminInitialized(
    fake.prisma,
    { adminUsername: '  admin  ', adminPassword: 'init-pass-1234' },
    hasher,
  );
  assert.deepEqual(result, { initialized: true, created: true });
  assert.deepEqual(fake.createdWorkspaces, [{ id: 'personal', name: '个人空间' }]);
  assert.equal(fake.createdUsers.length, 1);
  assert.equal(fake.createdUsers[0].workspaceId, 'personal');
  assert.equal(fake.createdUsers[0].username, 'admin');
  assert.equal(fake.createdUsers[0].passwordHash, 'hashed:init-pass-1234');
  assert.notEqual(fake.createdUsers[0].passwordHash, 'init-pass-1234');
});

test('并发初始化遇到唯一约束冲突：已存在用户则按已初始化继续，否则抛出', async () => {
  const { Prisma } = await import('@prisma/client');
  const uniqueError = new Prisma.PrismaClientKnownRequestError('unique', {
    code: 'P2002',
    clientVersion: '6.12.0',
    meta: { target: ['User_username_key'] },
  });

  const recovered = createFakePrisma({ createError: uniqueError, onSecondLookup: { id: 'u1' } });
  const ok = await ensureAdminInitialized(
    recovered.prisma,
    { adminUsername: 'admin', adminPassword: 'init-pass-1234' },
    hasher,
  );
  assert.deepEqual(ok, { initialized: true, created: false });

  const failed = createFakePrisma({ createError: uniqueError, onSecondLookup: null });
  await assert.rejects(
    ensureAdminInitialized(
      failed.prisma,
      { adminUsername: 'admin', adminPassword: 'init-pass-1234' },
      hasher,
    ),
    (error: unknown) => error === uniqueError,
  );
});

test('非唯一约束错误不吞掉', async () => {
  const other = new Error('connection lost');
  const fake = createFakePrisma({ createError: other });
  await assert.rejects(
    ensureAdminInitialized(
      fake.prisma,
      { adminUsername: 'admin', adminPassword: 'init-pass-1234' },
      hasher,
    ),
    (error: unknown) => error === other,
  );
});
