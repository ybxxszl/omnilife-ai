import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ConfigError, loadConfig, parseAppOrigin } from '../../src/config';

const baseEnv = {
  DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test',
  APP_ORIGIN: 'http://localhost:3000',
} as NodeJS.ProcessEnv;

const MODEL_ENV = {
  MODEL_BASE_URL: ' https://api.example.com/v1/ ',
  MODEL_API_KEY: 'sk-config-secret',
  MODEL_NAME: ' gpt-4o-mini ',
} as NodeJS.ProcessEnv;

test('默认值：端口 3001、Cookie Secure 开启、不信任代理、节流 10 次/900 秒、上下文预算 4000/12000/8000、摘要默认关闭', () => {
  const config = loadConfig({ ...baseEnv });
  assert.equal(config.apiPort, 3001);
  assert.equal(config.cookieSecure, true);
  assert.equal(config.trustProxy, false);
  assert.equal(config.loginRateLimitMax, 10);
  assert.equal(config.loginRateLimitWindowSec, 900);
  assert.equal(config.contextMemoryBudgetChars, 4000);
  assert.equal(config.contextHistoryBudgetChars, 12000);
  assert.equal(config.contextSkillsBudgetChars, 8000);
  assert.equal(config.contextSummaryThresholdChars, 0);
  assert.equal(config.contextSummaryMaxChars, 2000);
  assert.equal(config.contextSummaryMaxInputChars, 30000);
  assert.equal(config.appOrigin, 'http://localhost:3000');
  assert.equal(config.modelSettings, null);
  assert.equal(config.memoryAutoExtractEnabled, false);
  assert.equal(config.memoryAutofillEnabled, false);
  assert.equal(config.memoryAutofillHour, 1);
  assert.equal(config.toolsEnabled, false);
  assert.equal(config.toolConfirmationTtlSec, 120);
  assert.equal(config.mcpEnabled, false);
  assert.equal(config.mcpTimeoutMs, 10000);
});

test('上下文预算变量：接受 0 到 500000 的整数，非法值启动失败且只报变量名', () => {
  const config = loadConfig({
    ...baseEnv,
    CONTEXT_MEMORY_BUDGET_CHARS: '0',
    CONTEXT_HISTORY_BUDGET_CHARS: '20000',
    CONTEXT_SKILLS_BUDGET_CHARS: '0',
  });
  assert.equal(config.contextMemoryBudgetChars, 0);
  assert.equal(config.contextHistoryBudgetChars, 20000);
  assert.equal(config.contextSkillsBudgetChars, 0);
  assert.equal(loadConfig({ ...baseEnv, CONTEXT_MEMORY_BUDGET_CHARS: '500000' }).contextMemoryBudgetChars, 500000);
  assert.equal(loadConfig({ ...baseEnv, CONTEXT_SKILLS_BUDGET_CHARS: '500000' }).contextSkillsBudgetChars, 500000);

  for (const raw of ['-1', '1.5', 'abc', '500001', '']) {
    assert.throws(() => loadConfig({ ...baseEnv, CONTEXT_MEMORY_BUDGET_CHARS: raw }), /CONTEXT_MEMORY_BUDGET_CHARS/);
    assert.throws(() => loadConfig({ ...baseEnv, CONTEXT_HISTORY_BUDGET_CHARS: raw }), /CONTEXT_HISTORY_BUDGET_CHARS/);
    assert.throws(() => loadConfig({ ...baseEnv, CONTEXT_SKILLS_BUDGET_CHARS: raw }), /CONTEXT_SKILLS_BUDGET_CHARS/);
  }
});

