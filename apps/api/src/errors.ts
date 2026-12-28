import { HttpException, HttpStatus } from '@nestjs/common';

export const ErrorCodes = {
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  FORBIDDEN_ORIGIN: 'FORBIDDEN_ORIGIN',
  TOO_MANY_ATTEMPTS: 'TOO_MANY_ATTEMPTS',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  NOT_FOUND: 'NOT_FOUND',
  MODEL_NOT_CONFIGURED: 'MODEL_NOT_CONFIGURED',
  MODEL_CONFIG_UNREADABLE: 'MODEL_CONFIG_UNREADABLE',
  GENERATION_IN_PROGRESS: 'GENERATION_IN_PROGRESS',
  UPSTREAM_ERROR: 'UPSTREAM_ERROR',
} as const;

export type ErrorCode = (typeof ErrorCodes)[keyof typeof ErrorCodes];

export interface ErrorBody {
  code: ErrorCode;
  message: string;
}

export function validationError(): HttpException {
  return new HttpException({ code: ErrorCodes.VALIDATION_ERROR, message: '请求参数不合法' }, HttpStatus.BAD_REQUEST);
}

export function invalidCredentials(): HttpException {
  return new HttpException({ code: ErrorCodes.INVALID_CREDENTIALS, message: '用户名或密码错误' }, HttpStatus.UNAUTHORIZED);
}

export function unauthenticated(): HttpException {
  return new HttpException({ code: ErrorCodes.UNAUTHENTICATED, message: '未登录或登录已失效' }, HttpStatus.UNAUTHORIZED);
}

export function forbiddenOrigin(): HttpException {
  return new HttpException({ code: ErrorCodes.FORBIDDEN_ORIGIN, message: '请求来源不被允许' }, HttpStatus.FORBIDDEN);
}

export class RetryAfterHttpException extends HttpException {
  constructor(public readonly retryAfterSec: number) {
    super({ code: ErrorCodes.TOO_MANY_ATTEMPTS, message: '登录尝试过于频繁，请稍后再试' }, HttpStatus.TOO_MANY_REQUESTS);
  }
}

export function tooManyAttempts(retryAfterSec: number): RetryAfterHttpException {
  return new RetryAfterHttpException(retryAfterSec);
}

export function internalError(): HttpException {
  return new HttpException({ code: ErrorCodes.INTERNAL_ERROR, message: '服务器内部错误' }, HttpStatus.INTERNAL_SERVER_ERROR);
}

export function notFound(): HttpException {
  return new HttpException({ code: ErrorCodes.NOT_FOUND, message: '资源不存在' }, HttpStatus.NOT_FOUND);
}

export function modelNotConfigured(): HttpException {
  return new HttpException(
    { code: ErrorCodes.MODEL_NOT_CONFIGURED, message: '尚未配置模型服务' },
    HttpStatus.BAD_REQUEST,
  );
}

export function modelConfigUnreadable(): HttpException {
  return new HttpException(
    { code: ErrorCodes.MODEL_CONFIG_UNREADABLE, message: '模型配置无法解密，请重新填写 API Key' },
    HttpStatus.BAD_REQUEST,
  );
}

export function generationInProgress(): HttpException {
  return new HttpException(
    { code: ErrorCodes.GENERATION_IN_PROGRESS, message: '该会话正在生成回复，请稍后再试' },
    HttpStatus.CONFLICT,
  );
}
