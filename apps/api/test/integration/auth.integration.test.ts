import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AdminInitError, ensureAdminInitialized } from '../../src/admin-init';
import { createPasswordHasher } from '../../src/auth/password';
import { hashSessionToken } from '../../src/auth/session-token';
import { PrismaService } from '../../src/prisma.service';
import {
  cookiePair,
  loginAsAdmin,
  request,
  resetDatabase,
  runMigrateDeploy,
  sessionCookie,
  setCookies,
  startTestApp,
} from './helpers';

test('场景 12：空库 migrate deploy 建表为空，可重复执行（no-op）', async () => {
  await resetDatabase();
  const ctx = await startTestApp({}, { initializeAdmin: false });
  try {
    assert.equal(await ctx.prisma.workspace.count(), 0);
    assert.equal(await ctx.prisma.user.count(), 0);
    assert.equal(await ctx.prisma.authSession.count(), 0);
    // 第二次执行成功且不改变数据（Prisma 无待执行迁移时明确输出 No pending migrations）
    const output = runMigrateDeploy();
    assert.match(output, /No pending migrations to apply/i);
    assert.equal(await ctx.prisma.user.count(), 0);
  } finally {
    await ctx.close();
  }
});

test('场景 1 + 11：首次初始化创建唯一 workspace/user 并关联，登录进入并校验归属', async () => {
  await resetDatabase();
  const ctx = await startTestApp();
  try {
    const workspaces = await ctx.prisma.workspace.findMany();
    const users = await ctx.prisma.user.findMany();
    assert.equal(workspaces.length, 1);
    assert.equal(users.length, 1);
    assert.equal(workspaces[0].id, 'personal');
    assert.equal(workspaces[0].name, '个人空间');
    assert.equal(users[0].workspaceId, 'personal');
    assert.equal(users[0].username, 'admin');
    assert.match(users[0].passwordHash, /^\$argon2id\$/);
    assert.equal(users[0].passwordHash.includes('init-pass-1234'), false);

    const res = await request(ctx, 'POST', '/auth/login', {
      body: { username: 'admin', password: 'init-pass-1234' },
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      user: { id: string; username: string };
      workspace: { id: string; name: string };
    };
    assert.equal(body.user.username, 'admin');
    assert.equal(body.user.id, users[0].id);
    assert.deepEqual(body.workspace, { id: 'personal', name: '个人空间' });
    const rawText = JSON.stringify(body);
    assert.equal(rawText.includes('passwordHash'), false);
    assert.equal(rawText.includes('$argon2id$'), false);

    const cookieHeader = sessionCookie(res);
    assert.match(cookieHeader, /HttpOnly/);
    assert.match(cookieHeader, /SameSite=Lax/);
    assert.match(cookieHeader, /Path=\//);
    assert.match(cookieHeader, /Max-Age=604800/);
    assert.equal(cookieHeader.includes('Secure'), false);
    assert.equal(cookieHeader.includes('Domain='), false);

    const token = cookieHeader.slice('omnilife_session='.length, cookieHeader.indexOf(';'));
    const sessions = await ctx.prisma.authSession.findMany();
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].tokenHash, hashSessionToken(token));
    assert.notEqual(sessions[0].tokenHash, token);
    assert.equal(sessions[0].tokenHash.length, 64);
    assert.equal(sessions[0].expiresAt.getTime() - sessions[0].createdAt.getTime(), 7 * 24 * 60 * 60 * 1000);

    const me = await request(ctx, 'GET', '/auth/me', { cookie: cookiePair(cookieHeader) });
    assert.equal(me.status, 200);
    assert.deepEqual(await me.json(), body);

    const summary = await request(ctx, 'GET', '/workspace/summary', { cookie: cookiePair(cookieHeader) });
    assert.equal(summary.status, 200);
    assert.deepEqual(await summary.json(), { workspace: body.workspace });
  } finally {
    await ctx.close();
  }
});

