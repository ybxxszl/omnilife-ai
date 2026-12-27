import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';

import { AppConfig, SESSION_COOKIE_NAME, SESSION_MAX_AGE_SEC } from '../config';
import { resolveClientIp } from './client-ip';
import { parseCookie, serializeClearSessionCookie, serializeSessionCookie } from './cookie';
import { AuthService } from './auth.service';
import { Public } from './public.decorator';
import { APP_CONFIG } from '../tokens';
import { AppRequest } from '../types';

interface ResponseLike {
  setHeader(name: string, value: string): void;
}

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body() body: unknown,
    @Req() req: AppRequest,
    @Res({ passthrough: true }) res: ResponseLike,
  ): Promise<{ user: unknown; workspace: unknown }> {
    const sourceIp = resolveClientIp(req, this.config.trustProxy);
    const result = await this.auth.login(body, sourceIp);
    res.setHeader(
      'Set-Cookie',
      serializeSessionCookie(result.token, {
        secure: this.config.cookieSecure,
        maxAgeSec: SESSION_MAX_AGE_SEC,
      }),
    );
    return { user: result.user, workspace: result.workspace };
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: AppRequest, @Res({ passthrough: true }) res: ResponseLike): Promise<void> {
    const cookieHeader = typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined;
    const token = parseCookie(cookieHeader, SESSION_COOKIE_NAME);
    await this.auth.logout(token);
    res.setHeader('Set-Cookie', serializeClearSessionCookie({ secure: this.config.cookieSecure }));
  }

  @Get('me')
  me(@Req() req: AppRequest): { user: unknown; workspace: unknown } {
    return { user: req.user, workspace: req.workspace };
  }
}
