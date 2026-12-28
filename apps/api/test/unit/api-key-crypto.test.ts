import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ApiKeyUnreadableError,
  decryptApiKey,
  encryptApiKey,
  maskApiKey,
} from '../../src/model-config/api-key-crypto';

const MASTER_KEY = Buffer.alloc(32, 7);
const OTHER_KEY = Buffer.alloc(32, 9);

test('加密后可解回原文，密文格式为 v1:<iv>:<tag>:<cipher> 且不含明文', () => {
  const plain = 'sk-test-1a2b3c4d5e6f7g8h9i0j';
  const payload = encryptApiKey(plain, MASTER_KEY);
  assert.equal(payload.startsWith('v1:'), true);
  assert.equal(payload.split(':').length, 4);
  assert.equal(payload.includes(plain), false);
  assert.equal(decryptApiKey(payload, MASTER_KEY), plain);
});

test('同一明文重复加密得到不同密文（随机 IV）', () => {
  const plain = 'sk-same-key-1234567890';
  const first = encryptApiKey(plain, MASTER_KEY);
  const second = encryptApiKey(plain, MASTER_KEY);
  assert.notEqual(first, second);
  assert.equal(decryptApiKey(first, MASTER_KEY), plain);
  assert.equal(decryptApiKey(second, MASTER_KEY), plain);
});

test('密文被篡改、格式异常或主密钥不匹配时按不可解密处理', () => {
  const payload = encryptApiKey('sk-tamper-me-1234567890', MASTER_KEY);
  const parts = payload.split(':');
  const cipher = Buffer.from(parts[3], 'base64');
  cipher[0] ^= 0xff;
  const tampered = [parts[0], parts[1], parts[2], cipher.toString('base64')].join(':');
  assert.throws(() => decryptApiKey(tampered, MASTER_KEY), ApiKeyUnreadableError);

  const badTag = [parts[0], parts[1], Buffer.alloc(16, 1).toString('base64'), parts[3]].join(':');
  assert.throws(() => decryptApiKey(badTag, MASTER_KEY), ApiKeyUnreadableError);

  assert.throws(() => decryptApiKey(payload, OTHER_KEY), ApiKeyUnreadableError);
  assert.throws(() => decryptApiKey('v2:a:b:c', MASTER_KEY), ApiKeyUnreadableError);
  assert.throws(() => decryptApiKey('not-a-payload', MASTER_KEY), ApiKeyUnreadableError);
  assert.throws(() => decryptApiKey('v1:AAAA:AAAA:AAAA', MASTER_KEY), ApiKeyUnreadableError);
});

test('掩码：长度 ≥ 8 显示后 4 位，短 Key 只显示掩码点', () => {
  assert.equal(maskApiKey('sk-abcdefgh1234'), '••••1234');
  assert.equal(maskApiKey('12345678'), '••••5678');
  assert.equal(maskApiKey('1234567'), '••••');
  assert.equal(maskApiKey('a'), '••••');
});
