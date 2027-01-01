import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { API_ROOT, TEST_DATABASE_URL, resetDatabase } from './helpers';
import { PrismaService } from '../../src/prisma.service';

const MAIN_JS = path.join(API_ROOT, 'dist-test', 'src', 'main.js');

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitHealth(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return true;
    } catch {
      /* 尚未就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

/** 启动日志为单行 JSON（含 time 时间戳）；断言不回显取值时先去掉 time 字段，避免时间戳数字造成误判。 */
function outputWithoutTime(output: string): string {
  return output
    .split('\n')
    .map((line) => {
      try {
        const record = JSON.parse(line) as Record<string, unknown>;
        delete record.time;
        return JSON.stringify(record);
      } catch {
        return line;
      }
    })
    .join('\n');
}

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
    // 空串阻止 Prisma 导入时自动注入 apps/api/.env 的 MODEL_*（踩坑台账 #7），保证「未配置模型」分支确定
    MODEL_BASE_URL: '',
    MODEL_API_KEY: '',
    MODEL_NAME: '',
    MODEL_FALLBACK_BASE_URL: '',
    MODEL_FALLBACK_API_KEY: '',
    MODEL_FALLBACK_NAME: '',
    MEMORY_AUTO_EXTRACT_ENABLED: 'false',
    MEMORY_AUTOFILL_ENABLED: 'false',
    MEMORY_AUTOFILL_HOUR: '1',
    TOOLS_ENABLED: 'false',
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

test('进程级启动：MODEL_* 全空可正常启动并等待 /api/health 通过；非法 MODEL_KEY_ENCRYPTION_KEY 残留不影响启动', async () => {
  await resetDatabase();
  const port = await freePort();
  const child = spawn(process.execPath, [MAIN_JS], {
    cwd: API_ROOT,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      DATABASE_URL: TEST_DATABASE_URL,
      APP_ORIGIN: 'http://localhost:3000',
      COOKIE_SECURE: 'false',
      API_PORT: String(port),
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: 'init-pass-1234',
      MODEL_BASE_URL: '',
      MODEL_API_KEY: '',
      MODEL_NAME: '',
      MODEL_FALLBACK_BASE_URL: '',
      MODEL_FALLBACK_API_KEY: '',
      MODEL_FALLBACK_NAME: '',
      MEMORY_AUTO_EXTRACT_ENABLED: 'false',
      MEMORY_AUTOFILL_ENABLED: 'false',
      MEMORY_AUTOFILL_HOUR: '1',
      TOOLS_ENABLED: 'false',
      // 旧主密钥键不再读取：非法残留不应阻止启动
      MODEL_KEY_ENCRYPTION_KEY: 'not-base64-key-@@@-legacy',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => (output += chunk));
  child.stderr?.on('data', (chunk: string) => (output += chunk));
  try {
    const healthy = await waitHealth(port, 15_000);
    assert.equal(healthy, true, `API 未在超时内就绪：${output}`);
    assert.match(output, /管理员初始化完成/);
    assert.equal(output.includes('MODEL_NOT_CONFIGURED'), false);
  } finally {
    child.kill('SIGTERM');
    await new Promise<void>((resolve) => child.once('exit', () => resolve()));
  }
});

test('进程级启动失败：MODEL_* 部分缺失或格式非法时非零退出并指明变量，不回显取值', () => {
  const partialValue = 'sk-startup-partial-secret-1';
  const partial = runMain({ MODEL_BASE_URL: 'https://api.example.com/v1', MODEL_API_KEY: partialValue });
  assert.equal(partial.status, 1);
  assert.match(partial.output, /MODEL_NAME 缺失/);
  assert.equal(partial.output.includes(partialValue), false, '启动输出不得回显 MODEL_API_KEY 取值');

  const badValue = 'sk-bad key startup-secret-2';
  const invalid = runMain({
    MODEL_BASE_URL: 'https://api.example.com/v1',
    MODEL_API_KEY: badValue,
    MODEL_NAME: 'fake-model',
  });
  assert.equal(invalid.status, 1);
  assert.match(invalid.output, /MODEL_API_KEY 格式非法/);
  assert.equal(invalid.output.includes(badValue), false, '启动输出不得回显 MODEL_API_KEY 取值');

  const badBase = 'https://user:pass-startup@api.example.com/v1?secret=3';
  const invalidBase = runMain({
    MODEL_BASE_URL: badBase,
    MODEL_API_KEY: 'sk-x',
    MODEL_NAME: 'fake-model',
  });
  assert.equal(invalidBase.status, 1);
  assert.match(invalidBase.output, /MODEL_BASE_URL 格式非法/);
  assert.equal(invalidBase.output.includes('pass-startup'), false, '启动输出不得回显 MODEL_BASE_URL 取值');
});

test('进程级启动失败：备用模型单独配置、部分缺失或格式非法时非零退出且不回显取值', () => {
  const fallbackOnlyValue = 'sk-fallback-startup-secret-1';
  const fallbackOnly = runMain({
    MODEL_FALLBACK_BASE_URL: 'https://api.example.com/v1',
    MODEL_FALLBACK_API_KEY: fallbackOnlyValue,
    MODEL_FALLBACK_NAME: 'fallback-model',
  });
  assert.equal(fallbackOnly.status, 1);
  assert.match(fallbackOnly.output, /MODEL_FALLBACK_\* 不能单独配置/);
  assert.equal(fallbackOnly.output.includes(fallbackOnlyValue), false, '启动输出不得回显备用模型 Key');

  const partialFallback = runMain({
    MODEL_BASE_URL: 'https://api.example.com/v1',
    MODEL_API_KEY: 'sk-primary-startup',
    MODEL_NAME: 'primary-model',
    MODEL_FALLBACK_BASE_URL: 'https://fallback.example.com/v1',
    MODEL_FALLBACK_NAME: 'fallback-model',
  });
  assert.equal(partialFallback.status, 1);
  assert.match(partialFallback.output, /MODEL_FALLBACK_API_KEY 缺失/);

  const badFallback = runMain({
    MODEL_BASE_URL: 'https://api.example.com/v1',
    MODEL_API_KEY: 'sk-primary-startup',
    MODEL_NAME: 'primary-model',
    MODEL_FALLBACK_BASE_URL: 'ftp://bad',
    MODEL_FALLBACK_API_KEY: 'sk-fb',
    MODEL_FALLBACK_NAME: 'fallback-model',
  });
  assert.equal(badFallback.status, 1);
  assert.match(badFallback.output, /MODEL_FALLBACK_BASE_URL 格式非法/);
});

test('进程级启动失败：MEMORY_* 非法时非零退出且只报变量名', () => {
  const badExtract = runMain({ MEMORY_AUTO_EXTRACT_ENABLED: 'yes' });
  assert.equal(badExtract.status, 1);
  assert.match(badExtract.output, /MEMORY_AUTO_EXTRACT_ENABLED/);
  assert.equal(outputWithoutTime(badExtract.output).includes('yes'), false);

  const badAutofill = runMain({ MEMORY_AUTOFILL_ENABLED: '1' });
  assert.equal(badAutofill.status, 1);
  assert.match(badAutofill.output, /MEMORY_AUTOFILL_ENABLED/);

  for (const raw of ['24', '-1', '1.5', 'abc']) {
    const badHour = runMain({ MEMORY_AUTOFILL_HOUR: raw });
    assert.equal(badHour.status, 1, raw);
    assert.match(badHour.output, /MEMORY_AUTOFILL_HOUR/, raw);
    assert.equal(outputWithoutTime(badHour.output).includes(raw), false, `启动输出不得回显取值：${raw}`);
  }
});

test('进程级启动失败：CONTEXT_SKILLS_BUDGET_CHARS 非法时非零退出且只报变量名', () => {
  for (const raw of ['-1', '1.5', 'abc', '500001']) {
    const bad = runMain({ CONTEXT_SKILLS_BUDGET_CHARS: raw });
    assert.equal(bad.status, 1, raw);
    assert.match(bad.output, /CONTEXT_SKILLS_BUDGET_CHARS/, raw);
    assert.equal(outputWithoutTime(bad.output).includes(raw), false, `启动输出不得回显取值：${raw}`);
  }
});

test('进程级启动失败：CONTEXT_SUMMARY_* 非法时非零退出且只报变量名', () => {
  for (const raw of ['-1', '1.5', 'abc', '500001']) {
    const bad = runMain({ CONTEXT_SUMMARY_THRESHOLD_CHARS: raw });
    assert.equal(bad.status, 1, `CONTEXT_SUMMARY_THRESHOLD_CHARS=${raw}`);
    assert.match(bad.output, /CONTEXT_SUMMARY_THRESHOLD_CHARS/, raw);
    assert.equal(outputWithoutTime(bad.output).includes(raw), false, `启动输出不得回显取值：${raw}`);
  }
  for (const raw of ['20001', '-1', '1.5', 'abc']) {
    const bad = runMain({ CONTEXT_SUMMARY_MAX_CHARS: raw });
    assert.equal(bad.status, 1, `CONTEXT_SUMMARY_MAX_CHARS=${raw}`);
    assert.match(bad.output, /CONTEXT_SUMMARY_MAX_CHARS/, raw);
    assert.equal(outputWithoutTime(bad.output).includes(raw), false, `启动输出不得回显取值：${raw}`);
  }
  // 取值 0 为单字符，错误文案的取值范围本身含 "0"，只断言失败与变量名
  const zeroMax = runMain({ CONTEXT_SUMMARY_MAX_CHARS: '0' });
  assert.equal(zeroMax.status, 1);
  assert.match(zeroMax.output, /CONTEXT_SUMMARY_MAX_CHARS/);
  for (const raw of ['500001', '-1', '1.5', 'abc']) {
    const bad = runMain({ CONTEXT_SUMMARY_MAX_INPUT_CHARS: raw });
    assert.equal(bad.status, 1, `CONTEXT_SUMMARY_MAX_INPUT_CHARS=${raw}`);
    assert.match(bad.output, /CONTEXT_SUMMARY_MAX_INPUT_CHARS/, raw);
    assert.equal(outputWithoutTime(bad.output).includes(raw), false, `启动输出不得回显取值：${raw}`);
  }
  const zeroInput = runMain({ CONTEXT_SUMMARY_MAX_INPUT_CHARS: '0' });
  assert.equal(zeroInput.status, 1);
  assert.match(zeroInput.output, /CONTEXT_SUMMARY_MAX_INPUT_CHARS/);
});

test('进程级启动失败：TOOLS_ENABLED 非法时非零退出且只报变量名', () => {
  for (const raw of ['1', 'yes', 'TRUE', '']) {
    const bad = runMain({ TOOLS_ENABLED: raw });
    assert.equal(bad.status, 1, raw);
    assert.match(bad.output, /TOOLS_ENABLED/, raw);
    if (raw) assert.equal(outputWithoutTime(bad.output).includes(raw), false, `启动输出不得回显取值：${raw}`);
  }
});

test('进程级启动失败：TOOL_CONFIRMATION_TTL_SEC 非法时非零退出且只报变量名', () => {
  for (const raw of ['601', '1.5', 'abc', '-1']) {
    const bad = runMain({ TOOL_CONFIRMATION_TTL_SEC: raw });
    assert.equal(bad.status, 1, raw);
    assert.match(bad.output, /TOOL_CONFIRMATION_TTL_SEC/, raw);
    assert.equal(outputWithoutTime(bad.output).includes(raw), false, `启动输出不得回显取值：${raw}`);
  }
  const zero = runMain({ TOOL_CONFIRMATION_TTL_SEC: '0' });
  assert.equal(zero.status, 1);
  assert.match(zero.output, /TOOL_CONFIRMATION_TTL_SEC/);
});

test('进程级启动失败：MCP_ENABLED/MCP_TIMEOUT_MS 非法时非零退出且只报变量名', () => {
  for (const raw of ['1', 'yes', '']) {
    const bad = runMain({ MCP_ENABLED: raw });
    assert.equal(bad.status, 1, `MCP_ENABLED=${raw}`);
    assert.match(bad.output, /MCP_ENABLED/, raw);
  }
  for (const raw of ['999', '60001', '1.5', 'abc']) {
    const bad = runMain({ MCP_TIMEOUT_MS: raw });
    assert.equal(bad.status, 1, raw);
    assert.match(bad.output, /MCP_TIMEOUT_MS/, raw);
    assert.equal(outputWithoutTime(bad.output).includes(raw), false, `启动输出不得回显取值：${raw}`);
  }
  const zero = runMain({ MCP_TIMEOUT_MS: '0' });
  assert.equal(zero.status, 1);
  assert.match(zero.output, /MCP_TIMEOUT_MS/);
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
