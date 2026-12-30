import { SseEvent, SseParser } from '@omnilife/shared';

/**
 * OpenAI 兼容上游客户端（D-005 / D-023 / D-028 / D-053；配置来自环境变量 D-031）：
 * - 流式对话：POST {baseUrl}/chat/completions，stream: true，解析 SSE 的 choices[0].delta.content；
 * - 非流式补全：POST {baseUrl}/chat/completions，stream: false，解析 choices[0].message.content；
 * 错误信息只含 HTTP 状态或通用描述，不回显 API Key 与上游原始响应体。
 */

export type ChatRole = 'system' | 'user' | 'assistant';

export interface UpstreamMessage {
  role: ChatRole;
  content: string;
}

export const DEFAULT_FIRST_BYTE_TIMEOUT_MS = 30_000;
export const DEFAULT_IDLE_TIMEOUT_MS = 60_000;
export const DEFAULT_COMPLETE_TIMEOUT_MS = 30_000;
export class UpstreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpstreamError';
  }
}

/** 调用方（客户端）主动中止生成：不算上游错误，不发送 error 事件。 */
export class ChatAbortedError extends Error {
  constructor() {
    super('生成已中止');
    this.name = 'ChatAbortedError';
  }
}

export function chatCompletionsUrl(baseUrl: string): string {
  return `${baseUrl}/chat/completions`;
}

export interface StreamChatOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: UpstreamMessage[];
  signal?: AbortSignal;
  firstByteTimeoutMs?: number;
  idleTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const DONE = Symbol('done');

function abortReasonToError(reason: 'user' | 'first' | 'idle' | null): Error {
  if (reason === 'user') return new ChatAbortedError();
  if (reason === 'first' || reason === 'idle') return new UpstreamError('模型服务响应超时');
  return new UpstreamError('无法连接模型服务');
}

function readErrorToError(reason: 'user' | 'first' | 'idle' | null): Error {
  if (reason === 'user') return new ChatAbortedError();
  if (reason === 'first' || reason === 'idle') return new UpstreamError('模型服务响应超时');
  return new UpstreamError('模型服务连接中断');
}

function extractDeltaText(event: SseEvent): string | null | typeof DONE {
  if (event.event === 'error') throw new UpstreamError('模型服务返回错误');
  const data = event.data.trim();
  if (data === '') return null;
  if (data === '[DONE]') return DONE;
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    throw new UpstreamError('模型服务返回的流式数据无法解析');
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const record = parsed as { error?: unknown; choices?: unknown };
  if (record.error) throw new UpstreamError('模型服务返回错误');
  if (!Array.isArray(record.choices) || record.choices.length === 0) return null;
  const first = record.choices[0] as { delta?: { content?: unknown } } | null;
  const content = first?.delta?.content;
  if (typeof content === 'string' && content.length > 0) return content;
  return null;
}

