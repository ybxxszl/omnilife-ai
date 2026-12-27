import assert from 'node:assert/strict';
import { test } from 'node:test';

import { HttpException } from '@nestjs/common';

import { AuthService } from '../../src/auth/auth.service';
import { LoginRateLimiter } from '../../src/auth/rate-limiter';
import { generateSessionToken, hashSessionToken } from '../../src/auth/session-token';
import { loadConfig } from '../../src/config';
import { PrismaService } from '../../src/prisma.service';

const config = loadConfig({
  DATABASE_URL: 'postgresql://x:x@localhost:5432/x',
  APP_ORIGIN: 'http://localhost:3000',
});
const APP_ORIGIN = config.appOrigin;

interface SessionCreate {
  data: {
    userId: string;
    tokenHash: string;
    createdAt: Date;
    lastActiveAt: Date;
    expiresAt: Date;
  };
}

function createDeps(options: { userExists?: boolean; maxFailures?: number } = {}) {
  let now = Date.parse('2026-12-27T12:00:00.000Z');
  const verifyCalls: Array<[string, string]> = [];
  const createdSessions: SessionCreate[] = [];
  const deletedWhere: unknown[] = [];
  let updatedLastActive = 0;

  const storedHash = 'stored-password-hash';
  const userRow = {
    id: 'u1',
    workspaceId: 'personal',
    username: 'admin',
    passwordHash: storedHash,
    createdAt: new Date(),
    updatedAt: new Date(),
    workspace: { id: 'personal', name: '个人空间', createdAt: new Date() },
  };

  const prisma = {
    user: {
      findUnique: async ({ where }: { where: { username: string } }) => {
        if (!options.userExists) return null;
        return where.username === 'admin' ? userRow : null;
      },
    },
    authSession: {
      deleteMany: async (args: unknown) => {
        deletedWhere.push(args);
        return { count: 0 };
      },
      create: async (args: SessionCreate) => {
        createdSessions.push(args);
        return { id: 's1', ...args.data };
      },
    },
  } as unknown as PrismaService;

  const hasher = {
    hash: async () => 'unused',
    verify: async (passwordHash: string, password: string) => {
      verifyCalls.push([passwordHash, password]);
      return options.userExists === true && passwordHash === storedHash && password === 'correct-pass';
    },
  };

  const limiter = new LoginRateLimiter(options.maxFailures ?? 10, 900_000, () => now);
  const service = new AuthService(prisma, config, limiter, hasher, 'dummy-hash-value');

  return {
    service,
    limiter,
    verifyCalls,
    createdSessions,
    deletedWhere,
    storedHash,
    advance: (ms: number) => {
      now += ms;
    },
    touchUpdated: () => {
      updatedLastActive += 1;
    },
    updatedLastActive: () => updatedLastActive,
  };
}

function isHttpError(status: number, code: string): (error: unknown) => boolean {
  return (error: unknown) => {
    assert.ok(error instanceof HttpException, `应抛 HttpException，实际：${String(error)}`);
    assert.equal(error.getStatus(), status);
    const body = error.getResponse() as { code: string; message: string };
    assert.equal(body.code, code);
    assert.equal(typeof body.message, 'string');
    return true;
  };
}

test('未知用户名：执行一次假哈希校验并计失败，返回统一 401', async () => {
  const deps = createDeps({ userExists: false });
  await assert.rejects(
    deps.service.login({ username: 'nobody', password: 'whatever' }, '1.2.3.4'),
    isHttpError(401, 'INVALID_CREDENTIALS'),
  );
  assert.deepEqual(deps.verifyCalls, [['dummy-hash-value', 'whatever']]);
  assert.equal(deps.createdSessions.length, 0);
  // 计数进入节流：第 11 次请求起 429
  let lastError: unknown;
  for (let i = 0; i < 9; i += 1) {
    try {
      await deps.service.login({ username: 'nobody', password: 'whatever' }, '1.2.3.4');
    } catch (error) {
      lastError = error;
    }
  }
  assert.ok(lastError instanceof HttpException);
  assert.equal(lastError.getStatus(), 401);
  await assert.rejects(
    deps.service.login({ username: 'nobody', password: 'whatever' }, '1.2.3.4'),
    (error: unknown) => {
      assert.ok(error instanceof HttpException);
      assert.equal(error.getStatus(), 429);
      assert.equal((error.getResponse() as { code: string }).code, 'TOO_MANY_ATTEMPTS');
      return true;
    },
  );
});

test('已存在用户但密码错误：用存储哈希校验并计失败', async () => {
  const deps = createDeps({ userExists: true });
  await assert.rejects(
    deps.service.login({ username: 'admin', password: 'wrong-pass' }, '1.2.3.4'),
    isHttpError(401, 'INVALID_CREDENTIALS'),
  );
  assert.deepEqual(deps.verifyCalls, [['stored-password-hash', 'wrong-pass']]);
  assert.equal(deps.createdSessions.length, 0);
});

