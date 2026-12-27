import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';

import { ErrorCodes, RetryAfterHttpException } from './errors';
import { AppRequest } from './types';

interface ResponseLike {
  status(code: number): ResponseLike;
  json(body: unknown): void;
  setHeader(name: string, value: string): void;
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
      const fallback =
        status === HttpStatus.NOT_FOUND
          ? { code: 'NOT_FOUND', message: '资源不存在' }
          : status === HttpStatus.METHOD_NOT_ALLOWED
            ? { code: 'METHOD_NOT_ALLOWED', message: '请求方法不被允许' }
            : { code: ErrorCodes.INTERNAL_ERROR, message: '请求失败' };
      res.status(status).json(fallback);
      return;
    }

    // 未预期异常：只记录方法、路径与错误类型，避免把请求体、SQL 或敏感信息写进日志
    const errorName = exception instanceof Error ? exception.name : 'UnknownError';
    console.error(`[api] ${req.method} ${req.url} -> 500 ${errorName}`);
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      code: ErrorCodes.INTERNAL_ERROR,
      message: '服务器内部错误',
    });
  }
}
