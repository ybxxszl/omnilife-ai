import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  API_KEY_MAX_LENGTH,
  BASE_URL_MAX_LENGTH,
  MODEL_NAME_MAX_LENGTH,
  ModelSettingsError,
  parseModelSettings,
  validateApiKey,
  validateBaseUrl,
  validateModelName,
} from '../../src/chat/model-settings';

const validEnv = {
  MODEL_BASE_URL: 'https://api.example.com/v1/',
  MODEL_API_KEY: 'sk-unit-secret',
  MODEL_NAME: 'qwen2.5:7b',
} as NodeJS.ProcessEnv;

test('validateBaseUrl：仅接受 http(s) 绝对地址，可带路径前缀并去末尾斜杠，禁查询/hash/凭据/空白/超长', () => {
  assert.equal(validateBaseUrl('https://api.example.com/v1/'), 'https://api.example.com/v1');
  assert.equal(validateBaseUrl(' http://127.0.0.1:11434/// '), 'http://127.0.0.1:11434');
  assert.equal(validateBaseUrl('https://api.example.com/a/b//'), 'https://api.example.com/a/b');
  assert.equal(validateBaseUrl('ftp://api.example.com'), null);
  assert.equal(validateBaseUrl('api.example.com'), null);
  assert.equal(validateBaseUrl('https://api.example.com/v1?x=1'), null);
  assert.equal(validateBaseUrl('https://api.example.com/v1#frag'), null);
  assert.equal(validateBaseUrl('https://user:pass@api.example.com/v1'), null);
  assert.equal(validateBaseUrl('https://api.example.com/v 1'), null);
  assert.equal(validateBaseUrl('https://api.example.com/\u0007'), null);
  assert.equal(validateBaseUrl(''), null);
  assert.equal(validateBaseUrl(undefined), null);
  assert.equal(validateBaseUrl(`https://example.com/${'a'.repeat(BASE_URL_MAX_LENGTH)}`), null);
});

test('validateApiKey：去首尾空白后 1–512 字符，禁内部空白与控制符', () => {
  assert.equal(validateApiKey('  sk-abc  '), 'sk-abc');
  assert.equal(validateApiKey('sk-abc\r\n'), 'sk-abc');
  assert.equal(validateApiKey(''), null);
  assert.equal(validateApiKey('   '), null);
  assert.equal(validateApiKey('sk-abc\r123'), null);
  assert.equal(validateApiKey('sk-bad key'), null);
  assert.equal(validateApiKey('sk-\u0001x'), null);
  assert.equal(validateApiKey('k'.repeat(API_KEY_MAX_LENGTH)), 'k'.repeat(API_KEY_MAX_LENGTH));
  assert.equal(validateApiKey('k'.repeat(API_KEY_MAX_LENGTH + 1)), null);
});

test('validateModelName：去首尾空白后 1–128 字符，禁控制符', () => {
  assert.equal(validateModelName('  gpt-4o-mini '), 'gpt-4o-mini');
  assert.equal(validateModelName(''), null);
  assert.equal(validateModelName('a\u0000b'), null);
  assert.equal(validateModelName('m'.repeat(MODEL_NAME_MAX_LENGTH + 1)), null);
});

test('parseModelSettings：三项全空返回 null；齐全返回规范化值（无备用时 fallback 为 null）', () => {
  assert.equal(parseModelSettings({} as NodeJS.ProcessEnv), null);
  assert.equal(parseModelSettings({ MODEL_BASE_URL: '  ', MODEL_API_KEY: '', MODEL_NAME: undefined } as NodeJS.ProcessEnv), null);
  assert.deepEqual(parseModelSettings(validEnv), {
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-unit-secret',
    model: 'qwen2.5:7b',
    fallback: null,
  });
});

test('parseModelSettings：部分缺失按 BASE_URL→API_KEY→NAME 顺序报第一个缺失变量且不回显；缺失优先于格式非法', () => {
  assert.throws(
    () => parseModelSettings({ MODEL_API_KEY: 'sk-leak-me', MODEL_NAME: 'm' } as NodeJS.ProcessEnv),
    (error: unknown) => error instanceof ModelSettingsError && /MODEL_BASE_URL 缺失/.test(error.message) && !error.message.includes('sk-leak-me'),
  );
  assert.throws(
    () => parseModelSettings({ MODEL_BASE_URL: 'https://api.example.com', MODEL_NAME: 'm' } as NodeJS.ProcessEnv),
    /MODEL_API_KEY 缺失/,
  );
  assert.throws(
    () => parseModelSettings({ MODEL_BASE_URL: 'https://api.example.com', MODEL_API_KEY: 'sk-x' } as NodeJS.ProcessEnv),
    /MODEL_NAME 缺失/,
  );
  assert.throws(
    () => parseModelSettings({ MODEL_BASE_URL: 'ftp://bad', MODEL_API_KEY: 'sk-x' } as NodeJS.ProcessEnv),
    /MODEL_NAME 缺失/,
  );
});

test('parseModelSettings：格式非法按 BASE_URL→API_KEY→NAME 顺序报第一个非法变量且不回显取值', () => {
  assert.throws(
    () => parseModelSettings({ ...validEnv, MODEL_BASE_URL: 'not-a-url', MODEL_API_KEY: 'bad key' } as NodeJS.ProcessEnv),
    (error: unknown) => error instanceof ModelSettingsError && /MODEL_BASE_URL 格式非法/.test(error.message),
  );
  assert.throws(
    () => parseModelSettings({ ...validEnv, MODEL_API_KEY: 'bad key secret' } as NodeJS.ProcessEnv),
    (error: unknown) => error instanceof ModelSettingsError && /MODEL_API_KEY 格式非法/.test(error.message) && !error.message.includes('bad key secret'),
  );
  assert.throws(
    () => parseModelSettings({ ...validEnv, MODEL_NAME: 'm'.repeat(MODEL_NAME_MAX_LENGTH + 1) } as NodeJS.ProcessEnv),
    /MODEL_NAME 格式非法/,
  );
});

