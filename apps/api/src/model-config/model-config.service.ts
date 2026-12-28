import { Inject, Injectable } from '@nestjs/common';
import { ModelConfig } from '@prisma/client';

import { testChatCompletion, TestConnectionResult } from '../chat/upstream';
import { AppConfig } from '../config';
import { modelConfigUnreadable, modelNotConfigured, validationError } from '../errors';
import { PrismaService } from '../prisma.service';
import { APP_CONFIG } from '../tokens';
import { ApiKeyUnreadableError, decryptApiKey, encryptApiKey, maskApiKey } from './api-key-crypto';
import { validateApiKey, validateBaseUrl, validateModelName } from './input';

export interface ModelConfigView {
  baseUrl: string;
  model: string;
  apiKeyMasked: string;
  updatedAt: string;
}

export interface RuntimeModelConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
}

function toView(record: ModelConfig): ModelConfigView {
  return {
    baseUrl: record.baseUrl,
    model: record.model,
    apiKeyMasked: record.apiKeyMasked,
    updatedAt: record.updatedAt.toISOString(),
  };
}

@Injectable()
export class ModelConfigService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async getView(workspaceId: string): Promise<{ config: ModelConfigView | null }> {
    const record = await this.prisma.modelConfig.findUnique({ where: { workspaceId } });
    return { config: record ? toView(record) : null };
  }

  /** 保存/覆盖当前空间的模型配置（D-022）：apiKey 缺省时保留旧 Key；首次配置缺省则 400。 */
  async save(workspaceId: string, body: unknown): Promise<{ config: ModelConfigView }> {
    const payload = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
    const baseUrl = validateBaseUrl(payload.baseUrl);
    const model = validateModelName(payload.model);
    if (!baseUrl || !model) throw validationError();

    const existing = await this.prisma.modelConfig.findUnique({ where: { workspaceId } });
    let apiKey: string;
    // 仅「未传 apiKey」视为保留旧 Key；显式 null 按非法输入处理（400）
    if (payload.apiKey === undefined) {
      if (!existing) throw validationError();
      apiKey = this.decryptOrThrow(existing);
    } else {
      const valid = validateApiKey(payload.apiKey);
      if (!valid) throw validationError();
      apiKey = valid;
    }

    const apiKeyCipher = encryptApiKey(apiKey, this.config.modelKeyEncryptionKey);
    const apiKeyMasked = maskApiKey(apiKey);
    const record = await this.prisma.modelConfig.upsert({
      where: { workspaceId },
      create: { workspaceId, baseUrl, model, apiKeyCipher, apiKeyMasked },
      update: { baseUrl, model, apiKeyCipher, apiKeyMasked },
    });
    return { config: toView(record) };
  }

  async remove(workspaceId: string): Promise<void> {
    await this.prisma.modelConfig.deleteMany({ where: { workspaceId } });
  }

  /** 取运行期明文配置（仅内存中用于请求上游，不落日志、不回显）。 */
  async getRuntime(workspaceId: string): Promise<RuntimeModelConfig> {
    const record = await this.prisma.modelConfig.findUnique({ where: { workspaceId } });
    if (!record) throw modelNotConfigured();
    return { baseUrl: record.baseUrl, model: record.model, apiKey: this.decryptOrThrow(record) };
  }

  async testConnection(workspaceId: string): Promise<TestConnectionResult> {
    const runtime = await this.getRuntime(workspaceId);
    return testChatCompletion(runtime);
  }

  private decryptOrThrow(record: ModelConfig): string {
    try {
      return decryptApiKey(record.apiKeyCipher, this.config.modelKeyEncryptionKey);
    } catch (error) {
      if (error instanceof ApiKeyUnreadableError) throw modelConfigUnreadable();
      throw error;
    }
  }
}
