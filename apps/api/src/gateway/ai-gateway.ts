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
 * - completeWithTools：非流式工具调用（定时任务等无人值守场景，D-067）；复用 streamChatWithTools 的
 *   工具循环并聚合文本，不提供确认能力（只提供只读工具，写入/外部工具不进入工具清单）。
 * - `model` 可选覆盖（D-067）：仅覆盖主端点的模型名，Base URL/Key 与备用模型仍取环境变量配置。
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
  /** 任务级模型覆盖（D-067）：仅覆盖主端点模型名，不改变 Base URL/Key 与备用模型。 */
  model?: string;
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
  | { type: 'tool_result'; id: string; name: string; ok: boolean; summary: string; reason?: 'denied' | 'timeout' }
  | { type: 'tool_confirmation'; id: string; confirmationId: string; name: string; arguments: string };

export interface GatewayToolConfirmationDecision {
  approved: boolean;
  reason?: 'denied' | 'timeout';
}

export interface GatewayToolChatOptions {
  messages: UpstreamMessage[];
  tools: UpstreamToolSpec[];
  executeTool: (call: GatewayToolCall) => Promise<GatewayToolExecutionOutcome>;
  /** 写入工具判定（D-059）：返回 true 时先创建确认记录、产出 tool_confirmation 并等待用户决定。 */
  shouldConfirm?: (call: GatewayToolCall) => boolean;
  createConfirmation?: (call: GatewayToolCall) => Promise<{ confirmationId: string }>;
  waitForConfirmation?: (confirmationId: string, call: GatewayToolCall) => Promise<GatewayToolConfirmationDecision>;
  signal?: AbortSignal;
  maxRounds?: number;
  firstByteTimeoutMs?: number;
  idleTimeoutMs?: number;
  /** 任务级模型覆盖（D-067）：仅覆盖主端点模型名。 */
  model?: string;
}

export interface GatewayToolCompleteOptions {
  messages: UpstreamMessage[];
  tools: UpstreamToolSpec[];
  executeTool: (call: GatewayToolCall) => Promise<GatewayToolExecutionOutcome>;
  signal?: AbortSignal;
  maxRounds?: number;
  model?: string;
}

export interface GatewayToolCompleteResult {
  text: string;
  toolCalls: Array<{ id: string; name: string; ok: boolean; summary: string }>;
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
   * 带工具调用循环的流式对话（D-058 / D-059）：
   * 每轮调用上游并把文本增量与工具调用事件依次产出；模型返回 tool_calls 时逐个执行工具、
   * 产出 tool_call / tool_result 事件，并把 assistant(tool_calls) 与 role=tool 结果追加到下一轮消息。
   * 写入工具（shouldConfirm 返回 true）先创建确认记录并产出 tool_confirmation 等待决定：
   * 允许后才产出 tool_call 并执行；拒绝/超时不产出 tool_call、不执行，仅产出 tool_result(ok=false, reason)
   * 并以 role=tool 告知模型继续生成。确认开始即视为已产出（此后不回退备用模型）。
   * 最多 maxRounds 轮（默认 5）；超限抛 UpstreamError（调用方保留已生成文本）。
   */
  async *streamChatWithTools(options: GatewayToolChatOptions): AsyncGenerator<GatewayToolChatEvent, void, void> {
    const settings = this.config.modelSettings;
    if (!settings) throw modelNotConfigured();
    const endpoints = settings.fallback ? [settings, settings.fallback] : [settings];
    const maxRounds = options.maxRounds ?? DEFAULT_MAX_TOOL_ROUNDS;

    let lastError: UpstreamError | null = null;
    for (let index = 0; index < endpoints.length; index += 1) {
      const endpoint = endpoints[index];
      const modelName = index === 0 && options.model ? options.model : endpoint.model;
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
            model: modelName,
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
            // 确认等待与工具执行均计入「已产出」：此后上游失败不回退，避免重复确认或重复写入（D-059）
            produced = true;
            const name = call.function.name;
            const args = call.function.arguments;
            const toolCall: GatewayToolCall = { id: call.id, name, arguments: args };
            if (options.shouldConfirm?.(toolCall)) {
              if (!options.createConfirmation || !options.waitForConfirmation) {
                throw new UpstreamError('工具确认服务不可用');
              }
              const { confirmationId } = await options.createConfirmation(toolCall);
              if (options.signal?.aborted) throw new ChatAbortedError();
              yield { type: 'tool_confirmation', id: call.id, confirmationId, name, arguments: args };
              const decision = await options.waitForConfirmation(confirmationId, toolCall);
              if (options.signal?.aborted) throw new ChatAbortedError();
              if (!decision.approved) {
                const reason = decision.reason ?? 'denied';
                const summary = reason === 'timeout' ? '确认超时' : '用户拒绝';
                // 拒绝/超时不产出 tool_call、不执行工具，仅以工具结果告知模型继续生成
                yield { type: 'tool_result', id: call.id, name, ok: false, summary, reason };
                const refusal =
                  reason === 'timeout'
                    ? `工具 ${name} 的用户确认已超时，未执行。请向用户说明未执行，不要重复调用该工具。`
                    : `用户拒绝执行工具 ${name}，未执行。请勿再次调用该工具，直接向用户说明未执行。`;
                messages.push({ role: 'tool', tool_call_id: call.id, content: refusal });
                continue;
              }
            }
            yield { type: 'tool_call', id: call.id, name, arguments: args };
            const outcome = await options.executeTool(toolCall);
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
    for (let index = 0; index < endpoints.length; index += 1) {
      const endpoint = endpoints[index];
      try {
        return await completeChatCompletion({
          baseUrl: endpoint.baseUrl,
          apiKey: endpoint.apiKey,
          model: index === 0 && options.model ? options.model : endpoint.model,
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

  /**
   * 非流式工具调用（D-067）：复用 streamChatWithTools 的工具循环并聚合文本；
   * 不提供确认能力（调用方只应传入只读工具，写入/外部工具不进入工具清单）。
   */
  async completeWithTools(options: GatewayToolCompleteOptions): Promise<GatewayToolCompleteResult> {
    let text = '';
    const toolCalls: GatewayToolCompleteResult['toolCalls'] = [];
    for await (const event of this.streamChatWithTools({
      messages: options.messages,
      tools: options.tools,
      executeTool: options.executeTool,
      shouldConfirm: () => false,
      maxRounds: options.maxRounds,
      signal: options.signal,
      model: options.model,
    })) {
      if (event.type === 'text') {
        text += event.text;
      } else if (event.type === 'tool_call') {
        toolCalls.push({ id: event.id, name: event.name, ok: true, summary: '已执行' });
      } else if (event.type === 'tool_result') {
        const existing = toolCalls.find((item) => item.id === event.id);
        if (existing) {
          existing.ok = event.ok;
          existing.summary = event.summary;
        } else {
          toolCalls.push({ id: event.id, name: event.name, ok: event.ok, summary: event.summary });
        }
      }
    }
    return { text, toolCalls };
  }
}
