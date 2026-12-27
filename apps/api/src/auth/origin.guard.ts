import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';

import { AppConfig } from '../config';
import { forbiddenOrigin } from '../errors';
import { AppRequest } from '../types';
import { isOriginAllowed } from './origin';
import { APP_CONFIG } from '../tokens';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** 全局 Origin / CSRF 守卫（D-016、D-018）：对所有状态变更方法生效，包括公开的登录接口。 */
@Injectable()
export class OriginGuard implements CanActivate {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<AppRequest>();
    if (!STATE_CHANGING_METHODS.has(req.method.toUpperCase())) return true;
    const raw = req.headers['origin'];
    const origin = Array.isArray(raw) ? raw[0] : raw;
    if (!isOriginAllowed(origin, this.config.appOrigin)) {
      throw forbiddenOrigin();
    }
    return true;
  }
}
