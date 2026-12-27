import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isOriginAllowed, normalizeOrigin } from '../../src/auth/origin';

const APP = 'http://localhost:3000';

test('缺失 Origin 视为非浏览器请求放行', () => {
  assert.equal(isOriginAllowed(undefined, APP), true);
});

test('Origin 等于 APP_ORIGIN 放行（含默认端口/大小写规范化）', () => {
  assert.equal(isOriginAllowed('http://localhost:3000', APP), true);
  assert.equal(isOriginAllowed('HTTP://LOCALHOST:3000', APP), true);
});

test('Origin 与 APP_ORIGIN 不一致、null 或不可解析时拒绝', () => {
  assert.equal(isOriginAllowed('http://evil.example', APP), false);
  assert.equal(isOriginAllowed('https://localhost:3000', APP), false);
  assert.equal(isOriginAllowed('http://localhost:3001', APP), false);
  assert.equal(isOriginAllowed('null', APP), false);
  assert.equal(isOriginAllowed('not a url', APP), false);
});

test('normalizeOrigin 只接受 http(s) 且无凭据', () => {
  assert.equal(normalizeOrigin('https://Life.Example.com:443'), 'https://life.example.com');
  assert.equal(normalizeOrigin('ftp://example.com'), null);
  assert.equal(normalizeOrigin('http://user:pass@example.com'), null);
  assert.equal(normalizeOrigin(''), null);
});