test('parseModelSettings：备用模型三项全空为 null；齐全返回规范化备用配置；可独立于主模型取值', () => {
  const fallbackEnv = {
    ...validEnv,
    MODEL_FALLBACK_BASE_URL: ' http://127.0.0.1:11434/v1/// ',
    MODEL_FALLBACK_API_KEY: '  sk-fallback-secret  ',
    MODEL_FALLBACK_NAME: ' qwen2.5:3b ',
  } as NodeJS.ProcessEnv;
  assert.deepEqual(parseModelSettings(fallbackEnv), {
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-unit-secret',
    model: 'qwen2.5:7b',
    fallback: {
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiKey: 'sk-fallback-secret',
      model: 'qwen2.5:3b',
    },
  });
  // 备用三项全空白（含空串/空白）视为无备用
  const blankFallback = {
    ...validEnv,
    MODEL_FALLBACK_BASE_URL: '   ',
    MODEL_FALLBACK_API_KEY: '',
    MODEL_FALLBACK_NAME: undefined,
  } as NodeJS.ProcessEnv;
  assert.equal(parseModelSettings(blankFallback)?.fallback, null);
});

test('parseModelSettings：备用模型部分缺失或格式非法报备用变量名且不回显取值；主模型未配置时备用不能单独配置', () => {
  assert.throws(
    () => parseModelSettings({ ...validEnv, MODEL_FALLBACK_BASE_URL: 'http://127.0.0.1:11434/v1', MODEL_FALLBACK_NAME: 'm' } as NodeJS.ProcessEnv),
    (error: unknown) =>
      error instanceof ModelSettingsError &&
      /MODEL_FALLBACK_API_KEY 缺失/.test(error.message) &&
      /MODEL_FALLBACK_BASE_URL、MODEL_FALLBACK_API_KEY、MODEL_FALLBACK_NAME 必须同时配置/.test(error.message),
  );
  assert.throws(
    () => parseModelSettings({ ...validEnv, MODEL_FALLBACK_API_KEY: 'sk-fb-leak-1', MODEL_FALLBACK_NAME: 'm' } as NodeJS.ProcessEnv),
    (error: unknown) =>
      error instanceof ModelSettingsError &&
      /MODEL_FALLBACK_BASE_URL 缺失/.test(error.message) &&
      !error.message.includes('sk-fb-leak-1'),
  );
  assert.throws(
    () => parseModelSettings({ ...validEnv, MODEL_FALLBACK_BASE_URL: 'http://127.0.0.1:11434/v1', MODEL_FALLBACK_API_KEY: 'sk-fb-leak-2' } as NodeJS.ProcessEnv),
    (error: unknown) =>
      error instanceof ModelSettingsError &&
      /MODEL_FALLBACK_NAME 缺失/.test(error.message) &&
      !error.message.includes('sk-fb-leak-2'),
  );
  assert.throws(
    () => parseModelSettings({ ...validEnv, MODEL_FALLBACK_BASE_URL: 'ftp://bad', MODEL_FALLBACK_API_KEY: 'sk-fb', MODEL_FALLBACK_NAME: 'm' } as NodeJS.ProcessEnv),
    /MODEL_FALLBACK_BASE_URL 格式非法/,
  );
  assert.throws(
    () => parseModelSettings({ ...validEnv, MODEL_FALLBACK_BASE_URL: 'http://127.0.0.1:11434/v1', MODEL_FALLBACK_API_KEY: 'bad key', MODEL_FALLBACK_NAME: 'm' } as NodeJS.ProcessEnv),
    (error: unknown) =>
      error instanceof ModelSettingsError &&
      /MODEL_FALLBACK_API_KEY 格式非法/.test(error.message) &&
      !error.message.includes('bad key'),
  );
  assert.throws(
    () => parseModelSettings({ ...validEnv, MODEL_FALLBACK_BASE_URL: 'http://127.0.0.1:11434/v1', MODEL_FALLBACK_API_KEY: 'sk-fb', MODEL_FALLBACK_NAME: 'm'.repeat(MODEL_NAME_MAX_LENGTH + 1) } as NodeJS.ProcessEnv),
    /MODEL_FALLBACK_NAME 格式非法/,
  );
  // 主模型全空时配置备用：报「不能单独配置」且不回显备用取值
  assert.throws(
    () =>
      parseModelSettings({
        MODEL_FALLBACK_BASE_URL: 'http://127.0.0.1:11434/v1',
        MODEL_FALLBACK_API_KEY: 'sk-fb-alone-secret',
        MODEL_FALLBACK_NAME: 'qwen2.5:3b',
      } as NodeJS.ProcessEnv),
    (error: unknown) =>
      error instanceof ModelSettingsError &&
      /MODEL_FALLBACK_\* 不能单独配置/.test(error.message) &&
      !error.message.includes('sk-fb-alone-secret'),
  );
  // 主模型全空且备用三项全空仍为未配置
  assert.equal(parseModelSettings({ MODEL_FALLBACK_BASE_URL: '', MODEL_FALLBACK_API_KEY: '  ', MODEL_FALLBACK_NAME: undefined } as NodeJS.ProcessEnv), null);
});
