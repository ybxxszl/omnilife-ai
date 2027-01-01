import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ArgumentsHost,
  BadRequestException,
  HttpException,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';

import { RetryAfterHttpException, upstreamError, validationError } from '../../src/errors';
import { AllExceptionsFilter } from '../../src/http-exception.filter';

interface Captured {
  status: number;
  body: unknown;
  headers: Record<string, string>;
}

function createHost(options: { method?: string; url?: string; requestId?: string } = {}): {
  host: ArgumentsHost;
  captured: Captured;
} {
  const captured: Captured = { status: 0, body: undefined, headers: {} };
  const res = {
    status(code: number) {
      captured.status = code;
      return this;
    },
    json(body: unknown) {
      captured.body = body;
    },
    setHeader(name: string, value: string) {
      captured.headers[name] = value;
    },
  };
  const req = {
    method: options.method ?? 'POST',
    url: options.url ?? '/api/auth/login?token=should-not-be-logged',
    headers: {},
    socket: {},
    requestId: options.requestId,
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => res,
      getRequest: () => req,
    }),
  } as unknown as ArgumentsHost;
  return { host, captured };
}

test('限流异常：429 + Retry-After 头与统一错误体', () => {
  const filter = new AllExceptionsFilter();
  const { host, captured } = createHost();
  filter.catch(new RetryAfterHttpException(30), host);
  assert.equal(captured.status, 429);
  assert.equal(captured.headers['Retry-After'], '30');
  assert.deepEqual(captured.body, {
    code: 'TOO_MANY_ATTEMPTS',
    message: '登录尝试过于频繁，请稍后再试',
  });
});

test('带 code 的 HttpException 原样返回状态与 {code,message}', () => {
  const filter = new AllExceptionsFilter();
  const { host, captured } = createHost();
  filter.catch(validationError(), host);
  assert.equal(captured.status, 400);
  assert.deepEqual(captured.body, { code: 'VALIDATION_ERROR', message: '请求参数不合法' });
});

test('未知路由 404 → NOT_FOUND；其余未编码 4xx 保留原状态码，不误降级为 400', () => {
  const filter = new AllExceptionsFilter();
  const notFound = createHost({ method: 'GET', url: '/api/unknown' });
  filter.catch(new NotFoundException('Cannot GET /api/unknown'), notFound.host);
  assert.equal(notFound.captured.status, 404);
  assert.deepEqual(notFound.captured.body, { code: 'NOT_FOUND', message: '资源不存在' });

  // 假设将来出现未带 code 的 401/403/429：保留状态码，不落入 400 VALIDATION_ERROR 分支
  for (const status of [401, 403, 429]) {
    const { host, captured } = createHost();
    filter.catch(new HttpException('uncoded', status), host);
    assert.equal(captured.status, status);
    assert.equal((captured.body as { code: string }).code, 'INTERNAL_ERROR');
  }
});

test('请求体解析错误（非法 JSON 400、超大 413）统一按 400 VALIDATION_ERROR 返回，不落 5xx', () => {
  const filter = new AllExceptionsFilter();
  for (const status of [400, 413]) {
    const { host, captured } = createHost();
    filter.catch({ status, type: status === 413 ? 'entity.too.large' : 'entity.parse.failed' }, host);
    assert.equal(captured.status, 400, `status=${status}`);
    assert.deepEqual(captured.body, { code: 'VALIDATION_ERROR', message: '请求参数不合法' });
  }
  // statusCode 形式的框架错误同样处理
  const { host, captured } = createHost();
  filter.catch({ statusCode: 415 }, host);
  assert.equal(captured.status, 400);
});

test('Nest 包装的框架 4xx（非法 JSON 400 / 载荷过大 413）统一为 400 VALIDATION_ERROR，不泄露原始体', () => {
  const filter = new AllExceptionsFilter();
  const cases = [
    new BadRequestException({ statusCode: 400, error: 'Bad Request', message: 'Unexpected token in JSON' }),
    new PayloadTooLargeException(),
  ];
  for (const exception of cases) {
    const { host, captured } = createHost();
    filter.catch(exception, host);
    assert.equal(captured.status, 400);
    assert.deepEqual(captured.body, { code: 'VALIDATION_ERROR', message: '请求参数不合法' });
    assert.equal(JSON.stringify(captured.body).includes('Unexpected token'), false);
  }
});

function captureErrorLogs(fn: () => void): string[] {
  const logs: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    logs.push(args.map(String).join(' '));
  };
  try {
    fn();
  } finally {
    console.error = original;
  }
  return logs;
}

test('未预期异常：500 INTERNAL_ERROR，结构化错误日志只含方法、路径（不含查询串）、状态、错误码、错误类型与请求 ID', () => {
  const filter = new AllExceptionsFilter();
  const { host, captured } = createHost({
    method: 'POST',
    url: '/api/auth/login?token=should-not-be-logged',
    requestId: 'req-test-0001',
  });
  const logs = captureErrorLogs(() => {
    const error = new Error('password=super-secret-value');
    error.name = 'UnexpectedFailure';
    filter.catch(error, host);
  });
  assert.equal(captured.status, 500);
  assert.deepEqual(captured.body, { code: 'INTERNAL_ERROR', message: '服务器内部错误' });
  assert.equal(logs.length, 1);
  const record = JSON.parse(logs[0]) as Record<string, unknown>;
  assert.equal(record.level, 'error');
  assert.equal(record.event, 'http.error');
  assert.equal(record.message, 'POST /api/auth/login -> 500 INTERNAL_ERROR UnexpectedFailure');
  assert.equal(record.requestId, 'req-test-0001');
  assert.equal(record.method, 'POST');
  assert.equal(record.path, '/api/auth/login');
  assert.equal(record.status, 500);
  assert.equal(record.code, 'INTERNAL_ERROR');
  assert.equal(record.errorName, 'UnexpectedFailure');
  assert.equal(typeof record.time, 'string');
  assert.equal(logs[0].includes('should-not-be-logged'), false);
  assert.equal(logs[0].includes('super-secret-value'), false);
});

test('5xx 带 code 的 HttpException 同样记结构化错误日志；4xx 不记错误日志', () => {
  const filter = new AllExceptionsFilter();
  const coded = createHost({ method: 'GET', url: '/api/mcp-servers/s1/tools?token=hidden', requestId: 'req-upstream-01' });
  const codedLogs = captureErrorLogs(() => {
    filter.catch(upstreamError(), coded.host);
  });
  assert.equal(coded.captured.status, 502);
  assert.equal(codedLogs.length, 1);
  const record = JSON.parse(codedLogs[0]) as Record<string, unknown>;
  assert.equal(record.event, 'http.error');
  assert.equal(record.code, 'UPSTREAM_ERROR');
  assert.equal(record.status, 502);
  assert.equal(record.path, '/api/mcp-servers/s1/tools');
  assert.equal(record.requestId, 'req-upstream-01');
  assert.equal(codedLogs[0].includes('hidden'), false);

  for (const exception of [validationError(), new NotFoundException('nope'), new RetryAfterHttpException(30)]) {
    const { host } = createHost();
    const logs = captureErrorLogs(() => filter.catch(exception, host));
    assert.equal(logs.length, 0, `${exception.constructor.name} 不应记录错误日志`);
  }
});
