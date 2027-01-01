import { Controller, Get, Res } from '@nestjs/common';

import { Public } from './auth/public.decorator';
import { PrismaService } from './prisma.service';

/** 深度健康检查的数据库探测超时：超过视为不健康，避免探测请求长时间挂起。 */
export const HEALTH_DEEP_TIMEOUT_MS = 2000;

export interface DeepHealthResult {
  status: 'ok' | 'error';
  checks: { database: { status: 'ok' | 'error'; latencyMs: number } };
  time: string;
}

interface StatusResponseLike {
  status(code: number): unknown;
}

/**
 * 深度健康检查（REQ-20270101-observability）：对数据库执行 `SELECT 1`，带超时；
 * 只返回状态与耗时，不返回数据库错误内容、连接串或版本信息。
 */
export async function checkDeepHealth(
  prisma: PrismaService,
  timeoutMs: number = HEALTH_DEEP_TIMEOUT_MS,
): Promise<DeepHealthResult> {
  const startedAt = Date.now();
  let databaseOk = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const query = prisma.$queryRaw`SELECT 1`;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('health check timeout')), timeoutMs);
    });
    await Promise.race([query, timeout]);
    databaseOk = true;
  } catch {
    databaseOk = false;
  } finally {
    if (timer) clearTimeout(timer);
  }
  const latencyMs = Date.now() - startedAt;
  return {
    status: databaseOk ? 'ok' : 'error',
    checks: { database: { status: databaseOk ? 'ok' : 'error', latencyMs } },
    time: new Date().toISOString(),
  };
}

@Controller()
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  /** 轻量存活检查：只表示进程可响应，不探测依赖（保持既有契约 `{status:'ok'}`）。 */
  @Public()
  @Get('health')
  health(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /** 深度健康检查：探测数据库可用性；异常或超时返回 503，响应体仍只有状态与耗时。 */
  @Public()
  @Get('health/deep')
  async deepHealth(@Res({ passthrough: true }) res: StatusResponseLike): Promise<DeepHealthResult> {
    const result = await checkDeepHealth(this.prisma);
    if (result.status !== 'ok') res.status(503);
    return result;
  }
}
