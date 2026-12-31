import { Inject, Injectable } from '@nestjs/common';

import { AppConfig } from '../config';
import { modelNotConfigured } from '../errors';
import { APP_CONFIG } from '../tokens';
import {
  ChatAbortedError,
  UpstreamError,
  UpstreamMessage,
  UpstreamToolCall,
  UpstreamToolSpec,
  completeChatCompletion,
  streamChatCompletion,
  streamChatCompletionWithTools,
} from '../chat/upstream';

/**
 * AI 网关（D-053 / D-058）：内部唯一的模型调用入口，统一处理模型配置解析、主备回退与错误脱敏。
 * - streamChat：流式对话；主模型在产出首段增量前失败且配置了备用模型时回退备用一次；
 *   已产出增量后不回退（避免重复输出）；调用方中止（ChatAbortedError）不回退。
 * - streamChatWithTools：带工具调用循环的流式对话（最多 5 轮）；模型返回 tool_calls 时经 executeTool 执行
 *   并以 role=tool 回传后继续生成；主备回退仅在首轮尚无任何输出与工具执行前生效。
 * - complete：非流式补全（记忆提炼、摘要等内部任务）；主模型失败且配置了备用模型时回退一次。
 * 未配置模型抛 MODEL_NOT_CONFIGURED；两套模型都失败抛最后的 UpstreamError（信息已脱敏）。
 */

export interface GatewayStreamChatOptions {
  messages: UpstreamMessage[];
  signal?: AbortSignal;
  firstByteTimeoutMs?: number;
  idleTimeoutMs?: number;
}

export interface GatewayCompleteOptions {
  messages: UpstreamMessage[];
  signal?: AbortSignal;
  timeoutMs?: number;
  maxTokens?: number;
  temperature?: number;
}

export interface GatewayToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface GatewayToolExecutionOutcome {
  ok: boolean;
  summary: string;
  /** 回传给模型的工具结果文本（由执行器负责截断与脱敏）。 */
  content: string;
}

export type GatewayToolChatEvent =
  | { type: 'text'; text: string }
  | { type: 'tool_call'; id: string; name: string; arguments: string }
  | { type: 'tool_result'; id: string; name: string; ok: boolean; summary: string };

export interface GatewayToolChatOptions {
  messages: UpstreamMessage[];
  tools: UpstreamToolSpec[];
  executeTool: (call: GatewayToolCall) => Promise<GatewayToolExecutionOutcome>;
  signal?: AbortSignal;
  maxRounds?: number;
  firstByteTimeoutMs?: number;
  idleTimeoutMs?: number;
}

export const DEFAULT_MAX_TOOL_ROUNDS = 5;

@Injectable()
export class AiGateway {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  /** 是否已配置主模型（只返回布尔值，不暴露配置内容）。 */
  isConfigured(): boolean {
    return this.config.modelSettings !== null;
  }

  async *streamChat(options: GatewayStreamChatOptions): AsyncGenerator<string, void, void> {
    const settings = this.config.modelSettings;
    if (!settings) throw modelNotConfigured();
    const endpoints = settings.fallback ? [settings, settings.fallback] : [settings];

    let lastError: UpstreamError | null = null;
    for (const endpoint of endpoints) {
      let yielded = false;
      try {
        for await (const delta of streamChatCompletion({
          baseUrl: endpoint.baseUrl,
          apiKey: endpoint.apiKey,
          model: endpoint.model,
          messages: options.messages,
          signal: options.signal,
          firstByteTimeoutMs: options.firstByteTimeoutMs,
          idleTimeoutMs: options.idleTimeoutMs,
        })) {
          yielded = true;
          yield delta;
        }
        return;
      } catch (error) {
        if (error instanceof ChatAbortedError) throw error;
        if (!(error instanceof UpstreamError)) throw error;
        lastError = error;
        // 已产出增量后不回退，避免把两段回复拼在一起；未产出且还有备用时继续尝试下一个
        if (yielded) throw error;
      }
    }
    throw lastError ?? new UpstreamError('模型服务调用失败');
  }

