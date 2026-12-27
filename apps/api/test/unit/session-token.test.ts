import assert from 'node:assert/strict';
import { test } from 'node:test';

import { generateSessionToken, hashSessionToken } from '../../src/auth/session-token';

test('令牌 ≥256bit 随机且为 base64url', () => {
  const token = generateSessionToken();
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(generateSessionToken(), token);
});

test('令牌哈希为 SHA-256 十六进制且确定性', () => {
  const token = 'fixed-token';
  const hash = hashSessionToken(token);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hashSessionToken(token), hash);
  assert.notEqual(hash, token);
});
