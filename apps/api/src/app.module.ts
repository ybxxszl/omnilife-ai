import { DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';

import { AdminInitError, ensureAdminInitialized } from './admin-init';
import { AgentController } from './agents/agent.controller';
import { AgentService } from './agents/agent.service';
import { AppConfig } from './config';
import { AuthGuard } from './auth/auth.guard';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { OriginGuard } from './auth/origin.guard';
import { PasswordHasher } from './auth/password';
import { PrismaLoginRateLimiter } from './auth/prisma-rate-limiter';
import { ChatController } from './chat/chat.controller';
import { ChatService } from './chat/chat.service';
import { AiGateway } from './gateway/ai-gateway';
import { HealthController } from './health.controller';
import { InboxController } from './jobs/inbox.controller';
import { InboxService } from './jobs/inbox.service';
import { JobsController } from './jobs/jobs.controller';
import { JobsSchedulerService } from './jobs/jobs-scheduler.service';
import { JobsService } from './jobs/jobs.service';
import { ScheduledTasksController } from './jobs/scheduled-tasks.controller';
import { ScheduledTasksService } from './jobs/scheduled-tasks.service';
import { MemoryController } from './memory/memory.controller';
import { MemoryIoController } from './memory/memory-io.controller';
import { MemoryIoService } from './memory/memory-io.service';
import { MemoryService } from './memory/memory.service';
import { McpController } from './mcp/mcp.controller';
import { McpService } from './mcp/mcp.service';
import { PrismaService } from './prisma.service';
import { SkillsController } from './skills/skills.controller';
import { SkillsIoController } from './skills/skills-io.controller';
import { SkillsIoService } from './skills/skills-io.service';
import { SkillsService } from './skills/skills.service';
import { APP_CONFIG, DUMMY_HASH, LOGIN_RATE_LIMITER, PASSWORD_HASHER } from './tokens';
import { ToolsController } from './tools/tools.controller';
import { ToolConfirmationsService } from './tools/tool-confirmations.service';
import { ToolsService } from './tools/tools.service';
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
        ChatController,
        AgentController,
        MemoryController,
        MemoryIoController,
        SkillsController,
        SkillsIoController,
        ToolsController,
        McpController,
        JobsController,
        ScheduledTasksController,
        InboxController,
      ],
      providers: [
        { provide: APP_CONFIG, useValue: deps.config },
        { provide: PrismaService, useValue: deps.prisma },
        { provide: PASSWORD_HASHER, useValue: deps.hasher },
        { provide: DUMMY_HASH, useValue: deps.dummyHash },
        {
          // 数据库级登录节流（D-039）：多实例共享数据库时计数互通
          provide: LOGIN_RATE_LIMITER,
          useFactory: () =>
            new PrismaLoginRateLimiter(
              deps.prisma,
              deps.config.loginRateLimitMax,
              deps.config.loginRateLimitWindowSec * 1000,
            ),
        },
        AuthService,
        AiGateway,
        ChatService,
        AgentService,
        MemoryService,
        MemoryIoService,
        SkillsService,
        SkillsIoService,
        ToolsService,
        ToolConfirmationsService,
        McpService,
        JobsService,
        ScheduledTasksService,
        InboxService,
        JobsSchedulerService,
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
