import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ConfigError, loadConfig, parseAppOrigin } from '../../src/config';

const baseEnv = {
  DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test',
  APP_ORIGIN: 'http://localhost:3000',
} as NodeJS.ProcessEnv;

test('默认值：端口 3001、Cookie Secure 开启、不信任代理、节流 10 次/900 秒', () => {
  const config = loadConfig({ ...baseEnv });
  assert.equal(config.apiPort, 3001);
  assert.equal(config.cookieSecure, true);
  assert.equal(config.trustProxy, false);
  assert.equal(config.loginRateLimitMax, 10);
  assert.equal(config.loginRateLimitWindowSec, 900);
  assert.equal(config.appOrigin, 'http://localhost:3000');
});

test('APP_ORIGIN 规范化为 URL.origin（去尾斜杠、小写）', () => {
  assert.equal(parseAppOrigin('HTTP://LocalHost:3000/'), 'http://localhost:3000');
  const config = loadConfig({ ...baseEnv, APP_ORIGIN: 'https://Life.Example.com:443/' });
  assert.equal(config.appOrigin, 'https://life.example.com');
});

test('APP_ORIGIN 缺失、非 http(s)、带路径/查询/hash 时启动失败', () => {
  assert.throws(() => loadConfig({ ...baseEnv, APP_ORIGIN: '' }), ConfigError);
  assert.throws(() => loadConfig({ ...baseEnv, APP_ORIGIN: 'ftp://example.com' }), ConfigError);
  assert.throws(() => loadConfig({ ...baseEnv, APP_ORIGIN: 'http://localhost:3000/login' }), ConfigError);
  assert.throws(() => loadConfig({ ...baseEnv, APP_ORIGIN: 'http://localhost:3000/?a=1' }), ConfigError);
  assert.throws(() => loadConfig({ ...baseEnv, APP_ORIGIN: 'http://localhost:3000/#x' }), ConfigError);
  assert.throws(() => loadConfig({ ...baseEnv, APP_ORIGIN: 'http://user:pass@localhost:3000' }), ConfigError);
});

test('DATABASE_URL 缺失或非 postgres 连接串时启动失败', () => {
  assert.throws(() => loadConfig({ ...baseEnv, DATABASE_URL: undefined }), /DATABASE_URL/);
  assert.throws(() => loadConfig({ ...baseEnv, DATABASE_URL: 'mysql://x' }), /DATABASE_URL/);
});

test('布尔变量只接受 true/false', () => {
  assert.throws(() => loadConfig({ ...baseEnv, COOKIE_SECURE: '1' }), /COOKIE_SECURE/);
  assert.throws(() => loadConfig({ ...baseEnv, TRUST_PROXY: 'yes' }), /TRUST_PROXY/);
  const config = loadConfig({ ...baseEnv, COOKIE_SECURE: 'false', TRUST_PROXY: 'true' });
  assert.equal(config.cookieSecure, false);
  assert.equal(config.trustProxy, true);
});

test('整数变量必须为正整数且端口不越界', () => {
  assert.throws(() => loadConfig({ ...baseEnv, API_PORT: '0' }), /API_PORT/);
  assert.throws(() => loadConfig({ ...baseEnv, API_PORT: '70000' }), /API_PORT/);
  assert.throws(() => loadConfig({ ...baseEnv, API_PORT: 'abc' }), /API_PORT/);
  assert.throws(() => loadConfig({ ...baseEnv, LOGIN_RATE_LIMIT_MAX: '-1' }), /LOGIN_RATE_LIMIT_MAX/);
  assert.throws(() => loadConfig({ ...baseEnv, LOGIN_RATE_LIMIT_WINDOW_SEC: '1.5' }), /LOGIN_RATE_LIMIT_WINDOW_SEC/);
});
