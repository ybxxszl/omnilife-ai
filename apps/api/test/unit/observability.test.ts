import assert from 'node:assert/strict';
import { test } from 'node:test';

import { HealthController, checkDeepHealth } from '../../src/health.controller';
import { buildLogRecord, logError, logInfo, logWarn } from '../../src/observability/logger';
import { currentRequestId, isValidRequestId, resolveRequestId, runWithRequestId } from '../../src/observability/request-context';
import { PrismaService } from '../../src/prisma.service';

function captureConsole(method: 'error' | 'warn' | 'log', fn: () => void): string[] {
  const logs: string[] = [];
  const original = console[method];
  console[method] = (...args: unknown[]) => {
    logs.push(args.map(String).join(' '));
  };
  try {
    fn();
  } finally {
    console[method] = original;
  }
  return logs;
}

test('请求 ID 解析：合法入站值沿用（含数组取首项与首尾空白），缺失或非法生成 UUID', () => {
  assert.equal(isValidRequestId('req-abc-12345'), true);
  assert.equal(isValidRequestId('short'), false);
  assert.equal(isValidRequestId('has space 12345'), false);
  assert.equal(isValidRequestId('a'.repeat(65)), false);
  assert.equal(resolveRequestId('req-abc-12345'), 'req-abc-12345');
  assert.equal(resolveRequestId('  req-abc-12345  '), 'req-abc-12345');
  assert.equal(resolveRequestId(['req-array-0001', 'req-other-0002']), 'req-array-0001');

  for (const invalid of [undefined, '', 'short', 'bad id!', 'x'.repeat(65)]) {
    const generated = resolveRequestId(invalid);
    assert.match(generated, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  }
  const a = resolveRequestId(undefined);
  const b = resolveRequestId(undefined);
  assert.notEqual(a, b, '缺失入站值时应每次生成新的 UUID');
});

test('请求上下文：runWithRequestId 内可读到 requestId，后台任务等上下文外为 null', async () => {
  assert.equal(currentRequestId(), null);
  const seen = runWithRequestId('req-context-001', () => currentRequestId());
  assert.equal(seen, 'req-context-001');
  assert.equal(currentRequestId(), null);
  // 异步链保持上下文
  const pending = runWithRequestId('req-context-002', async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return currentRequestId();
  });
  assert.equal(await pending, 'req-context-002');
  assert.equal(currentRequestId(), null);
});

test('结构化日志：单行 JSON，含 time/level/event 与标量字段，跳过 undefined，请求上下文内自动带 requestId', () => {
  const outside = buildLogRecord('error', 'jobs.extract_failed', { message: '记忆提炼任务失败 Error', errorName: 'Error' });
  assert.equal(outside.level, 'error');
  assert.equal(outside.event, 'jobs.extract_failed');
  assert.equal(outside.message, '记忆提炼任务失败 Error');
  assert.equal(outside.errorName, 'Error');
  assert.equal('requestId' in outside, false);
  assert.equal(typeof outside.time, 'string');
  assert.equal(Number.isNaN(Date.parse(outside.time)), false);

  const inside = runWithRequestId('req-log-0001', () =>
    buildLogRecord('error', 'http.error', { message: 'x', requestId: undefined, status: 500 }),
  );
  assert.equal(inside.requestId, 'req-log-0001');
  assert.equal(inside.status, 500);
  assert.equal('requestId' in buildLogRecord('info', 'x', { requestId: undefined }), false);

  const errorLogs = captureConsole('error', () => logError('http.error', { message: 'GET /api/x -> 500', status: 500 }));
  assert.equal(errorLogs.length, 1);
  assert.equal(errorLogs[0].includes('\n'), false, '日志应为单行');
  const parsed = JSON.parse(errorLogs[0]) as Record<string, unknown>;
  assert.equal(parsed.level, 'error');
  assert.equal(parsed.event, 'http.error');
  assert.equal(parsed.status, 500);

  const warnLogs = captureConsole('warn', () => logWarn('jobs.slow', { message: 'slow' }));
  assert.equal(JSON.parse(warnLogs[0]).level, 'warn');
  const infoLogs = captureConsole('log', () => logInfo('startup.listening', { message: 'started', port: 3001 }));
  assert.equal(JSON.parse(infoLogs[0]).level, 'info');
  assert.equal(JSON.parse(infoLogs[0]).port, 3001);
});

test('深度健康检查：数据库可用返回 ok 与耗时；查询失败返回 error 且不含错误详情', async () => {
  const okPrisma = { $queryRaw: async () => [{ '?column?': 1 }] } as unknown as PrismaService;
  const ok = await checkDeepHealth(okPrisma);
  assert.equal(ok.status, 'ok');
  assert.equal(ok.checks.database.status, 'ok');
  assert.equal(typeof ok.checks.database.latencyMs, 'number');
  assert.ok(ok.checks.database.latencyMs >= 0);
  assert.equal(Number.isNaN(Date.parse(ok.time)), false);
  assert.deepEqual(Object.keys(ok).sort(), ['checks', 'status', 'time']);

  const failingPrisma = {
    $queryRaw: async () => {
      throw new Error('connection refused: postgresql://user:secret@host/db');
    },
  } as unknown as PrismaService;
  const failed = await checkDeepHealth(failingPrisma);
  assert.equal(failed.status, 'error');
  assert.equal(failed.checks.database.status, 'error');
  assert.equal(JSON.stringify(failed).includes('secret'), false);
  assert.equal(JSON.stringify(failed).includes('connection refused'), false);
});

test('深度健康检查：数据库探测超时按不健康处理，不无限等待', async () => {
  const hangingPrisma = {
    $queryRaw: () => new Promise(() => undefined),
  } as unknown as PrismaService;
  const startedAt = Date.now();
  const result = await checkDeepHealth(hangingPrisma, 30);
  const elapsed = Date.now() - startedAt;
  assert.equal(result.status, 'error');
  assert.equal(result.checks.database.status, 'error');
  assert.ok(elapsed < 1000, `超时后应尽快返回，实际 ${elapsed}ms`);
});

test('健康检查控制器：/health 保持 {status:"ok"}；/health/deep 异常时设置 503 并返回状态与耗时', async () => {
  const okController = new HealthController({ $queryRaw: async () => [{ '?column?': 1 }] } as unknown as PrismaService);
  assert.deepEqual(okController.health(), { status: 'ok' });
  const okStatus: number[] = [];
  const ok = await okController.deepHealth({ status: (code: number) => okStatus.push(code) });
  assert.equal(ok.status, 'ok');
  assert.deepEqual(okStatus, [], '健康时不设置 503');

  const failController = new HealthController({
    $queryRaw: async () => {
      throw new Error('down');
    },
  } as unknown as PrismaService);
  const failStatus: number[] = [];
  const failed = await failController.deepHealth({ status: (code: number) => failStatus.push(code) });
  assert.equal(failed.status, 'error');
  assert.deepEqual(failStatus, [503]);
});
