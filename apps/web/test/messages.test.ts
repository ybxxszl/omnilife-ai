import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ERROR_TEXT,
  GENERIC_ERROR_TEXT,
  LOGIN_ERROR_TEXT,
  MODEL_UNCONFIGURED_HINT,
  NETWORK_ERROR_TEXT,
  errorText,
  tooManyAttemptsText,
} from '../src/lib/messages';

test('ERROR_TEXT 覆盖错误矩阵中登录与对话的错误码', () => {
  assert.equal(ERROR_TEXT.INVALID_CREDENTIALS, '用户名或密码不对，再检查一下？');
  assert.equal(ERROR_TEXT.UNAUTHENTICATED, '登录已失效，请重新登录。');
  assert.equal(ERROR_TEXT.FORBIDDEN_ORIGIN, '页面来源校验没通过，刷新页面再试一次。');
  assert.equal(ERROR_TEXT.VALIDATION_ERROR, '这条消息发不出去：需要 1–8000 个字，且不能包含特殊控制字符。');
  assert.equal(ERROR_TEXT.GENERATION_IN_PROGRESS, '这个会话还在回复上一条，等它说完再发。');
  assert.equal(ERROR_TEXT.NOT_FOUND, '这个会话找不到了，可能已经被删掉了。');
  assert.equal(
    ERROR_TEXT.MODEL_NOT_CONFIGURED,
    '模型服务尚未配置：按帮助文档配好三项配置并重启 API，就能开始对话了。',
  );
});

test('模型未配置提示保留标准词且不直接对用户说环境变量名', () => {
  assert.equal(MODEL_UNCONFIGURED_HINT, ERROR_TEXT.MODEL_NOT_CONFIGURED);
  assert.ok(MODEL_UNCONFIGURED_HINT.startsWith('模型服务尚未配置'));
  assert.equal(MODEL_UNCONFIGURED_HINT.includes('MODEL_BASE_URL'), false);
});

test('登录表单对 VALIDATION_ERROR 使用登录专用文案', () => {
  assert.equal(LOGIN_ERROR_TEXT.VALIDATION_ERROR, '请输入用户名和密码。');
  assert.equal(LOGIN_ERROR_TEXT.INVALID_CREDENTIALS, ERROR_TEXT.INVALID_CREDENTIALS);
});

test('errorText 优先取错误码文案，未知或缺失时回退到操作兜底', () => {
  assert.equal(errorText('NOT_FOUND'), ERROR_TEXT.NOT_FOUND);
  assert.equal(errorText('UNKNOWN_CODE', '导出会话没成功，稍后再试一次。'), '导出会话没成功，稍后再试一次。');
  assert.equal(errorText(null), GENERIC_ERROR_TEXT);
  assert.equal(errorText(undefined, '自定义兜底'), '自定义兜底');
});

test('tooManyAttemptsText 按 Retry-After 秒数换算分钟并向上取整', () => {
  assert.equal(tooManyAttemptsText(30), '密码试错次数有点多，约 1 分钟后再试吧。');
  assert.equal(tooManyAttemptsText(60), '密码试错次数有点多，约 1 分钟后再试吧。');
  assert.equal(tooManyAttemptsText(61), '密码试错次数有点多，约 2 分钟后再试吧。');
  assert.equal(tooManyAttemptsText(900), '密码试错次数有点多，约 15 分钟后再试吧。');
  assert.equal(tooManyAttemptsText(null), '密码试错次数有点多，约 1 分钟后再试吧。');
  assert.equal(tooManyAttemptsText(Number.NaN), '密码试错次数有点多，约 1 分钟后再试吧。');
  assert.equal(tooManyAttemptsText(0), '密码试错次数有点多，约 1 分钟后再试吧。');
});

test('网络与兜底文案不含空泛的孤立「请稍后再试」', () => {
  assert.equal(NETWORK_ERROR_TEXT, '网络连不上，稍后再试一次。');
  assert.equal(GENERIC_ERROR_TEXT, '这次操作没成功，稍后再试一次。');
});