  /**
   * 带工具调用循环的流式对话（D-058）：
   * 每轮调用上游并把文本增量与工具调用事件依次产出；模型返回 tool_calls 时逐个执行工具、
   * 产出 tool_call / tool_result 事件，并把 assistant(tool_calls) 与 role=tool 结果追加到下一轮消息。
   * 最多 maxRounds 轮（默认 5）；超限抛 UpstreamError（调用方保留已生成文本）。
   */
  async *streamChatWithTools(options: GatewayToolChatOptions): AsyncGenerator<GatewayToolChatEvent, void, void> {
    const settings = this.config.modelSettings;
    if (!settings) throw modelNotConfigured();
    const endpoints = settings.fallback ? [settings, settings.fallback] : [settings];
    const maxRounds = options.maxRounds ?? DEFAULT_MAX_TOOL_ROUNDS;

    let lastError: UpstreamError | null = null;
    for (const endpoint of endpoints) {
      // 已产出任何文本或已执行工具后不回退，避免重复输出或重复执行工具
      let produced = false;
      try {
        const messages: UpstreamMessage[] = [...options.messages];
        for (let round = 1; round <= maxRounds; round += 1) {
          let roundText = '';
          let calls: UpstreamToolCall[] = [];
          for await (const event of streamChatCompletionWithTools({
            baseUrl: endpoint.baseUrl,
            apiKey: endpoint.apiKey,
            model: endpoint.model,
            messages,
            tools: options.tools,
            signal: options.signal,
            firstByteTimeoutMs: options.firstByteTimeoutMs,
            idleTimeoutMs: options.idleTimeoutMs,
          })) {
            if (event.type === 'text') {
              roundText += event.text;
              produced = true;
              yield { type: 'text', text: event.text };
            } else {
              calls = event.calls;
            }
          }
          if (calls.length === 0) return;
          if (round === maxRounds) throw new UpstreamError('工具调用轮次超过上限');

          messages.push({
            role: 'assistant',
            content: roundText.length > 0 ? roundText : null,
            tool_calls: calls,
          });
          for (const call of calls) {
            if (options.signal?.aborted) throw new ChatAbortedError();
            produced = true;
            const name = call.function.name;
            const args = call.function.arguments;
            yield { type: 'tool_call', id: call.id, name, arguments: args };
            const outcome = await options.executeTool({ id: call.id, name, arguments: args });
            if (options.signal?.aborted) throw new ChatAbortedError();
            yield { type: 'tool_result', id: call.id, name, ok: outcome.ok, summary: outcome.summary };
            messages.push({ role: 'tool', tool_call_id: call.id, content: outcome.content });
          }
        }
        throw new UpstreamError('工具调用轮次超过上限');
      } catch (error) {
        if (error instanceof ChatAbortedError) throw error;
        if (!(error instanceof UpstreamError)) throw error;
        lastError = error;
        if (produced) throw error;
      }
    }
    throw lastError ?? new UpstreamError('模型服务调用失败');
  }

  async complete(options: GatewayCompleteOptions): Promise<string> {
    const settings = this.config.modelSettings;
    if (!settings) throw modelNotConfigured();
    const endpoints = settings.fallback ? [settings, settings.fallback] : [settings];

    let lastError: UpstreamError | null = null;
    for (const endpoint of endpoints) {
      try {
        return await completeChatCompletion({
          baseUrl: endpoint.baseUrl,
          apiKey: endpoint.apiKey,
          model: endpoint.model,
          messages: options.messages,
          signal: options.signal,
          timeoutMs: options.timeoutMs,
          maxTokens: options.maxTokens,
          temperature: options.temperature,
        });
      } catch (error) {
        if (error instanceof ChatAbortedError) throw error;
        if (!(error instanceof UpstreamError)) throw error;
        lastError = error;
      }
    }
    throw lastError ?? new UpstreamError('模型服务调用失败');
  }
}