test('上下文摘要变量：阈值 0–500000、输出 1–20000、输入 1–500000，非法值只报变量名', () => {
  const config = loadConfig({
    ...baseEnv,
    CONTEXT_SUMMARY_THRESHOLD_CHARS: '500000',
    CONTEXT_SUMMARY_MAX_CHARS: '1',
    CONTEXT_SUMMARY_MAX_INPUT_CHARS: '500000',
  });
  assert.equal(config.contextSummaryThresholdChars, 500000);
  assert.equal(config.contextSummaryMaxChars, 1);
  assert.equal(config.contextSummaryMaxInputChars, 500000);
  assert.equal(loadConfig({ ...baseEnv, CONTEXT_SUMMARY_MAX_CHARS: '20000' }).contextSummaryMaxChars, 20000);

  for (const raw of ['-1', '1.5', 'abc', '500001', '']) {
    assert.throws(
      () => loadConfig({ ...baseEnv, CONTEXT_SUMMARY_THRESHOLD_CHARS: raw }),
      /CONTEXT_SUMMARY_THRESHOLD_CHARS/,
    );
    assert.throws(
      () => loadConfig({ ...baseEnv, CONTEXT_SUMMARY_MAX_INPUT_CHARS: raw }),
      /CONTEXT_SUMMARY_MAX_INPUT_CHARS/,
    );
  }
  for (const raw of ['0', '20001', '-1', '1.5', 'abc', '']) {
    assert.throws(() => loadConfig({ ...baseEnv, CONTEXT_SUMMARY_MAX_CHARS: raw }), /CONTEXT_SUMMARY_MAX_CHARS/);
  }
});

test('MODEL_* 三项齐全时解析为 modelSettings 并规范化；全空视为未配置；旧主密钥键被忽略', () => {
  const configured = loadConfig({ ...baseEnv, ...MODEL_ENV });
  assert.deepEqual(configured.modelSettings, {
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-config-secret',
    model: 'gpt-4o-mini',
    fallback: null,
  });
  // 全空（缺失或空串/空白）视为未配置
  assert.equal(loadConfig({ ...baseEnv, MODEL_BASE_URL: '', MODEL_API_KEY: '   ', MODEL_NAME: undefined }).modelSettings, null);
  // 已移除的加密主密钥不影响启动（缺失、非法、旧合法值均可）
  assert.equal(loadConfig({ ...baseEnv, MODEL_KEY_ENCRYPTION_KEY: 'not-base64-@@@', ...MODEL_ENV }).modelSettings?.model, 'gpt-4o-mini');
});

test('MODEL_* 部分缺失或格式非法时启动失败：只提变量名、不回显取值、按顺序报第一个问题', () => {
  const onlyBase = { ...baseEnv, MODEL_BASE_URL: 'https://api.example.com/v1', MODEL_API_KEY: 'sk-partial-secret-1' };
  assert.throws(
    () => loadConfig(onlyBase),
    (error: unknown) => error instanceof ConfigError && /MODEL_NAME 缺失/.test(error.message) && !error.message.includes('sk-partial-secret-1'),
  );
  assert.throws(() => loadConfig({ ...baseEnv, MODEL_API_KEY: 'sk-x' }), /MODEL_BASE_URL 缺失/);
  assert.throws(() => loadConfig({ ...baseEnv, MODEL_BASE_URL: 'https://a.example', MODEL_NAME: 'm' }), /MODEL_API_KEY 缺失/);
  // 缺失优先于格式非法
  assert.throws(
    () => loadConfig({ ...baseEnv, MODEL_BASE_URL: 'ftp://bad.example', MODEL_API_KEY: 'sk-x' }),
    /MODEL_NAME 缺失/,
  );
  const badKey = 'sk-bad key secret';
  assert.throws(
    () => loadConfig({ ...baseEnv, ...MODEL_ENV, MODEL_API_KEY: badKey }),
    (error: unknown) => error instanceof ConfigError && /MODEL_API_KEY/.test(error.message) && !error.message.includes(badKey),
  );
  const badBase = 'https://user:pass@api.example.com/v1?x=secret';
  assert.throws(
    () => loadConfig({ ...baseEnv, ...MODEL_ENV, MODEL_BASE_URL: badBase }),
    (error: unknown) => error instanceof ConfigError && /MODEL_BASE_URL/.test(error.message) && !error.message.includes('pass'),
  );
  const badModel = 'model\u0007secret';
  assert.throws(
    () => loadConfig({ ...baseEnv, ...MODEL_ENV, MODEL_NAME: badModel }),
    (error: unknown) => error instanceof ConfigError && /MODEL_NAME/.test(error.message) && !error.message.includes('secret'),
  );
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
  assert.throws(() => loadConfig({ ...baseEnv, MEMORY_AUTO_EXTRACT_ENABLED: '1' }), /MEMORY_AUTO_EXTRACT_ENABLED/);
  assert.throws(() => loadConfig({ ...baseEnv, MEMORY_AUTOFILL_ENABLED: 'yes' }), /MEMORY_AUTOFILL_ENABLED/);
  const memoryFlags = loadConfig({
    ...baseEnv,
    MEMORY_AUTO_EXTRACT_ENABLED: 'true',
    MEMORY_AUTOFILL_ENABLED: 'true',
  });
  assert.equal(memoryFlags.memoryAutoExtractEnabled, true);
  assert.equal(memoryFlags.memoryAutofillEnabled, true);
  assert.equal(loadConfig({ ...baseEnv, TOOLS_ENABLED: 'true' }).toolsEnabled, true);
  assert.equal(loadConfig({ ...baseEnv, TOOLS_ENABLED: 'false' }).toolsEnabled, false);
  assert.throws(() => loadConfig({ ...baseEnv, TOOLS_ENABLED: '1' }), /TOOLS_ENABLED/);
  assert.throws(() => loadConfig({ ...baseEnv, TOOLS_ENABLED: 'yes' }), /TOOLS_ENABLED/);
});