/** 流式生成：逐段产出 assistant 文本；上游失败/超时抛 UpstreamError，调用方中止抛 ChatAbortedError。 */
export async function* streamChatCompletion(options: StreamChatOptions): AsyncGenerator<string, void, void> {
  const firstByteTimeoutMs = options.firstByteTimeoutMs ?? DEFAULT_FIRST_BYTE_TIMEOUT_MS;
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;

  const controller = new AbortController();
  let abortReason: 'user' | 'first' | 'idle' | null = null;
  const abortWith = (reason: 'user' | 'first' | 'idle') => {
    if (abortReason === null) abortReason = reason;
    controller.abort();
  };
  const onUserAbort = () => abortWith('user');
  if (options.signal?.aborted) abortWith('user');
  else options.signal?.addEventListener('abort', onUserAbort, { once: true });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const armTimer = (ms: number, reason: 'first' | 'idle') => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => abortWith(reason), ms);
  };

  try {
    armTimer(firstByteTimeoutMs, 'first');
    let res: Response;
    try {
      res = await fetchImpl(chatCompletionsUrl(options.baseUrl), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
          authorization: `Bearer ${options.apiKey}`,
        },
        body: JSON.stringify({ model: options.model, messages: options.messages, stream: true }),
        signal: controller.signal,
      });
    } catch {
      throw abortReasonToError(abortReason);
    }

    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new UpstreamError(`模型服务返回错误（HTTP ${res.status}）`);
    }
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().includes('text/event-stream')) {
      await res.body?.cancel().catch(() => undefined);
      throw new UpstreamError('模型服务未返回流式响应');
    }
    if (!res.body) throw new UpstreamError('模型服务响应为空');

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    const parser = new SseParser();
    let done = false;
    try {
      while (!done) {
        armTimer(idleTimeoutMs, 'idle');
        let chunk: Awaited<ReturnType<typeof reader.read>>;
        try {
          chunk = await reader.read();
        } catch {
          throw readErrorToError(abortReason);
        }
        if (chunk.done) break;
        for (const event of parser.push(decoder.decode(chunk.value, { stream: true }))) {
          const text = extractDeltaText(event);
          if (text === DONE) {
            done = true;
            break;
          }
          if (text !== null) yield text;
        }
      }
      if (!done) {
        for (const event of [...parser.push(decoder.decode()), ...parser.end()]) {
          const text = extractDeltaText(event);
          if (text === DONE) break;
          if (text !== null) yield text;
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  } finally {
    if (timer) clearTimeout(timer);
    options.signal?.removeEventListener('abort', onUserAbort);
  }
}

export interface CompleteChatOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: UpstreamMessage[];
  signal?: AbortSignal;
  timeoutMs?: number;
  maxTokens?: number;
  temperature?: number;
  fetchImpl?: typeof fetch;
}

/**
 * 非流式补全（D-053）：供记忆提炼、摘要、标题等内部任务使用。
 * 总超时默认 30 秒；客户端中止抛 ChatAbortedError；失败只抛脱敏的 UpstreamError。
 */
export async function completeChatCompletion(options: CompleteChatOptions): Promise<string> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_COMPLETE_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;

  const controller = new AbortController();
  let abortReason: 'user' | 'timeout' | null = null;
  const abortWith = (reason: 'user' | 'timeout'): void => {
    if (abortReason === null) abortReason = reason;
    controller.abort();
  };
  const onUserAbort = () => abortWith('user');
  if (options.signal?.aborted) abortWith('user');
  else options.signal?.addEventListener('abort', onUserAbort, { once: true });
  const timer = setTimeout(() => abortWith('timeout'), timeoutMs);

  try {
    const body: Record<string, unknown> = {
      model: options.model,
      messages: options.messages,
      stream: false,
    };
    if (options.maxTokens !== undefined) body.max_tokens = options.maxTokens;
    if (options.temperature !== undefined) body.temperature = options.temperature;

    let res: Response;
    try {
      res = await fetchImpl(chatCompletionsUrl(options.baseUrl), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: `Bearer ${options.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch {
      if (abortReason === 'user') throw new ChatAbortedError();
      if (abortReason === 'timeout') throw new UpstreamError('模型服务响应超时');
      throw new UpstreamError('无法连接模型服务');
    }

    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new UpstreamError(`模型服务返回错误（HTTP ${res.status}）`);
    }

    let raw: string;
    try {
      raw = await res.text();
    } catch {
      if (abortReason === 'user') throw new ChatAbortedError();
      if (abortReason === 'timeout') throw new UpstreamError('模型服务响应超时');
      throw new UpstreamError('模型服务连接中断');
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new UpstreamError('模型服务返回的数据无法解析');
    }
    if (typeof parsed !== 'object' || parsed === null) {
      throw new UpstreamError('模型服务返回的数据无法解析');
    }
    const record = parsed as { error?: unknown; choices?: unknown };
    if (record.error) throw new UpstreamError('模型服务返回错误');
    if (!Array.isArray(record.choices) || record.choices.length === 0) {
      throw new UpstreamError('模型服务未返回内容');
    }
    const first = record.choices[0] as { message?: { content?: unknown } } | null;
    const content = first?.message?.content;
    if (typeof content !== 'string' || content.trim().length === 0) {
      throw new UpstreamError('模型服务未返回内容');
    }
    return content.trim();
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onUserAbort);
  }
}
