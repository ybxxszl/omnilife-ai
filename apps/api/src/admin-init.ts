import { Prisma } from '@prisma/client';

import { AppConfig } from './config';
import { validateInitialPassword, validateInitialUsername } from './auth/input';
import { PasswordHasher } from './auth/password';
import { PrismaService } from './prisma.service';

export class AdminInitError extends Error {}

export interface InitResult {
  initialized: boolean;
  created: boolean;
}

function isUniqueConstraintError(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (error.code !== 'P2002') return false;
  const target = (error.meta as { target?: unknown } | undefined)?.target;
  if (target === undefined) return true;
  const values = Array.isArray(target) ? target.map(String) : [String(target)];
  return values.some((value) =>
    /^(id|workspaceId|workspace_id|username|Workspace_pkey|User_workspaceId_key|User_username_key)$/.test(value),
  );
}

/**
 * 启动时初始化管理员（D-007、D-011）：
 * - 已有用户：正常启动，忽略环境变量中的账号密码，不覆盖既有密码与会话；
 * - 无用户：校验 ADMIN_USERNAME / ADMIN_PASSWORD，事务中创建 Workspace("personal") + User；
 * - 并发启动：仅捕获唯一约束冲突并重新确认已初始化后继续，其它错误不吞。
 */
export async function ensureAdminInitialized(
  prisma: PrismaService,
  config: { adminUsername?: string; adminPassword?: string },
  hasher: PasswordHasher,
): Promise<InitResult> {
  const existing = await prisma.user.findFirst({ select: { id: true } });
  if (existing) return { initialized: true, created: false };

  const username = validateInitialUsername(config.adminUsername ?? '');
  if (username === null) {
    throw new AdminInitError(
      '管理员初始化失败：ADMIN_USERNAME 未配置或不合法（需 1–64 字符，去首尾空白后非空，且不含控制字符）',
    );
  }
  const password = validateInitialPassword(config.adminPassword ?? '');
  if (password === null) {
    throw new AdminInitError(
      '管理员初始化失败：ADMIN_PASSWORD 未配置或不合法（需 8–128 字符，且不得全为空白字符）',
    );
  }

  const passwordHash = await hasher.hash(password);
  try {
    await prisma.$transaction(async (tx) => {
      await tx.workspace.create({ data: { id: 'personal', name: '个人空间' } });
      await tx.user.create({ data: { workspaceId: 'personal', username, passwordHash } });
    });
    return { initialized: true, created: true };
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const again = await prisma.user.findFirst({ select: { id: true } });
      if (again) return { initialized: true, created: false };
    }
    throw error;
  }
}
