import 'reflect-metadata';

import { AdminInitError, ensureAdminInitialized } from './admin-init';
import { ensureAgentsInitialized } from './agents/agent-init';
import { createApp, createDummyHash } from './bootstrap';
import { AppConfig, ConfigError, loadConfig } from './config';
import { ensureJobsInitialized } from './jobs/job-init';
import { JobsSchedulerService } from './jobs/jobs-scheduler.service';
import { logError, logInfo } from './observability/logger';
import { createPasswordHasher } from './auth/password';
import { PrismaService } from './prisma.service';

async function main(): Promise<void> {
  let config: AppConfig;
  try {
    config = loadConfig(process.env);
  } catch (error) {
    logError('startup.config_failed', {
      message: error instanceof ConfigError ? error.message : '启动配置加载失败',
    });
    process.exitCode = 1;
    return;
  }

  const prisma = new PrismaService();
  try {
    await prisma.$connect();
  } catch {
    logError('startup.db_connect_failed', { message: '数据库连接失败：请检查 DATABASE_URL 与数据库可用性' });
    await prisma.$disconnect().catch(() => undefined);
    process.exitCode = 1;
    return;
  }

  const hasher = createPasswordHasher();
  try {
    const result = await ensureAdminInitialized(prisma, config, hasher);
    if (result.created) {
      logInfo('startup.admin_initialized', { message: '管理员初始化完成：已创建个人空间与管理员账号' });
    }
    const agents = await ensureAgentsInitialized(prisma);
    if (agents.created > 0 || agents.updated > 0) {
      logInfo('startup.agents_initialized', {
        message: `助手初始化完成：新增 ${agents.created} 个、补齐 ${agents.updated} 个`,
        created: agents.created,
        updated: agents.updated,
      });
    }
    const jobs = await ensureJobsInitialized(prisma, config.memoryAutofillHour);
    if (jobs.created > 0 || jobs.updated > 0) {
      logInfo('startup.jobs_initialized', {
        message: `任务初始化完成：新增 ${jobs.created} 个、更新 ${jobs.updated} 个`,
        created: jobs.created,
        updated: jobs.updated,
      });
    }
  } catch (error) {
    if (error instanceof AdminInitError) {
      logError('startup.admin_init_failed', { message: error.message });
    } else {
      const name = error instanceof Error ? error.name : 'UnknownError';
      logError('startup.init_failed', {
        message: `管理员初始化失败：数据库错误（${name}）`,
        errorName: name,
      });
    }
    await prisma.$disconnect().catch(() => undefined);
    process.exitCode = 1;
    return;
  }

  try {
    const dummyHash = await createDummyHash(hasher);
    const app = await createApp({ config, prisma, hasher, dummyHash });
    await app.listen(config.apiPort);
    // 进程内定时调度器仅在真正启动服务时开启（集成测试不自动起定时器，D-054）
    app.get(JobsSchedulerService).start();
    logInfo('startup.listening', { message: `OmniLife API 已启动：端口 ${config.apiPort}`, port: config.apiPort });
  } catch (error) {
    const name = error instanceof Error ? error.name : 'UnknownError';
    logError('startup.listen_failed', { message: `API 启动失败（${name}）`, errorName: name });
    await prisma.$disconnect().catch(() => undefined);
    process.exitCode = 1;
  }
}

void main();
