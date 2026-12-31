import { SseEvent, SseParser } from '@omnilife/shared';

/**
 * OpenAI 兼容上游客户端（D-005 / D-023 / D-028 / D-053 / D-058；配置来自环境变量 D-031）：
 * - 流式对话：POST {baseUrl}/chat/completions，stream: true，解析 SSE 的 choices[0].delta.content；
 *   携带 tools 时同时解析 choices[0].delta.tool_calls（按 index 累积 id/name/arguments 增量），流结束后产出 tool_calls 事件；
 * - 非流式补全：POST {baseUrl}/chat/completions，stream: false，解析 choices[0].message.content；
 * 错误信息只含 HTTP 状态或通用描述，不回显 API Key 与上游原始响应体。
 */

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export interface UpstreamToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface UpstreamToolSpec {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, { type: string; description: string }>;
      required: string[];
      additionalProperties: boolean;
    };
  };
}

export interface UpstreamMessage {
  role: ChatRole;
  content: string | null;
  tool_calls?: UpstreamToolCall[];
  tool_call_id?: string;
}

/** 流式事件：文本增量或本轮工具调用（模型返回 tool_calls 时在流结束后产出一次）。 */
export type UpstreamStreamEvent =
  | { type: 'text'; text: string }
  | { type: 'tool_calls'; calls: UpstreamToolCall[] };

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
  /** 可用工具清单（D-058）：未提供或为空时请求体不带 tools 字段。 */
  tools?: UpstreamToolSpec[];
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

interface RawToolCallDelta {
  index: number;
  id?: string;
  name?: string;
  arguments?: string;
}

interface ExtractedStreamDelta {
  text: string | null;
  toolDeltas: RawToolCallDelta[];
}

function extractStreamDelta(event: SseEvent): ExtractedStreamDelta | null | typeof DONE {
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
  const first = record.choices[0] as { delta?: { content?: unknown; tool_calls?: unknown } } | null;
  const delta = first?.delta;
  if (typeof delta !== 'object' || delta === null) return null;

  const toolDeltas: RawToolCallDelta[] = [];
  if (Array.isArray(delta.tool_calls)) {
    for (const item of delta.tool_calls) {
      if (typeof item !== 'object' || item === null) continue;
      const raw = item as { index?: unknown; id?: unknown; function?: unknown };
      const index =
        typeof raw.index === 'number' && Number.isInteger(raw.index) && raw.index >= 0
          ? raw.index
          : toolDeltas.length;
      const fn =
        typeof raw.function === 'object' && raw.function !== null
          ? (raw.function as { name?: unknown; arguments?: unknown })
          : {};
      toolDeltas.push({
        index,
        id: typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : undefined,
        name: typeof fn.name === 'string' && fn.name.length > 0 ? fn.name : undefined,
        arguments: typeof fn.arguments === 'string' && fn.arguments.length > 0 ? fn.arguments : undefined,
      });
    }
  }

  const content = delta.content;
  const text = typeof content === 'string' && content.length > 0 ? content : null;
  if (text === null && toolDeltas.length === 0) return null;
  return { text, toolDeltas };
}

/** 底层流式解析：按到达顺序产出文本增量；流结束后如累积到工具调用则产出一次 tool_calls 事件。 */
async function* streamChatEvents(options: StreamChatOptions): AsyncGenerator<UpstreamStreamEvent, void, void> {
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

  const toolCalls = new Map<number, { id: string; name: string; arguments: string }>();
  const applyToolDeltas = (deltas: RawToolCallDelta[]): void => {
    for (const delta of deltas) {
      const acc = toolCalls.get(delta.index) ?? { id: '', name: '', arguments: '' };
      if (delta.id) acc.id = delta.id;
      if (delta.name) acc.name += delta.name;
      if (delta.arguments) acc.arguments += delta.arguments;
      toolCalls.set(delta.index, acc);
    }
  };
  const buildToolCalls = (): UpstreamToolCall[] =>
    [...toolCalls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([index, acc]) => ({
        id: acc.id || `call_${index}`,
        type: 'function' as const,
        function: { name: acc.name, arguments: acc.arguments },
      }));

  try {
    armTimer(firstByteTimeoutMs, 'first');
    const requestBody: Record<string, unknown> = {
      model: options.model,
      messages: options.messages,
      stream: true,
    };
    if (options.tools && options.tools.length > 0) requestBody.tools = options.tools;
    let res: Response;
    try {
      res = await fetchImpl(chatCompletionsUrl(options.baseUrl), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
          authorization: `Bearer ${options.apiKey}`,
        },
        body: JSON.stringify(requestBody),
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
    const handleEvent = (event: SseEvent): UpstreamStreamEvent | typeof DONE | null => {
      const extracted = extractStreamDelta(event);
      if (extracted === DONE) return DONE;
      if (extracted === null) return null;
      if (extracted.toolDeltas.length > 0) applyToolDeltas(extracted.toolDeltas);
      if (extracted.text !== null) return { type: 'text', text: extracted.text };
      return null;
    };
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
          const out = handleEvent(event);
          if (out === DONE) {
            done = true;
            break;
          }
          if (out !== null) yield out;
        }
      }
      if (!done) {
        for (const event of [...parser.push(decoder.decode()), ...parser.end()]) {
          const out = handleEvent(event);
          if (out === DONE) break;
          if (out !== null) yield out;
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }

    if (toolCalls.size > 0) yield { type: 'tool_calls', calls: buildToolCalls() };
  } finally {
    if (timer) clearTimeout(timer);
    options.signal?.removeEventListener('abort', onUserAbort);
  }
}

/** 流式生成：逐段产出 assistant 文本（忽略工具调用）；上游失败/超时抛 UpstreamError，调用方中止抛 ChatAbortedError。 */
export async function* streamChatCompletion(options: StreamChatOptions): AsyncGenerator<string, void, void> {
  for await (const event of streamChatEvents(options)) {
    if (event.type === 'text') yield event.text;
  }
}

/** 带工具的流式生成（D-058）：产出文本增量与流结束时的工具调用事件。 */
export async function* streamChatCompletionWithTools(
  options: StreamChatOptions,
): AsyncGenerator<UpstreamStreamEvent, void, void> {
  yield* streamChatEvents(options);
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
