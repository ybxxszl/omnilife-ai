import { randomBytes } from 'node:crypto';

import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { AppModule } from './app.module';
import { AppConfig } from './config';
import { AllExceptionsFilter } from './http-exception.filter';
import { REQUEST_ID_HEADER, resolveRequestId, runWithRequestId } from './observability/request-context';
import { PasswordHasher } from './auth/password';
import { PrismaService } from './prisma.service';
import { AppRequest } from './types';

export interface CreateAppDeps {
  config: AppConfig;
  prisma: PrismaService;
  hasher: PasswordHasher;
  dummyHash: string;
}

/** 组装 Nest 应用（供 main 与集成测试共用）：全局前缀 /api、请求 ID、统一错误体、全局 Origin 与鉴权守卫。 */
export async function createApp(deps: CreateAppDeps): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule.forRoot(deps), { logger: false });
  app.setGlobalPrefix('api');
  app.useGlobalFilters(new AllExceptionsFilter());
  // 请求 ID（REQ-20270101-observability）：入口即确定并回写响应头，后续处理在请求上下文中执行，
  // 使错误日志与后台/对话错误日志能通过 requestId 关联；SSE 与错误响应同样携带该头
  app.use(
    (
      req: AppRequest,
      res: { setHeader(name: string, value: string): void },
      next: () => void,
    ): void => {
      const requestId = resolveRequestId(req.headers['x-request-id']);
      req.requestId = requestId;
      res.setHeader(REQUEST_ID_HEADER, requestId);
      runWithRequestId(requestId, () => next());
    },
  );
  // 容器收到 SIGTERM/SIGINT 时触发 onModuleDestroy（断开 Prisma 连接）并等待在途请求结束
  app.enableShutdownHooks();
  return app;
}

/** 生成启动期假哈希：与真实哈希同算法同参数，随机不可猜测的值，仅驻留内存（D-015）。 */
export async function createDummyHash(hasher: PasswordHasher): Promise<string> {
  return hasher.hash(randomBytes(32).toString('hex'));
}
