import 'reflect-metadata';

import { AdminInitError, ensureAdminInitialized } from './admin-init';
import { createApp, createDummyHash } from './bootstrap';
import { AppConfig, ConfigError, loadConfig } from './config';
import { createPasswordHasher } from './auth/password';
import { PrismaService } from './prisma.service';

async function main(): Promise<void> {
  let config: AppConfig;
  try {
    config = loadConfig(process.env);
  } catch (error) {
    console.error(error instanceof ConfigError ? error.message : '启动配置加载失败');
    process.exitCode = 1;
    return;
  }

  const prisma = new PrismaService();
  try {
    await prisma.$connect();
  } catch {
    console.error('数据库连接失败：请检查 DATABASE_URL 与数据库可用性');
    await prisma.$disconnect().catch(() => undefined);
    process.exitCode = 1;
    return;
  }

  const hasher = createPasswordHasher();
  try {
    const result = await ensureAdminInitialized(prisma, config, hasher);
    if (result.created) console.log('管理员初始化完成：已创建个人空间与管理员账号');
  } catch (error) {
    if (error instanceof AdminInitError) {
      console.error(error.message);
    } else {
      const name = error instanceof Error ? error.name : 'UnknownError';
      console.error(`管理员初始化失败：数据库错误（${name}）`);
    }
    await prisma.$disconnect().catch(() => undefined);
    process.exitCode = 1;
    return;
  }

  try {
    const dummyHash = await createDummyHash(hasher);
    const app = await createApp({ config, prisma, hasher, dummyHash });
    await app.listen(config.apiPort);
    console.log(`OmniLife API 已启动：端口 ${config.apiPort}`);
  } catch (error) {
    const name = error instanceof Error ? error.name : 'UnknownError';
    console.error(`API 启动失败（${name}）`);
    await prisma.$disconnect().catch(() => undefined);
    process.exitCode = 1;
  }
}

void main();
