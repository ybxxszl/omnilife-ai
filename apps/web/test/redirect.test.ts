import assert from 'node:assert/strict';
import { test } from 'node:test';

import { sanitizeRedirect } from '../src/lib/redirect';

const ORIGIN = 'http://localhost:3000';

test('合法站内相对路径原样保留（含查询与 hash）', () => {
  assert.equal(sanitizeRedirect('/', ORIGIN), '/');
  assert.equal(sanitizeRedirect('/workspace?tab=1#top', ORIGIN), '/workspace?tab=1#top');
  assert.equal(sanitizeRedirect('/login', ORIGIN), '/login');
});

test('缺省或非字符串回退 /', () => {
  assert.equal(sanitizeRedirect(undefined, ORIGIN), '/');
  assert.equal(sanitizeRedirect(null, ORIGIN), '/');
  assert.equal(sanitizeRedirect('', ORIGIN), '/');
});

test('拒绝 // 协议相对、/\\ 反斜杠、控制字符与绝对 URL', () => {
  assert.equal(sanitizeRedirect('//evil.example', ORIGIN), '/');
  assert.equal(sanitizeRedirect('/\\evil.example', ORIGIN), '/');
  assert.equal(sanitizeRedirect('/path\\..\\x', ORIGIN), '/');
  assert.equal(sanitizeRedirect('/a\nb', ORIGIN), '/');
  assert.equal(sanitizeRedirect('/a\u0000b', ORIGIN), '/');
  assert.equal(sanitizeRedirect('https://evil.example/x', ORIGIN), '/');
  assert.equal(sanitizeRedirect('javascript:alert(1)', ORIGIN), '/');
  assert.equal(sanitizeRedirect('relative/path', ORIGIN), '/');
});

test('APP_ORIGIN 非法或缺失时一律回退 /', () => {
  assert.equal(sanitizeRedirect('/workspace', ''), '/');
  assert.equal(sanitizeRedirect('/workspace', 'not-an-origin'), '/');
  assert.equal(sanitizeRedirect('/workspace', 'ftp://localhost'), '/');
});

test('异常长输入回退 /', () => {
  assert.equal(sanitizeRedirect(`/${'a'.repeat(3000)}`, ORIGIN), '/');
});
