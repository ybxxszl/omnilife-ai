/**
 * 上下文预算裁剪（REQ-20261230-memory-context，D-052）：
 * 以字符数近似上下文长度（中文 1 字 ≈ 1 token，英文按字符数保守估计）。
 * 历史消息从新到旧累加，超预算时丢弃最早的；当前用户消息（最新一条）始终保留。
 */

export interface BudgetMessage {
  role: string;
  content: string;
}

export interface TrimHistoryResult<T> {
  messages: T[];
  omitted: number;
}

export function trimHistoryToBudget<T extends BudgetMessage>(
  messages: T[],
  budgetChars: number,
): TrimHistoryResult<T> {
  if (messages.length === 0) return { messages: [], omitted: 0 };

  const budget = Number.isFinite(budgetChars) ? Math.floor(budgetChars) : 0;
  let total = 0;
  let start = messages.length;

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const size = messages[i].content.length;
    // 最新一条（当前用户消息）无论是否超预算都保留
    if (start === messages.length) {
      total += size;
      start = i;
      continue;
    }
    if (budget <= 0 || total + size > budget) break;
    total += size;
    start = i;
  }

  return { messages: messages.slice(start), omitted: start };
}