test('场景 2：初始化校验、并发仅生效一次、已初始化后环境变量不覆盖密码且已有会话有效', async () => {
  await resetDatabase();
  const prisma = new PrismaService();
  await prisma.$connect();
  const hasher = createPasswordHasher();
  let createdUsername = 'admin';
  let createdPassword = 'init-pass-1234';
  try {
    await assert.rejects(
      ensureAdminInitialized(prisma, { adminPassword: 'init-pass-1234' }, hasher),
      (error: unknown) => {
        assert.ok(error instanceof AdminInitError);
        assert.match(error.message, /ADMIN_USERNAME/);
        assert.equal(error.message.includes('init-pass-1234'), false);
        return true;
      },
    );
    await assert.rejects(
      ensureAdminInitialized(prisma, { adminUsername: 'admin', adminPassword: 'short' }, hasher),
      (error: unknown) => {
        assert.ok(error instanceof AdminInitError);
        assert.match(error.message, /ADMIN_PASSWORD/);
        assert.equal(error.message.includes('short'), false);
        return true;
      },
    );
    assert.equal(await prisma.user.count(), 0);

    // 并发启动：唯一约束保证仅生效一次，另一方按已初始化继续
    const results = await Promise.allSettled([
      ensureAdminInitialized(prisma, { adminUsername: 'admin', adminPassword: 'init-pass-1234' }, hasher),
      ensureAdminInitialized(prisma, { adminUsername: 'other', adminPassword: 'other-pass-1234' }, hasher),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 2);
    const fulfilled = results.map((r) => (r as PromiseFulfilledResult<{ created: boolean }>).value);
    assert.equal(fulfilled.filter((r) => r.created).length, 1);
    assert.equal(await prisma.workspace.count(), 1);
    assert.equal(await prisma.user.count(), 1);

    // 并发胜者不确定：按实际入库账号与对应密码继续后续“已初始化后”断言
    const created = await prisma.user.findFirstOrThrow({ select: { username: true } });
    createdUsername = created.username;
    createdPassword = created.username === 'admin' ? 'init-pass-1234' : 'other-pass-1234';

    // 已初始化后再次调用：不覆盖已存在密码
    const again = await ensureAdminInitialized(
      prisma,
      { adminUsername: 'admin', adminPassword: 'changed-pass-9999' },
      hasher,
    );
    assert.deepEqual(again, { initialized: true, created: false });
  } finally {
    await prisma.$disconnect();
  }

  // 已初始化后启动（环境变量带不同密码）：正常启动、旧密码可登录、新密码无效
  const ctx = await startTestApp({ ADMIN_USERNAME: createdUsername, ADMIN_PASSWORD: 'changed-pass-9999' });
  try {
    const login = await loginAsAdmin(ctx, { username: createdUsername, password: createdPassword });
    assert.equal(login.res.status, 200);

    const wrong = await request(ctx, 'POST', '/auth/login', {
      body: { username: createdUsername, password: 'changed-pass-9999' },
    });
    assert.equal(wrong.status, 401);

    // 重新启动（换掉环境变量）后已有会话仍有效
    await ctx.close();
    const second = await startTestApp({ ADMIN_USERNAME: createdUsername, ADMIN_PASSWORD: 'another-pass-8888' });
    try {
      const me = await request(second, 'GET', '/auth/me', { cookie: cookiePair(login.setCookie) });
      assert.equal(me.status, 200);
    } finally {
      await second.close();
    }
  } finally {
    await ctx.close().catch(() => undefined);
  }
});

test('场景 3 + 4 + 9：登录成功响应、失败统一体防枚举、输入边界校验', async () => {
  await resetDatabase();
  const ctx = await startTestApp();
  try {
    const success = await loginAsAdmin(ctx);
    assert.equal(success.res.status, 200);
    assert.equal(setCookies(success.res).length, 1);

    const wrongPassword = await request(ctx, 'POST', '/auth/login', {
      body: { username: 'admin', password: 'wrong-password' },
    });
    const unknownUser = await request(ctx, 'POST', '/auth/login', {
      body: { username: 'nobody', password: 'wrong-password' },
    });
    assert.equal(wrongPassword.status, 401);
    assert.equal(unknownUser.status, 401);
    const wrongBody = await wrongPassword.json();
    const unknownBody = await unknownUser.json();
    assert.deepEqual(wrongBody, { code: 'INVALID_CREDENTIALS', message: '用户名或密码错误' });
    assert.deepEqual(wrongBody, unknownBody);
    assert.equal(setCookies(wrongPassword).length, 0);
    assert.equal(setCookies(unknownUser).length, 0);
    // 失败不新增会话
    assert.equal(await ctx.prisma.authSession.count(), 1);

    const invalidInputs: unknown[] = [
      {},
      { username: 'admin' },
      { password: 'init-pass-1234' },
      { username: 123, password: 'init-pass-1234' },
      { username: 'admin', password: 123 },
      { username: 'a'.repeat(65), password: 'init-pass-1234' },
      { username: 'admin', password: 'x'.repeat(129) },
      { username: 'ad\u0000min', password: 'init-pass-1234' },
    ];
    for (const body of invalidInputs) {
      const res = await request(ctx, 'POST', '/auth/login', { body });
      assert.equal(res.status, 400, `输入应被拒绝：${JSON.stringify(body)}`);
      assert.deepEqual(await res.json(), { code: 'VALIDATION_ERROR', message: '请求参数不合法' });
    }

    // 用户名去首尾空白后登录
    const trimmed = await request(ctx, 'POST', '/auth/login', {
      body: { username: '  admin  ', password: 'init-pass-1234' },
    });
    assert.equal(trimmed.status, 200);
  } finally {
    await ctx.close();
  }
});

test('场景 3 补充：非法 JSON、超大请求体与未知路径返回统一错误体，不落入 5xx', async () => {
  await resetDatabase();
  const ctx = await startTestApp();
  try {
    const rawPost = (body: string) =>
      fetch(`${ctx.baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ctx.config.appOrigin },
        body,
      });

    const malformed = await rawPost('{"username":');
    assert.equal(malformed.status, 400);
    assert.deepEqual(await malformed.json(), { code: 'VALIDATION_ERROR', message: '请求参数不合法' });

    // express.json 默认上限 100kb：超限由 body-parser 抛出 413，同样归一为 400 VALIDATION_ERROR
    const oversized = await rawPost(
      JSON.stringify({ username: 'admin', password: 'x'.repeat(200 * 1024) }),
    );
    assert.equal(oversized.status, 400);
    assert.deepEqual(await oversized.json(), { code: 'VALIDATION_ERROR', message: '请求参数不合法' });

    const notFound = await request(ctx, 'GET', '/does-not-exist');
    assert.equal(notFound.status, 404);
    assert.deepEqual(await notFound.json(), { code: 'NOT_FOUND', message: '资源不存在' });

    // 错误响应不泄露内部细节
    const wrongMethod = await request(ctx, 'GET', '/auth/logout');
    const text = await wrongMethod.text();
    assert.equal(/at .*\.js|prisma|sql/i.test(text), false, `响应不应包含堆栈或 SQL：${text}`);
  } finally {
    await ctx.close();
  }
});

test('场景 5：鉴权守卫默认拒绝、伪造 Cookie 401 并清 Cookie、公开白名单', async () => {
  await resetDatabase();
  const ctx = await startTestApp();
  try {
    const noCookie = await request(ctx, 'GET', '/auth/me', { cookie: undefined });
    assert.equal(noCookie.status, 401);
    assert.deepEqual(await noCookie.json(), { code: 'UNAUTHENTICATED', message: '未登录或登录已失效' });
    const cleared = setCookies(noCookie);
    assert.equal(cleared.length, 1);
    assert.match(cleared[0], /^omnilife_session=; Path=\/; HttpOnly; SameSite=Lax; Max-Age=0/);

    const forged = await request(ctx, 'GET', '/auth/me', { cookie: 'omnilife_session=forged-token' });
    assert.equal(forged.status, 401);
    assert.equal(setCookies(forged).length, 1);

    const placeholder = await request(ctx, 'GET', '/workspace/summary');
    assert.equal(placeholder.status, 401);

    const health = await request(ctx, 'GET', '/health');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: 'ok' });

    // 公开路由可到达（错误体是 400 而非 401）
    const publicLogin = await request(ctx, 'POST', '/auth/login', { body: {} });
    assert.equal(publicLogin.status, 400);
  } finally {
    await ctx.close();
  }
});

test('场景 6：登出返回 204 且清 Cookie 属性一致，旧 Cookie 失效，重复/未登录登出幂等', async () => {
  await resetDatabase();
  const ctx = await startTestApp();
  try {
    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    assert.equal(await ctx.prisma.authSession.count(), 1);

    const logout = await request(ctx, 'POST', '/auth/logout', { cookie });
    assert.equal(logout.status, 204);
    const clear = setCookies(logout);
    assert.equal(clear.length, 1);
    assert.equal(clear[0], 'omnilife_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
    assert.equal(await ctx.prisma.authSession.count(), 0);

    const after = await request(ctx, 'GET', '/auth/me', { cookie });
    assert.equal(after.status, 401);
    assert.equal(setCookies(after).length, 1);

    const again = await request(ctx, 'POST', '/auth/logout', { cookie });
    assert.equal(again.status, 204);
    const noCookie = await request(ctx, 'POST', '/auth/logout', { cookie: undefined });
    assert.equal(noCookie.status, 204);
  } finally {
    await ctx.close();
  }
});

test('场景 7：会话绝对过期、空闲超时、续期 5 分钟节流与登录时清理过期会话', async () => {
  await resetDatabase();
  const ctx = await startTestApp();
  try {
    // 绝对过期
    const first = await loginAsAdmin(ctx);
    await ctx.prisma.authSession.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    const expired = await request(ctx, 'GET', '/auth/me', { cookie: cookiePair(first.setCookie) });
    assert.equal(expired.status, 401);
    assert.equal(setCookies(expired).length, 1);

    // 空闲超时
    const second = await loginAsAdmin(ctx);
    await ctx.prisma.authSession.updateMany({
      data: { lastActiveAt: new Date(Date.now() - 25 * 60 * 60 * 1000) },
    });
    const idle = await request(ctx, 'GET', '/auth/me', { cookie: cookiePair(second.setCookie) });
    assert.equal(idle.status, 401);

    // 距上次活跃超过 5 分钟：访问后续期写库
    const third = await loginAsAdmin(ctx);
    const sixMinutesAgo = new Date(Date.now() - 6 * 60 * 1000);
    await ctx.prisma.authSession.updateMany({ data: { lastActiveAt: sixMinutesAgo } });
    const active = await request(ctx, 'GET', '/auth/me', { cookie: cookiePair(third.setCookie) });
    assert.equal(active.status, 200);
    const renewed = await ctx.prisma.authSession.findUniqueOrThrow({ where: { tokenHash: hashSessionToken(third.token) } });
    assert.ok(renewed.lastActiveAt.getTime() > Date.now() - 10_000, '应已续期 lastActiveAt');

    // 距上次活跃 1 分钟：不写库
    const before = new Date(Date.now() - 60 * 1000);
    await ctx.prisma.authSession.updateMany({ data: { lastActiveAt: before } });
    const recent = await request(ctx, 'GET', '/auth/me', { cookie: cookiePair(third.setCookie) });
    assert.equal(recent.status, 200);
    const unchanged = await ctx.prisma.authSession.findUniqueOrThrow({ where: { tokenHash: hashSessionToken(third.token) } });
    assert.equal(unchanged.lastActiveAt.getTime(), before.getTime());

    // 登录成功时清理该用户已过期会话，保留未过期会话
    const userId = unchanged.userId;
    const staleHash = hashSessionToken('stale-token');
    await ctx.prisma.authSession.create({
      data: {
        userId,
        tokenHash: staleHash,
        expiresAt: new Date(Date.now() - 60_000),
        lastActiveAt: new Date(Date.now() - 60_000),
      },
    });
    const activeCountBefore = await ctx.prisma.authSession.count({ where: { expiresAt: { gt: new Date() } } });
    await loginAsAdmin(ctx);
    const stale = await ctx.prisma.authSession.findUnique({ where: { tokenHash: staleHash } });
    assert.equal(stale, null);
    const activeCountAfter = await ctx.prisma.authSession.count({ where: { expiresAt: { gt: new Date() } } });
    assert.equal(activeCountAfter, activeCountBefore + 1);
  } finally {
    await ctx.close();
  }
});

test('场景 8：节流按来源计数不区分账号，第 max 次失败仍 401，其后 429 + Retry-After，窗口过期或成功清零', async () => {
  await resetDatabase();
  const ctx = await startTestApp({ LOGIN_RATE_LIMIT_MAX: '3', LOGIN_RATE_LIMIT_WINDOW_SEC: '2' });
  try {
    // 第 1–3 次失败均 401（包含不存在的用户名）
    for (let i = 0; i < 3; i += 1) {
      const res = await request(ctx, 'POST', '/auth/login', {
        body: { username: i === 1 ? 'nobody' : 'admin', password: 'wrong-password' },
      });
      assert.equal(res.status, 401, `第 ${i + 1} 次失败应为 401`);
      assert.deepEqual(await res.json(), { code: 'INVALID_CREDENTIALS', message: '用户名或密码错误' });
    }

    // 第 4 次请求（即使密码正确）直接 429 + Retry-After
    const limited = await request(ctx, 'POST', '/auth/login', {
      body: { username: 'admin', password: 'init-pass-1234' },
    });
    assert.equal(limited.status, 429);
    assert.deepEqual(await limited.json(), {
      code: 'TOO_MANY_ATTEMPTS',
      message: '登录尝试过于频繁，请稍后再试',
    });
    const retryAfter = Number(limited.headers.get('retry-after'));
    assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 2, `Retry-After=${retryAfter}`);

    // 窗口过期后恢复
    await new Promise((resolve) => setTimeout(resolve, 2200));
    const ok = await request(ctx, 'POST', '/auth/login', {
      body: { username: 'admin', password: 'init-pass-1234' },
    });
    assert.equal(ok.status, 200);

    // 成功登录清零计数：再失败 2 次仍 401（未达上限 3）
    for (let i = 0; i < 2; i += 1) {
      const res = await request(ctx, 'POST', '/auth/login', {
        body: { username: 'admin', password: 'wrong-password' },
      });
      assert.equal(res.status, 401);
    }
  } finally {
    await ctx.close();
  }
});

test('场景 8b（跨实例）：两个 API 实例共享数据库时节流计数互通，成功登录清零', async () => {
  await resetDatabase();
  const overrides = { LOGIN_RATE_LIMIT_MAX: '2', LOGIN_RATE_LIMIT_WINDOW_SEC: '60' };
  const ctxA = await startTestApp(overrides);
  const ctxB = await startTestApp(overrides, { initializeAdmin: false });
  try {
    // 实例 A 失败 2 次（达到上限）
    for (let i = 0; i < 2; i += 1) {
      const res = await request(ctxA, 'POST', '/auth/login', {
        body: { username: 'admin', password: 'wrong-password' },
      });
      assert.equal(res.status, 401);
    }
    // 实例 B 收到同一来源的请求：即使密码正确也 429（计数来自数据库，不是进程内存）
    const limited = await request(ctxB, 'POST', '/auth/login', {
      body: { username: 'admin', password: 'init-pass-1234' },
    });
    assert.equal(limited.status, 429);
    assert.equal(((await limited.json()) as { code: string }).code, 'TOO_MANY_ATTEMPTS');
    assert.ok(Number(limited.headers.get('retry-after')) >= 1);

    // 数据库中保留节流行
    const rows = await ctxA.prisma.loginThrottle.findMany();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.failures, 2);

    // 实例 A 成功登录（窗口未过期前会被拒，清库模拟窗口过期后成功）→ 计数清零
    await ctxA.prisma.loginThrottle.deleteMany();
    const ok = await request(ctxB, 'POST', '/auth/login', {
      body: { username: 'admin', password: 'init-pass-1234' },
    });
    assert.equal(ok.status, 200);
    assert.equal(await ctxA.prisma.loginThrottle.count(), 0);
  } finally {
    await ctxB.close();
    await ctxA.close();
  }
});

test('场景 8c（并发预占）：同一来源并发请求在数据库行锁下按上限放行，超出部分直接 429', async () => {
  await resetDatabase();
  const ctx = await startTestApp({ LOGIN_RATE_LIMIT_MAX: '3', LOGIN_RATE_LIMIT_WINDOW_SEC: '60' });
  try {
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(ctx, 'POST', '/auth/login', { body: { username: 'admin', password: 'wrong-password' } }),
      ),
    );
    const statuses = responses.map((res) => res.status).sort((a, b) => a - b);
    assert.deepEqual(statuses, [401, 401, 401, 429, 429]);
    const rows = await ctx.prisma.loginThrottle.findMany();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.failures, 3);
    assert.equal(rows[0]?.inFlight, 0);
  } finally {
    await ctx.close();
  }
});

test('场景 10：Origin/CSRF 校验（不同源 403、同源/缺失放行、登出仅 POST）', async () => {
  await resetDatabase();
  const ctx = await startTestApp();
  try {
    const evil = await request(ctx, 'POST', '/auth/login', {
      body: { username: 'admin', password: 'init-pass-1234' },
      origin: 'http://evil.example',
    });
    assert.equal(evil.status, 403);
    assert.deepEqual(await evil.json(), { code: 'FORBIDDEN_ORIGIN', message: '请求来源不被允许' });
    assert.equal(setCookies(evil).length, 0);

    const nullOrigin = await request(ctx, 'POST', '/auth/login', {
      body: { username: 'admin', password: 'init-pass-1234' },
      origin: 'null',
    });
    assert.equal(nullOrigin.status, 403);

    // 同源：请求 Host（127.0.0.1:port）与 APP_ORIGIN（localhost:3000）不同，仍按 APP_ORIGIN 放行
    const sameOrigin = await loginAsAdmin(ctx);
    assert.equal(sameOrigin.res.status, 200);

    // 非浏览器请求（无 Origin）放行
    const noOrigin = await request(ctx, 'POST', '/auth/login', {
      body: { username: 'admin', password: 'init-pass-1234' },
      origin: null,
    });
    assert.equal(noOrigin.status, 200);

    // 携带错误 Origin 的登出被拒且会话保留
    const cookie = cookiePair(sameOrigin.setCookie);
    const badLogout = await request(ctx, 'POST', '/auth/logout', {
      cookie,
      origin: 'http://evil.example',
    });
    assert.equal(badLogout.status, 403);
    const still = await request(ctx, 'GET', '/auth/me', { cookie });
    assert.equal(still.status, 200);

    // 登出仅接受 POST：GET 不生效
    const getLogout = await request(ctx, 'GET', '/auth/logout', { cookie });
    assert.ok(getLogout.status === 404 || getLogout.status === 405, `GET 登出应 404/405，实际 ${getLogout.status}`);
    const stillAfterGet = await request(ctx, 'GET', '/auth/me', { cookie });
    assert.equal(stillAfterGet.status, 200);
  } finally {
    await ctx.close();
  }
});
