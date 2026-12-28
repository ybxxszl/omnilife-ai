import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  BASE_URL_MAX_LENGTH,
  API_KEY_MAX_LENGTH,
  MODEL_NAME_MAX_LENGTH,
  validateApiKey,
  validateBaseUrl,
  validateModelName,
} from '../../src/model-config/input';

test('Base URL：去首尾空白、去末尾斜杠，保留路径前缀并规范化为 origin + path', () => {
  assert.equal(validateBaseUrl('https://api.example.com'), 'https://api.example.com');
  assert.equal(validateBaseUrl('https://api.example.com/'), 'https://api.example.com');
  assert.equal(validateBaseUrl('https://api.example.com/v1/'), 'https://api.example.com/v1');
  assert.equal(validateBaseUrl('  http://127.0.0.1:8080/openai///  '), 'http://127.0.0.1:8080/openai');
  assert.equal(validateBaseUrl('HTTPS://API.Example.com:443/v1'), 'https://api.example.com/v1');
});

test('Base URL：非 http(s)、含凭据/查询/hash、空白、控制字符或超长时拒绝', () => {
  for (const value of [
    undefined,
    123,
    '',
    '   ',
    'ftp://example.com',
    'not-a-url',
    'https://user:pass@example.com',
    'https://example.com/v1?x=1',
    'https://example.com/#frag',
    'https://example.com/v1 f',
    'https://example.com/\u0000',
    `https://example.com/${'a'.repeat(BASE_URL_MAX_LENGTH)}`,
  ]) {
    assert.equal(validateBaseUrl(value), null, `应拒绝：${String(value).slice(0, 40)}`);
  }
});

test('API Key：去首尾空白后 1–512 字符，拒绝内部空白、换行与控制字符', () => {
  assert.equal(validateApiKey('  sk-abc123  '), 'sk-abc123');
  assert.equal(validateApiKey('sk-abc123\r\n'), 'sk-abc123');
  assert.equal(validateApiKey('a'.repeat(API_KEY_MAX_LENGTH)), 'a'.repeat(API_KEY_MAX_LENGTH));
  for (const value of [
    undefined,
    null,
    '',
    '   ',
    'sk-abc 123',
    'sk-abc\n123',
    'sk-abc\r123',
    'sk-abc\u0001',
    'sk-abc\u0000',
    'a'.repeat(API_KEY_MAX_LENGTH + 1),
  ]) {
    assert.equal(validateApiKey(value), null, `应拒绝：${JSON.stringify(value)?.slice(0, 40)}`);
  }
});

test('模型名：去首尾空白后 1–128 字符，允许中文与冒号', () => {
  assert.equal(validateModelName('  gpt-4o-mini  '), 'gpt-4o-mini');
  assert.equal(validateModelName('qwen:7b-chat'), 'qwen:7b-chat');
  assert.equal(validateModelName('深度求索-chat'), '深度求索-chat');
  assert.equal(validateModelName('m'.repeat(MODEL_NAME_MAX_LENGTH)), 'm'.repeat(MODEL_NAME_MAX_LENGTH));
  for (const value of [undefined, '', '   ', 'm'.repeat(MODEL_NAME_MAX_LENGTH + 1), 'mo\ndel', 'mo\u007fdel']) {
    assert.equal(validateModelName(value), null, `应拒绝：${JSON.stringify(value)?.slice(0, 40)}`);
  }
});
