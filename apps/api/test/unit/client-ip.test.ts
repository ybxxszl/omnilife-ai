import assert from 'node:assert/strict';
import { test } from 'node:test';

import { resolveClientIp } from '../../src/auth/client-ip';
import { AppRequest } from '../../src/types';

function req(remoteAddress: string, headers: Record<string, string> = {}): AppRequest {
  return { method: 'POST', headers, socket: { remoteAddress } };
}

test('TRUST_PROXY=false 只取直连地址（IPv4 映射地址归一化）', () => {
  assert.equal(resolveClientIp(req('::ffff:127.0.0.1'), false), '127.0.0.1');
  assert.equal(resolveClientIp(req('10.0.0.5', { 'x-forwarded-for': '1.1.1.1' }), false), '10.0.0.5');
});

test('TRUST_PROXY=true 取 X-Forwarded-For 最右项', () => {
  assert.equal(
    resolveClientIp(req('10.0.0.5', { 'x-forwarded-for': '1.1.1.1, 2.2.2.2, 3.3.3.3' }), true),
    '3.3.3.3',
  );
});

test('TRUST_PROXY=true 时 XFF 缺失、为空或最右项非法则回退直连地址', () => {
  assert.equal(resolveClientIp(req('10.0.0.5'), true), '10.0.0.5');
  assert.equal(resolveClientIp(req('10.0.0.5', { 'x-forwarded-for': '  ' }), true), '10.0.0.5');
  assert.equal(resolveClientIp(req('10.0.0.5', { 'x-forwarded-for': '1.1.1.1, not-an-ip' }), true), '10.0.0.5');
});
