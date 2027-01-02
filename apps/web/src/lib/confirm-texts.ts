/**
 * 确认对话框文案（风格设计「破坏性操作直白严肃」）：
 * 标题 = 动词 + 对象，正文 = 后果，按钮 = 取消 + 动词；危险操作主按钮用实底 `--danger`。
 * 文案集中在此处，便于单测断言与统一措辞。
 */

export interface ConfirmCopy {
  /** 标题：动词 + 对象，如「删除这个会话？」 */
  title: string;
  /** 正文：说清后果与不可恢复 */
  body: string;
  /** 确认按钮：动词（删除会话 / 删除 / 清空收件箱 / 停用 / 导入 / 覆盖导入） */
  confirmLabel: string;
  /** 是否危险操作（默认 true；仅「停用」与普通导入为 false） */
  danger?: boolean;
}

export const CONFIRM_CANCEL_LABEL = '取消';

export function deleteConversationConfirm(): ConfirmCopy {
  return {
    title: '删除这个会话？',
    body: '聊天记录会一起删掉，删了就找不回来。',
    confirmLabel: '删除会话',
    danger: true,
  };
}

export function deleteInboxItemConfirm(): ConfirmCopy {
  return { title: '删除这条收件箱内容？', body: '删了就找不回来了。', confirmLabel: '删除', danger: true };
}

export function deleteInboxBulkConfirm(count: number): ConfirmCopy {
  return {
    title: `删除选中的 ${count} 条收件箱内容？`,
    body: '删了就找不回来了。',
    confirmLabel: '删除',
    danger: true,
  };
}

export function clearInboxConfirm(): ConfirmCopy {
  return {
    title: '清空收件箱？',
    body: '所有内容删了就找不回来了。',
    confirmLabel: '清空收件箱',
    danger: true,
  };
}

export function deleteMemoryEntryConfirm(): ConfirmCopy {
  return { title: '删除这条记忆？', body: '删了就找不回来了。', confirmLabel: '删除', danger: true };
}

export function deleteMemoryDocumentConfirm(title: string): ConfirmCopy {
  return {
    title: `删除记忆文档「${title}」？`,
    body: '删了就找不回来了。',
    confirmLabel: '删除',
    danger: true,
  };
}

export function deleteKnowledgePageConfirm(title: string): ConfirmCopy {
  return {
    title: `删除知识页「${title}」？`,
    body: '删了就找不回来了。',
    confirmLabel: '删除',
    danger: true,
  };
}

export function importMemoryConfirm(dir: string, overwrite: boolean): ConfirmCopy {
  return overwrite
    ? {
        title: `从 ${dir} 覆盖导入记忆？`,
        body: '已存在的记忆文档分段和知识页会按源文件覆盖更新，源文件变短时多余的旧分段会被删除；每日日记仍只增不改。',
        confirmLabel: '覆盖导入',
        danger: true,
      }
    : {
        title: `从 ${dir} 导入记忆？`,
        body: '已存在的记忆文档、日记和知识页会跳过，不会覆盖你手动改过的内容。',
        confirmLabel: '导入',
        danger: false,
      };
}

export function disableAgentConfirm(name: string): ConfirmCopy {
  return {
    title: `停用「${name}」？`,
    body: '停用后对话中心就不再出现它了；历史会话和记忆都会保留。',
    confirmLabel: '停用',
    danger: false,
  };
}

export function deleteSkillConfirm(name: string): ConfirmCopy {
  return { title: `删除技能「${name}」？`, body: '删了就找不回来了。', confirmLabel: '删除', danger: true };
}

export function importSkillsConfirm(dir: string, overwrite: boolean): ConfirmCopy {
  return overwrite
    ? {
        title: `从 ${dir} 覆盖导入技能？`,
        body: '已导入过的技能会按源文件覆盖名称、描述、正文与附件清单（保留原 slug 与启用状态）；同范围重名的其他技能仍会跳过。',
        confirmLabel: '覆盖导入',
        danger: true,
      }
    : {
        title: `从 ${dir} 导入技能？`,
        body: '已存在或同范围重名的技能会跳过，不会覆盖你手动改过的内容。',
        confirmLabel: '导入',
        danger: false,
      };
}

export function deleteMcpServerConfirm(name: string): ConfirmCopy {
  return {
    title: `删除 MCP 服务「${name}」？`,
    body: '删了就找不回来了，它的外部工具也会从助手授权里消失。',
    confirmLabel: '删除',
    danger: true,
  };
}

export function deleteScheduledTaskConfirm(name: string): ConfirmCopy {
  return {
    title: `删除定时任务「${name}」？`,
    body: '已投递到收件箱的内容会保留。',
    confirmLabel: '删除',
    danger: true,
  };
}
