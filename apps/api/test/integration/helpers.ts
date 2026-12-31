import { execFileSync } from 'node:child_process';
import path from 'node:path';

import { INestApplication } from '@nestjs/common';

import { createApp, createDummyHash } from '../../src/bootstrap';
import { ensureAgentsInitialized } from '../../src/agents/agent-init';
import { AppConfig, loadConfig } from '../../src/config';
import { PasswordHasher, createPasswordHasher } from '../../src/auth/password';
import { ensureJobsInitialized } from '../../src/jobs/job-init';
import { PrismaService } from '../../src/prisma.service';

export const API_ROOT = path.resolve(__dirname, '../../..');
// 只使用独立测试库：不回落 DATABASE_URL，避免误清开发库
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test';

process.env.DATABASE_URL = TEST_DATABASE_URL;

const PRISMA_BIN = path.join(API_ROOT, 'node_modules', '.bin', 'prisma');

export function runMigrateDeploy(): string {
  return execFileSync(PRISMA_BIN, ['migrate', 'deploy'], {
    cwd: API_ROOT,
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export async function resetDatabase(): Promise<void> {
  const prisma = new PrismaService();
  try {
    await prisma.$executeRawUnsafe('DROP SCHEMA IF EXISTS public CASCADE');
    await prisma.$executeRawUnsafe('CREATE SCHEMA public');
  } finally {
    await prisma.$disconnect();
  }
  runMigrateDeploy();
}

export interface TestContext {
  app: INestApplication;
  baseUrl: string;
  prisma: PrismaService;
  config: AppConfig;
  hasher: PasswordHasher;
  close(): Promise<void>;
}

const DEFAULT_ENV: Record<string, string> = {
  APP_ORIGIN: 'http://localhost:3000',
  ADMIN_USERNAME: 'admin',
  ADMIN_PASSWORD: 'init-pass-1234',
  COOKIE_SECURE: 'false',
  TRUST_PROXY: 'false',
  LOGIN_RATE_LIMIT_MAX: '10',
  LOGIN_RATE_LIMIT_WINDOW_SEC: '900',
  // 后台任务默认关闭，避免既有用例受本机 .env 与额外模型调用干扰（D-054）；需要时由用例显式覆盖
  MEMORY_AUTO_EXTRACT_ENABLED: 'false',
  MEMORY_AUTOFILL_ENABLED: 'false',
  MEMORY_AUTOFILL_HOUR: '1',
  // 工具调用默认关闭，避免既有用例受本机 .env 干扰（D-058）；需要时由用例显式覆盖
  TOOLS_ENABLED: 'false',
  // MCP 外部工具默认关闭，避免既有用例受本机 .env 干扰（D-060）；需要时由用例显式覆盖
  MCP_ENABLED: 'false',
};

export async function startTestApp(
  overrides: Record<string, string | undefined> = {},
  options: { initializeAdmin?: boolean } = {},
): Promise<TestContext> {
  const env: NodeJS.ProcessEnv = { ...process.env, ...DEFAULT_ENV };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  env.DATABASE_URL = TEST_DATABASE_URL;

  const config = loadConfig(env);
  const prisma = new PrismaService();
  await prisma.$connect();
  const hasher = createPasswordHasher();

  if (options.initializeAdmin !== false) {
    const { ensureAdminInitialized } = await import('../../src/admin-init');
    await ensureAdminInitialized(prisma, config, hasher);
  }
  await ensureAgentsInitialized(prisma);
  await ensureJobsInitialized(prisma, config.memoryAutofillHour);

  const dummyHash = await createDummyHash(hasher);
  const app = await createApp({ config, prisma, hasher, dummyHash });
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}/api`;

  return {
    app,
    baseUrl,
    prisma,
    config,
    hasher,
    async close() {
      await app.close();
      await prisma.$disconnect().catch(() => undefined);
    },
  };
}

export interface RequestOptions {
  body?: unknown;
  cookie?: string;
  /** undefined：状态变更请求默认带 APP_ORIGIN；null：不带 Origin；string：自定义 Origin */
  origin?: string | null;
  headers?: Record<string, string>;
}

export async function request(
  ctx: TestContext,
  method: string,
  endpoint: string,
  options: RequestOptions = {},
): Promise<Response> {
  const headers: Record<string, string> = { ...options.headers };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.cookie) headers.cookie = options.cookie;
  if (method !== 'GET' && method !== 'HEAD') {
    if (options.origin === undefined) headers.origin = ctx.config.appOrigin;
    else if (options.origin !== null) headers.origin = options.origin;
  }
  return fetch(`${ctx.baseUrl}${endpoint}`, {
    method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    redirect: 'manual',
  });
}

export function setCookies(res: Response): string[] {
  const headers = res.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie();
  const raw = res.headers.get('set-cookie');
  return raw ? [raw] : [];
}

export function sessionCookie(res: Response): string {
  const cookie = setCookies(res).find((value) => value.startsWith('omnilife_session='));
  if (!cookie) throw new Error('响应未包含 omnilife_session Cookie');
  return cookie;
}

export function cookiePair(setCookieHeader: string): string {
  return setCookieHeader.split(';')[0];
}

export async function loginAsAdmin(
  ctx: TestContext,
  options: { username?: string; password?: string; origin?: string | null } = {},
): Promise<{ res: Response; token: string; setCookie: string }> {
  const res = await request(ctx, 'POST', '/auth/login', {
    body: { username: options.username ?? 'admin', password: options.password ?? 'init-pass-1234' },
    origin: options.origin,
  });
  const setCookie = sessionCookie(res);
  const token = setCookie.slice('omnilife_session='.length, setCookie.indexOf(';'));
  return { res, token, setCookie };
}
