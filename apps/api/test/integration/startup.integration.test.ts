import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { API_ROOT, TEST_DATABASE_URL, TEST_MODEL_KEY, resetDatabase } from './helpers';
import { PrismaService } from '../../src/prisma.service';

const MAIN_JS = path.join(API_ROOT, 'dist-test', 'src', 'main.js');

function runMain(overrides: Record<string, string | undefined> = {}): {
  status: number | null;
  signal: NodeJS.Signals | null;
  output: string;
} {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    DATABASE_URL: TEST_DATABASE_URL,
    APP_ORIGIN: 'http://localhost:3000',
    COOKIE_SECURE: 'false',
    MODEL_KEY_ENCRYPTION_KEY: TEST_MODEL_KEY,
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  const result = spawnSync(process.execPath, [MAIN_JS], {
    cwd: API_ROOT,
    env,
    encoding: 'utf8',
    timeout: 30_000,
  });
  return {
    status: result.status,
    signal: result.signal,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
  };
}

test('进程级启动失败：缺少 DATABASE_URL 或 APP_ORIGIN 时非零退出并指明变量', () => {
  // 传空串而非删除变量：@prisma/client 导入时会自动把 apps/api/.env 注入缺失键，空串可阻止注入并触发“缺失”分支
  const noDatabase = runMain({ DATABASE_URL: '' });
  assert.equal(noDatabase.status, 1);
  assert.match(noDatabase.output, /DATABASE_URL/);

  const noOrigin = runMain({ APP_ORIGIN: '' });
  assert.equal(noOrigin.status, 1);
  assert.match(noOrigin.output, /APP_ORIGIN/);
});

test('进程级启动失败：缺少或非法 MODEL_KEY_ENCRYPTION_KEY 时非零退出并指明变量，不回显取值', () => {
  // 同上：空串阻止 Prisma 自动加载 apps/api/.env 中的 MODEL_KEY_ENCRYPTION_KEY
  const missing = runMain({ MODEL_KEY_ENCRYPTION_KEY: '' });
  assert.equal(missing.status, 1);
  assert.match(missing.output, /MODEL_KEY_ENCRYPTION_KEY/);

  const invalidValue = Buffer.alloc(16, 9).toString('base64');
  const invalid = runMain({ MODEL_KEY_ENCRYPTION_KEY: invalidValue });
  assert.equal(invalid.status, 1);
  assert.match(invalid.output, /MODEL_KEY_ENCRYPTION_KEY/);
  assert.equal(invalid.output.includes(invalidValue), false, '启动输出不得回显 MODEL_KEY_ENCRYPTION_KEY 取值');
});

test('进程级启动失败：空库未配置/不合法 ADMIN_* 时非零退出，且不回显密码', async () => {
  await resetDatabase();

  const secret = `startup-secret-${Date.now()}`;
  // 同上：空串阻止 Prisma 自动加载 apps/api/.env 中的 ADMIN_USERNAME
  const noUsername = runMain({ ADMIN_USERNAME: '', ADMIN_PASSWORD: secret });
  assert.equal(noUsername.status, 1);
  assert.match(noUsername.output, /ADMIN_USERNAME/);
  assert.equal(noUsername.output.includes(secret), false, '启动输出不得回显 ADMIN_PASSWORD');

  const tooLong = 'p'.repeat(129);
  const badPassword = runMain({ ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: tooLong });
  assert.equal(badPassword.status, 1);
  assert.match(badPassword.output, /ADMIN_PASSWORD/);
  assert.equal(badPassword.output.includes(tooLong), false, '启动输出不得回显 ADMIN_PASSWORD');

  // 失败后未创建任何数据（修正配置后由 auth 集成用例覆盖成功初始化）
  const prisma = new PrismaService();
  try {
    assert.equal(await prisma.user.count(), 0);
    assert.equal(await prisma.workspace.count(), 0);
  } finally {
    await prisma.$disconnect();
  }
});

test('进程级启动失败：数据库不可达时非零退出且不泄露连接串', () => {
  const result = runMain({
    DATABASE_URL: 'postgresql://user:super-db-password@127.0.0.1:1/omnilife_test',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'startup-ok-1234',
  });
  assert.equal(result.status, 1);
  assert.match(result.output, /数据库连接失败/);
  assert.equal(result.output.includes('super-db-password'), false, '启动输出不得泄露数据库密码');
});

test('start 脚本约定读取包内 .env，且 --env-file-if-exists 机制可用', () => {
  const pkg = JSON.parse(readFileSync(path.join(API_ROOT, 'package.json'), 'utf8')) as {
    scripts?: Record<string, string>;
  };
  const startScript = pkg.scripts?.start ?? '';
  assert.match(startScript, /(^|\s)--env-file-if-exists=\.env(\s|$)/, 'start 脚本应读取包内 .env');
  assert.match(startScript, /dist\/main\.js\s*$/, 'start 脚本应启动 dist/main.js');

  // 机制验证：临时 env 文件里的 DATABASE_URL 生效并进入数据库连接失败分支（不依赖本机 apps/api/.env）
  const dir = mkdtempSync(path.join(tmpdir(), 'omnilife-startup-'));
  const envFile = path.join(dir, '.env');
  writeFileSync(
    envFile,
    [
      'DATABASE_URL=postgresql://user:super-db-password@127.0.0.1:1/omnilife_test',
      'APP_ORIGIN=http://localhost:3000',
      'COOKIE_SECURE=false',
      `MODEL_KEY_ENCRYPTION_KEY=${TEST_MODEL_KEY}`,
      'ADMIN_USERNAME=admin',
      'ADMIN_PASSWORD=startup-mech-1234',
      '',
    ].join('\n'),
  );
  try {
    const result = spawnSync(process.execPath, [`--env-file-if-exists=${envFile}`, MAIN_JS], {
      cwd: API_ROOT,
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.equal(result.status, 1);
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    assert.match(output, /数据库连接失败/);
    assert.equal(output.includes('super-db-password'), false, '启动输出不得泄露数据库密码');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