test('登录成功：令牌≥256bit、DB 只存 SHA-256、7 天绝对过期、清理过期会话、计数清零', async () => {
  const deps = createDeps({ userExists: true, maxFailures: 3 });
  // 先失败 2 次（未达上限）
  for (let i = 0; i < 2; i += 1) {
    await assert.rejects(
      deps.service.login({ username: 'admin', password: 'wrong' }, '1.2.3.4'),
      isHttpError(401, 'INVALID_CREDENTIALS'),
    );
  }
  // 成功登录清零计数：再失败 2 次仍为 401 而非 429
  const result = await deps.service.login(
    { username: '  admin  ', password: 'correct-pass' },
    '1.2.3.4',
  );
  assert.equal(result.user.username, 'admin');
  assert.equal(result.workspace.id, 'personal');
  assert.match(result.token, /^[A-Za-z0-9_-]{43}$/);

  const created = deps.createdSessions[0].data;
  assert.equal(created.userId, 'u1');
  assert.equal(created.tokenHash, hashSessionToken(result.token));
  assert.notEqual(created.tokenHash, result.token);
  assert.equal(created.tokenHash.length, 64);
  assert.equal(created.expiresAt.getTime() - created.createdAt.getTime(), 7 * 24 * 60 * 60 * 1000);
  assert.equal(created.lastActiveAt.getTime(), created.createdAt.getTime());

  assert.equal(deps.deletedWhere.length, 1);
  assert.deepEqual(deps.deletedWhere[0], {
    where: { userId: 'u1', expiresAt: { lt: created.createdAt } },
  });

  for (let i = 0; i < 2; i += 1) {
    await assert.rejects(
      deps.service.login({ username: 'admin', password: 'wrong' }, '1.2.3.4'),
      isHttpError(401, 'INVALID_CREDENTIALS'),
    );
  }
  // 第 3 次失败后达到上限，下一次请求（即使正确密码）返回 429
  await assert.rejects(
    deps.service.login({ username: 'admin', password: 'wrong' }, '1.2.3.4'),
    isHttpError(401, 'INVALID_CREDENTIALS'),
  );
  await assert.rejects(
    deps.service.login({ username: 'admin', password: 'correct-pass' }, '1.2.3.4'),
    (error: unknown) => {
      assert.ok(error instanceof HttpException);
      assert.equal(error.getStatus(), 429);
      return true;
    },
  );
});

test('节流超限优先于账密校验：正确密码在超限窗口内也返回 429', async () => {
  const deps = createDeps({ userExists: true, maxFailures: 1 });
  await assert.rejects(
    deps.service.login({ username: 'admin', password: 'wrong' }, '9.9.9.9'),
    isHttpError(401, 'INVALID_CREDENTIALS'),
  );
  await assert.rejects(
    deps.service.login({ username: 'admin', password: 'correct-pass' }, '9.9.9.9'),
    (error: unknown) => {
      assert.ok(error instanceof HttpException);
      assert.equal(error.getStatus(), 429);
      assert.equal((error.getResponse() as { code: string }).code, 'TOO_MANY_ATTEMPTS');
      return true;
    },
  );
  // 其它来源不受影响
  const ok = await deps.service.login({ username: 'admin', password: 'correct-pass' }, '8.8.8.8');
  assert.equal(ok.user.username, 'admin');
});

test('请求体校验：缺字段/类型错误/超长返回 400，不触发哈希校验与节流计数', async () => {
  const deps = createDeps({ userExists: true });
  const invalidInputs: unknown[] = [
    null,
    undefined,
    [],
    {},
    { username: 'admin' },
    { password: 'x' },
    { username: 123, password: 'x' },
    { username: 'admin', password: 123 },
    { username: 'a'.repeat(65), password: 'x' },
    { username: 'admin', password: 'x'.repeat(129) },
    { username: 'ad\u0000min', password: 'x' },
  ];
  for (const input of invalidInputs) {
    await assert.rejects(deps.service.login(input, '1.2.3.4'), isHttpError(400, 'VALIDATION_ERROR'));
  }
  assert.equal(deps.verifyCalls.length, 0);
  // 计数未被污染：仍可正常登录
  const ok = await deps.service.login({ username: 'admin', password: 'correct-pass' }, '1.2.3.4');
  assert.equal(ok.user.username, 'admin');
});

test('登出：删除令牌哈希对应会话；无令牌时不查库', async () => {
  const deleted: unknown[] = [];
  const prisma = {
    authSession: {
      deleteMany: async (args: unknown) => {
        deleted.push(args);
        return { count: 0 };
      },
    },
  } as unknown as PrismaService;
  const service = new AuthService(
    prisma,
    config,
    new LoginRateLimiter(10, 900_000),
    { hash: async () => '', verify: async () => false },
    'dummy',
  );
  const token = generateSessionToken();
  await service.logout(token);
  assert.deepEqual(deleted, [{ where: { tokenHash: hashSessionToken(token) } }]);
  await service.logout(null);
  assert.equal(deleted.length, 1);
});

test('APP_ORIGIN 配置可用于比较（避免未使用告警）', () => {
  assert.equal(APP_ORIGIN, 'http://localhost:3000');
});