test('MEMORY_AUTOFILL_HOUR 只接受 0 到 23 的整数', () => {
  assert.equal(loadConfig({ ...baseEnv, MEMORY_AUTOFILL_HOUR: '0' }).memoryAutofillHour, 0);
  assert.equal(loadConfig({ ...baseEnv, MEMORY_AUTOFILL_HOUR: '23' }).memoryAutofillHour, 23);
  for (const raw of ['-1', '24', '1.5', 'abc', '']) {
    assert.throws(() => loadConfig({ ...baseEnv, MEMORY_AUTOFILL_HOUR: raw }), /MEMORY_AUTOFILL_HOUR/);
  }
});

test('整数变量必须为正整数且端口不越界', () => {
  assert.throws(() => loadConfig({ ...baseEnv, API_PORT: '0' }), /API_PORT/);
  assert.throws(() => loadConfig({ ...baseEnv, API_PORT: '70000' }), /API_PORT/);
  assert.throws(() => loadConfig({ ...baseEnv, API_PORT: 'abc' }), /API_PORT/);
  assert.throws(() => loadConfig({ ...baseEnv, LOGIN_RATE_LIMIT_MAX: '-1' }), /LOGIN_RATE_LIMIT_MAX/);
  assert.throws(() => loadConfig({ ...baseEnv, LOGIN_RATE_LIMIT_WINDOW_SEC: '1.5' }), /LOGIN_RATE_LIMIT_WINDOW_SEC/);
});

test('TOOL_CONFIRMATION_TTL_SEC 只接受 1 到 600 的整数，非法值启动失败且只报变量名', () => {
  assert.equal(loadConfig({ ...baseEnv, TOOL_CONFIRMATION_TTL_SEC: '1' }).toolConfirmationTtlSec, 1);
  assert.equal(loadConfig({ ...baseEnv, TOOL_CONFIRMATION_TTL_SEC: '600' }).toolConfirmationTtlSec, 600);
  for (const raw of ['0', '601', '-1', '1.5', 'abc', '']) {
    assert.throws(() => loadConfig({ ...baseEnv, TOOL_CONFIRMATION_TTL_SEC: raw }), /TOOL_CONFIRMATION_TTL_SEC/);
  }
});

test('MCP_ENABLED 只接受 true/false；MCP_TIMEOUT_MS 只接受 1000 到 60000 的整数', () => {
  assert.equal(loadConfig({ ...baseEnv, MCP_ENABLED: 'true' }).mcpEnabled, true);
  assert.equal(loadConfig({ ...baseEnv, MCP_ENABLED: 'false' }).mcpEnabled, false);
  for (const raw of ['1', 'yes', '']) {
    assert.throws(() => loadConfig({ ...baseEnv, MCP_ENABLED: raw }), /MCP_ENABLED/);
  }
  assert.equal(loadConfig({ ...baseEnv, MCP_TIMEOUT_MS: '1000' }).mcpTimeoutMs, 1000);
  assert.equal(loadConfig({ ...baseEnv, MCP_TIMEOUT_MS: '60000' }).mcpTimeoutMs, 60000);
  for (const raw of ['999', '60001', '0', '-1', '1.5', 'abc', '']) {
    assert.throws(() => loadConfig({ ...baseEnv, MCP_TIMEOUT_MS: raw }), /MCP_TIMEOUT_MS/);
  }
});
