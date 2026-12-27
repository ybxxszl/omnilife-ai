import { randomBytes } from 'node:crypto';

import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { AppModule } from './app.module';
import { AppConfig } from './config';
import { AllExceptionsFilter } from './http-exception.filter';
import { PasswordHasher } from './auth/password';
import { PrismaService } from './prisma.service';

export interface CreateAppDeps {
  config: AppConfig;
  prisma: PrismaService;
  hasher: PasswordHasher;
  dummyHash: string;
}

/** 组装 Nest 应用（供 main 与集成测试共用）：全局前缀 /api、统一错误体、全局 Origin 与鉴权守卫。 */
export async function createApp(deps: CreateAppDeps): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule.forRoot(deps), { logger: false });
  app.setGlobalPrefix('api');
  app.useGlobalFilters(new AllExceptionsFilter());
  // 容器收到 SIGTERM/SIGINT 时触发 onModuleDestroy（断开 Prisma 连接）并等待在途请求结束
  app.enableShutdownHooks();
  return app;
}

/** 生成启动期假哈希：与真实哈希同算法同参数，随机不可猜测的值，仅驻留内存（D-015）。 */
export async function createDummyHash(hasher: PasswordHasher): Promise<string> {
  return hasher.hash(randomBytes(32).toString('hex'));
}
