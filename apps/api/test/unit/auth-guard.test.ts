import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ExecutionContext, HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { AuthGuard } from '../../src/auth/auth.guard';
import { Public } from '../../src/auth/public.decorator';
import { loadConfig } from '../../src/config';
import { PrismaService } from '../../src/prisma.service';
import { AppRequest } from '../../src/types';

const config = loadConfig({
  DATABASE_URL: 'postgresql://x:x@localhost:5432/x',
  APP_ORIGIN: 'http://localhost:3000',
  COOKIE_SECURE: 'false',
  MODEL_KEY_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
});

const workspace = { id: 'personal', name: '个人空间', createdAt: new Date() };
const now = Date.now();

function session(overrides: { expiresAt?: Date; lastActiveAt?: Date } = {}) {
  return {
    id: 's1',
    userId: 'u1',
    tokenHash: 'hash',
    createdAt: new Date(now - 60_000),
    lastActiveAt: new Date(now - 60_000),
    expiresAt: new Date(now + 7 * 24 * 60 * 60 * 1000),
    user: {
      id: 'u1',
      workspaceId: 'personal',
      username: 'admin',
      passwordHash: 'stored-hash',
      createdAt: new Date(),
      updatedAt: new Date(),
      workspace,
    },
    ...overrides,
  };
}

function createGuard(options: {
  isPublic?: boolean;
  cookie?: string;
  foundSession?: ReturnType<typeof session> | null;
  updateCount?: number;
}) {
  const calls = { findUnique: 0, updateMany: 0 };
  const setHeaders: Array<[string, string]> = [];
  const reflector = {
    getAllAndOverride: (_key: string, _targets: unknown[]) => options.isPublic === true,
  } as unknown as Reflector;
  const prisma = {
    authSession: {
      findUnique: async () => {
        calls.findUnique += 1;
        return options.foundSession ?? null;
      },
      updateMany: async () => {
        calls.updateMany += 1;
        return { count: options.updateCount ?? 1 };
      },
    },
  } as unknown as PrismaService;
  const guard = new AuthGuard(reflector, prisma, config);

  const req: AppRequest = {
    method: 'GET',
    headers: options.cookie ? { cookie: options.cookie } : {},
  };
  const res = {
    setHeader: (name: string, value: string) => {
      setHeaders.push([name, value]);
    },
  };
  const context = {
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => res,
    }),
    getHandler: () => undefined,
    getClass: () => undefined,
  } as unknown as ExecutionContext;

  return { guard, context, req, calls, setHeaders };
}

async function expectUnauthenticated(promise: Promise<boolean>): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof HttpException);
    assert.equal(error.getStatus(), 401);
    assert.equal((error.getResponse() as { code: string }).code, 'UNAUTHENTICATED');
    return true;
  });
}

test('@Public 路由直接放行，不查库', async () => {
  const deps = createGuard({ isPublic: true });
  assert.equal(await deps.guard.canActivate(deps.context), true);
  assert.equal(deps.calls.findUnique, 0);
});

test('未携带 Cookie：401 并清 Cookie', async () => {
  const deps = createGuard({});
  await expectUnauthenticated(deps.guard.canActivate(deps.context));
  assert.equal(deps.setHeaders.length, 1);
  assert.match(deps.setHeaders[0][1], /Max-Age=0/);
});

test('伪造 Cookie（查不到会话）：401 并清 Cookie', async () => {
  const deps = createGuard({ cookie: 'omnilife_session=forged' });
  await expectUnauthenticated(deps.guard.canActivate(deps.context));
  assert.equal(deps.setHeaders.length, 1);
});

test('会话绝对过期或空闲超时：401 并清 Cookie', async () => {
  const expired = createGuard({
    cookie: 'omnilife_session=tok',
    foundSession: session({ expiresAt: new Date(Date.now() - 1000) }),
  });
  await expectUnauthenticated(expired.guard.canActivate(expired.context));
  assert.equal(expired.setHeaders.length, 1);

  const idle = createGuard({
    cookie: 'omnilife_session=tok',
    foundSession: session({ lastActiveAt: new Date(Date.now() - 25 * 60 * 60 * 1000) }),
  });
  await expectUnauthenticated(idle.guard.canActivate(idle.context));
  assert.equal(idle.setHeaders.length, 1);
});

test('活跃会话通过：挂载 user/workspace；距上次活跃不足 5 分钟不写库', async () => {
  const deps = createGuard({
    cookie: 'omnilife_session=tok',
    foundSession: session({ lastActiveAt: new Date(Date.now() - 60_000) }),
  });
  assert.equal(await deps.guard.canActivate(deps.context), true);
  assert.deepEqual(deps.req.user, { id: 'u1', username: 'admin' });
  assert.deepEqual(deps.req.workspace, { id: 'personal', name: '个人空间' });
  assert.equal(deps.calls.updateMany, 0);
});

test('距上次活跃超过 5 分钟：续期写库一次', async () => {
  const deps = createGuard({
    cookie: 'omnilife_session=tok',
    foundSession: session({ lastActiveAt: new Date(Date.now() - 6 * 60 * 1000) }),
  });
  assert.equal(await deps.guard.canActivate(deps.context), true);
  assert.equal(deps.calls.updateMany, 1);
});

test('续期时会话已被并发登出删除（更新 0 行）：401 并清 Cookie', async () => {
  const deps = createGuard({
    cookie: 'omnilife_session=tok',
    foundSession: session({ lastActiveAt: new Date(Date.now() - 6 * 60 * 1000) }),
    updateCount: 0,
  });
  await expectUnauthenticated(deps.guard.canActivate(deps.context));
  assert.equal(deps.setHeaders.length, 1);
  assert.deepEqual(deps.req.user, undefined);
});

test('@Public() 真实装饰器：带标记的方法放行且不查库，未标记方法仍被默认拒绝', async () => {
  class DemoController {
    @Public()
    open(): string {
      return 'open';
    }

    closed(): string {
      return 'closed';
    }
  }

  let findUniqueCalls = 0;
  const prisma = {
    authSession: {
      findUnique: async () => {
        findUniqueCalls += 1;
        return null;
      },
    },
  } as unknown as PrismaService;
  const guard = new AuthGuard(new Reflector(), prisma, config);
  const contextFor = (handler: unknown): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ method: 'GET', headers: { cookie: 'omnilife_session=forged' } }),
        getResponse: () => ({ setHeader: () => undefined }),
      }),
      getHandler: () => handler,
      getClass: () => DemoController,
    }) as unknown as ExecutionContext;

  assert.equal(await guard.canActivate(contextFor(DemoController.prototype.open)), true);
  assert.equal(findUniqueCalls, 0, '公开路由不应查库');

  await expectUnauthenticated(
    guard.canActivate(contextFor(DemoController.prototype.closed)),
  );
  assert.equal(findUniqueCalls, 1, '未标记路由应进入鉴权');
});
