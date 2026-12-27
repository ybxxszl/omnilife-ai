import { ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { AppConfig, SESSION_COOKIE_NAME, SESSION_IDLE_TIMEOUT_MS, SESSION_RENEWAL_THROTTLE_MS } from '../config';
import { unauthenticated } from '../errors';
import { PrismaService } from '../prisma.service';
import { APP_CONFIG } from '../tokens';
import { AppRequest } from '../types';
import { parseCookie, serializeClearSessionCookie } from './cookie';
import { IS_PUBLIC_KEY } from './public.decorator';
import { hashSessionToken } from './session-token';

interface HttpResponseLike {
  setHeader(name: string, value: string): void;
}

/** 全局鉴权守卫（D-016）：默认所有路由需登录，@Public() 显式放行。 */
@Injectable()
export class AuthGuard {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const http = context.switchToHttp();
    const req = http.getRequest<AppRequest>();
    const res = http.getResponse<HttpResponseLike>();

    const token = parseCookie(typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined, SESSION_COOKIE_NAME);
    if (!token) {
      res.setHeader('Set-Cookie', serializeClearSessionCookie({ secure: this.config.cookieSecure }));
      throw unauthenticated();
    }

    const session = await this.prisma.authSession.findUnique({
      where: { tokenHash: hashSessionToken(token) },
      include: { user: { include: { workspace: true } } },
    });
    const now = new Date();
    const expired =
      !session ||
      session.expiresAt.getTime() <= now.getTime() ||
      session.lastActiveAt.getTime() + SESSION_IDLE_TIMEOUT_MS <= now.getTime();

    if (expired || !session) {
      res.setHeader('Set-Cookie', serializeClearSessionCookie({ secure: this.config.cookieSecure }));
      throw unauthenticated();
    }

    if (now.getTime() - session.lastActiveAt.getTime() > SESSION_RENEWAL_THROTTLE_MS) {
      // 并发登出可能在校验后删除会话：updateMany 不抛 P2025，按受影响行数判定，0 行视为会话已失效
      const renewed = await this.prisma.authSession.updateMany({
        where: { id: session.id },
        data: { lastActiveAt: now },
      });
      if (renewed.count === 0) {
        res.setHeader('Set-Cookie', serializeClearSessionCookie({ secure: this.config.cookieSecure }));
        throw unauthenticated();
      }
    }

    req.user = { id: session.user.id, username: session.user.username };
    req.workspace = { id: session.user.workspace.id, name: session.user.workspace.name };
    req.authSessionId = session.id;
    return true;
  }
}
