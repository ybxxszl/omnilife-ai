import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  validateInitialPassword,
  validateInitialUsername,
  validateLoginPassword,
  validateLoginUsername,
} from '../../src/auth/input';

test('用户名：去首尾空白后 1–64 字符且无控制字符', () => {
  assert.equal(validateInitialUsername('  admin  '), 'admin');
  assert.equal(validateInitialUsername('a'), 'a');
  assert.equal(validateInitialUsername('a'.repeat(64)), 'a'.repeat(64));
  assert.equal(validateInitialUsername('a'.repeat(65)), null);
  assert.equal(validateInitialUsername('   '), null);
  assert.equal(validateInitialUsername('ad\u0000min'), null);
  assert.equal(validateInitialUsername('ad\nmin'), null);
  assert.equal(validateInitialUsername(123), null);
  assert.equal(validateInitialUsername(undefined), null);
});

test('登录用户名复用初始化规则', () => {
  assert.equal(validateLoginUsername(' admin '), 'admin');
  assert.equal(validateLoginUsername(''), null);
});

test('初始化密码：8–128 字符且不得全空白', () => {
  assert.equal(validateInitialPassword('12345678'), '12345678');
  assert.equal(validateInitialPassword('x'.repeat(128)), 'x'.repeat(128));
  assert.equal(validateInitialPassword('1234567'), null);
  assert.equal(validateInitialPassword('x'.repeat(129)), null);
  assert.equal(validateInitialPassword('        '), null);
  assert.equal(validateInitialPassword(12345678), null);
});

test('登录密码：1–128 字符且非空（不强制初始化下限）', () => {
  assert.equal(validateLoginPassword('a'), 'a');
  assert.equal(validateLoginPassword('x'.repeat(128)), 'x'.repeat(128));
  assert.equal(validateLoginPassword(''), null);
  assert.equal(validateLoginPassword('x'.repeat(129)), null);
  assert.equal(validateLoginPassword(null), null);
});
