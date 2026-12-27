import { Inject, Injectable } from '@nestjs/common';

import { AppConfig, SESSION_TTL_MS } from '../config';
import {
  invalidCredentials,
  tooManyAttempts,
  validationError,
} from '../errors';
import { PrismaService } from '../prisma.service';
import { DUMMY_HASH, LOGIN_RATE_LIMITER, PASSWORD_HASHER, APP_CONFIG } from '../tokens';
import { AuthenticatedUser, WorkspaceInfo } from '../types';
import { LoginRateLimiter } from './rate-limiter';
import { validateLoginPassword, validateLoginUsername } from './input';
import { PasswordHasher } from './password';
import { generateSessionToken, hashSessionToken } from './session-token';

export interface LoginResult {
  token: string;
  user: AuthenticatedUser;
  workspace: WorkspaceInfo;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(LOGIN_RATE_LIMITER) private readonly limiter: LoginRateLimiter,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    @Inject(DUMMY_HASH) private readonly dummyHash: string,
  ) {}

  async login(input: unknown, sourceIp: string): Promise<LoginResult> {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      throw validationError();
    }
    const { username, password } = input as Record<string, unknown>;
    const validUsername = validateLoginUsername(username);
    const validPassword = validateLoginPassword(password);
    if (validUsername === null || validPassword === null) {
      throw validationError();
    }

    const decision = this.limiter.check(sourceIp);
    if (!decision.allowed) {
      throw tooManyAttempts(decision.retryAfterSec ?? 1);
    }

    const user = await this.prisma.user.findUnique({
      where: { username: validUsername },
      include: { workspace: true },
    });

    if (!user) {
      // 未知账号同样执行一次与真实哈希同算法同参数的校验，保持与错误密码同一处理结构（D-015）
      await this.hasher.verify(this.dummyHash, validPassword);
      this.limiter.recordFailure(sourceIp);
      throw invalidCredentials();
    }

    const valid = await this.hasher.verify(user.passwordHash, validPassword);
    if (!valid) {
      this.limiter.recordFailure(sourceIp);
      throw invalidCredentials();
    }

    this.limiter.reset(sourceIp);

    const now = new Date();
    await this.prisma.authSession.deleteMany({
      where: { userId: user.id, expiresAt: { lt: now } },
    });

    const token = generateSessionToken();
    await this.prisma.authSession.create({
      data: {
        userId: user.id,
        tokenHash: hashSessionToken(token),
        createdAt: now,
        lastActiveAt: now,
        expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
      },
    });

    return {
      token,
      user: { id: user.id, username: user.username },
      workspace: { id: user.workspace.id, name: user.workspace.name },
    };
  }

  async logout(token: string | null): Promise<void> {
    if (!token) return;
    await this.prisma.authSession.deleteMany({ where: { tokenHash: hashSessionToken(token) } });
  }
}
