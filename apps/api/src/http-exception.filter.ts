import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';

import { ErrorCodes, RetryAfterHttpException } from './errors';
import { AppRequest } from './types';

interface ResponseLike {
  status(code: number): ResponseLike;
  json(body: unknown): void;
  setHeader(name: string, value: string): void;
}

const VALIDATION_DOWNGRADE_STATUSES = new Set([400, 413, 415, 431]);

/** 框架/解析层抛出的原始错误（如 body-parser 的非法 JSON、请求体过大）带 status/statusCode。 */
function frameworkStatus(exception: unknown): number | null {
  if (typeof exception !== 'object' || exception === null) return null;
  const candidate = exception as { status?: unknown; statusCode?: unknown };
  const raw = typeof candidate.status === 'number' ? candidate.status : candidate.statusCode;
  return typeof raw === 'number' && raw >= 400 && raw < 500 ? raw : null;
}

/** 统一错误体 { code, message }；不返回堆栈、SQL 或内部字段；日志不记录请求体与 Cookie。 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<ResponseLike>();
    const req = http.getRequest<AppRequest>();

    if (exception instanceof RetryAfterHttpException) {
      res.setHeader('Retry-After', String(exception.retryAfterSec));
      res.status(HttpStatus.TOO_MANY_REQUESTS).json({
        code: ErrorCodes.TOO_MANY_ATTEMPTS,
        message: '登录尝试过于频繁，请稍后再试',
      });
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'object' && body !== null && 'code' in body) {
        const coded = body as { code: string; message: string };
        res.status(status).json({ code: coded.code, message: coded.message });
        return;
      }
      if (status === HttpStatus.NOT_FOUND) {
        res.status(status).json({ code: 'NOT_FOUND', message: '资源不存在' });
        return;
      }
      if (status === HttpStatus.METHOD_NOT_ALLOWED) {
        res.status(status).json({ code: 'METHOD_NOT_ALLOWED', message: '请求方法不被允许' });
        return;
      }
      // Nest 会把 body-parser / 校验层的非法 JSON（400）、载荷过大（413）、不支持的媒体类型（415）、
      // 请求头过大（431）等包装成无 code 的 HttpException：统一按 400 VALIDATION_ERROR 返回，不返回框架原始体与堆栈。
      // 其余未编码 4xx（如将来出现的 401/403/429）保留原状态码，避免被误降级为 400。
      if (VALIDATION_DOWNGRADE_STATUSES.has(status)) {
        res.status(HttpStatus.BAD_REQUEST).json({
          code: ErrorCodes.VALIDATION_ERROR,
          message: '请求参数不合法',
        });
        return;
      }
      res.status(status).json({ code: ErrorCodes.INTERNAL_ERROR, message: '请求失败' });
      return;
    }

    // 请求体解析错误（非法 JSON 400、超出大小限制 413 等）：统一按 400 VALIDATION_ERROR 返回，不落入 5xx
    const status = frameworkStatus(exception);
    if (status !== null) {
      res.status(HttpStatus.BAD_REQUEST).json({
        code: ErrorCodes.VALIDATION_ERROR,
        message: '请求参数不合法',
      });
      return;
    }

    // 未预期异常：只记录方法、路径（不含查询串）与错误类型，避免把请求体、SQL 或敏感信息写进日志
    const path = (req.url ?? '').split('?')[0];
    const errorName = exception instanceof Error ? exception.name : 'UnknownError';
    console.error(`[api] ${req.method} ${path} -> 500 ${errorName}`);
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      code: ErrorCodes.INTERNAL_ERROR,
      message: '服务器内部错误',
    });
  }
}
