import { DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';

import { AdminInitError, ensureAdminInitialized } from './admin-init';
import { AppConfig } from './config';
import { AuthGuard } from './auth/auth.guard';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { OriginGuard } from './auth/origin.guard';
import { PasswordHasher } from './auth/password';
import { LoginRateLimiter } from './auth/rate-limiter';
import { ChatController } from './chat/chat.controller';
import { ChatService } from './chat/chat.service';
import { HealthController } from './health.controller';
import { ModelConfigController } from './model-config/model-config.controller';
import { ModelConfigService } from './model-config/model-config.service';
import { PrismaService } from './prisma.service';
import { APP_CONFIG, DUMMY_HASH, LOGIN_RATE_LIMITER, PASSWORD_HASHER } from './tokens';
import { WorkspaceController } from './workspace.controller';

export interface AppModuleDeps {
  config: AppConfig;
  prisma: PrismaService;
  hasher: PasswordHasher;
  dummyHash: string;
}

@Module({})
export class AppModule {
  static forRoot(deps: AppModuleDeps): DynamicModule {
    return {
      module: AppModule,
      controllers: [
        HealthController,
        AuthController,
        WorkspaceController,
        ModelConfigController,
        ChatController,
      ],
      providers: [
        { provide: APP_CONFIG, useValue: deps.config },
        { provide: PrismaService, useValue: deps.prisma },
        { provide: PASSWORD_HASHER, useValue: deps.hasher },
        { provide: DUMMY_HASH, useValue: deps.dummyHash },
        {
          provide: LOGIN_RATE_LIMITER,
          useFactory: () =>
            new LoginRateLimiter(
              deps.config.loginRateLimitMax,
              deps.config.loginRateLimitWindowSec * 1000,
            ),
        },
        AuthService,
        ModelConfigService,
        ChatService,
        OriginGuard,
        AuthGuard,
        // 顺序：先 Origin/CSRF 校验，再鉴权（默认拒绝）
        { provide: APP_GUARD, useExisting: OriginGuard },
        { provide: APP_GUARD, useExisting: AuthGuard },
      ],
    };
  }
}

export { AdminInitError, ensureAdminInitialized };
