import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createPasswordHasher } from '../../src/auth/password';

test('密码哈希为 argon2id，校验正确/错误密码', async () => {
  const hasher = createPasswordHasher();
  const hash = await hasher.hash('correct horse battery');
  assert.match(hash, /^\$argon2id\$/);
  assert.equal(await hasher.verify(hash, 'correct horse battery'), true);
  assert.equal(await hasher.verify(hash, 'wrong password'), false);
});

test('同一密码两次哈希结果不同（随机盐），且不包含明文', async () => {
  const hasher = createPasswordHasher();
  const a = await hasher.hash('password-123');
  const b = await hasher.hash('password-123');
  assert.notEqual(a, b);
  assert.equal(a.includes('password-123'), false);
});

test('非法哈希格式校验返回 false 而不抛错', async () => {
  const hasher = createPasswordHasher();
  assert.equal(await hasher.verify('not-a-hash', 'whatever'), false);
});
