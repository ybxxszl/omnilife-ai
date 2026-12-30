import { Prisma } from '@prisma/client';

import { PrismaService } from '../prisma.service';
import { dailyAutofillSchedule, JOB_DEFINITIONS, JOB_TIMEZONE } from './job-definitions';

export interface JobInitResult {
  created: number;
  updated: number;
}

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/**
 * 启动时幂等补齐后台任务定义（D-054）：每空间创建 memory_extract 与 daily_autofill；
 * 已有任务只同步名称/调度/时区，不覆盖 cursor、lastRunAt、enabled 与租约。
 */
export async function ensureJobsInitialized(
  prisma: PrismaService,
  autofillHour: number,
  workspaceId?: string,
): Promise<JobInitResult> {
  const workspaces = workspaceId
    ? [{ id: workspaceId }]
    : await prisma.workspace.findMany({ select: { id: true } });

  let created = 0;
  let updated = 0;

  for (const workspace of workspaces) {
    for (const definition of JOB_DEFINITIONS) {
      const schedule = definition.type === 'daily_autofill' ? dailyAutofillSchedule(autofillHour) : null;
      const existing = await prisma.job.findUnique({
        where: { workspaceId_type: { workspaceId: workspace.id, type: definition.type } },
      });
      if (!existing) {
        try {
          await prisma.job.create({
            data: {
              workspaceId: workspace.id,
              type: definition.type,
              name: definition.name,
              schedule,
              timezone: JOB_TIMEZONE,
            },
          });
          created += 1;
        } catch (error) {
          if (!isUniqueConstraintError(error)) throw error;
        }
        continue;
      }
      if (
        existing.name !== definition.name ||
        existing.schedule !== schedule ||
        existing.timezone !== JOB_TIMEZONE
      ) {
        await prisma.job.update({
          where: { id: existing.id },
          data: { name: definition.name, schedule, timezone: JOB_TIMEZONE },
        });
        updated += 1;
      }
    }
  }

  return { created, updated };
}
