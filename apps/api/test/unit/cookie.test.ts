import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseCookie, serializeClearSessionCookie, serializeSessionCookie } from '../../src/auth/cookie';

test('会话 Cookie 含 HttpOnly、SameSite=Lax、Path=/、Max-Age、不设 Domain', () => {
  const cookie = serializeSessionCookie('tok123', { secure: true, maxAgeSec: 604800 });
  assert.match(cookie, /^omnilife_session=tok123; Path=\/; HttpOnly; SameSite=Lax; Max-Age=604800; Secure$/);
  assert.doesNotMatch(cookie, /Domain=/);
});

test('COOKIE_SECURE=false 时不带 Secure', () => {
  const cookie = serializeSessionCookie('tok123', { secure: false, maxAgeSec: 604800 });
  assert.match(cookie, /^omnilife_session=tok123; Path=\/; HttpOnly; SameSite=Lax; Max-Age=604800$/);
});

test('清除 Cookie 与签发同名同属性，仅 Max-Age=0', () => {
  const clearSecure = serializeClearSessionCookie({ secure: true });
  assert.equal(clearSecure, 'omnilife_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure');
  const clearPlain = serializeClearSessionCookie({ secure: false });
  assert.equal(clearPlain, 'omnilife_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
});

test('parseCookie 解析、忽略其他 Cookie 与空值', () => {
  assert.equal(parseCookie('a=1; omnilife_session=abc.def; b=2', 'omnilife_session'), 'abc.def');
  assert.equal(parseCookie('other=1', 'omnilife_session'), null);
  assert.equal(parseCookie('omnilife_session=', 'omnilife_session'), null);
  assert.equal(parseCookie(undefined, 'omnilife_session'), null);
});
