import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  API_INTERNAL_URL,
  fetchAgents,
  fetchChatStatus,
  fetchConversationDetail,
  fetchConversations,
  fetchMe,
} from '../src/lib/server-api';

const COOKIE = 'omnilife_session=test-token';
const ME = { user: { id: 'u1', username: 'admin' }, workspace: { id: 'personal', name: '个人空间' } };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

test('401 才判为登录失效，5xx 与网络异常判为服务不可用', async () => {
  const unauthorized = await fetchMe(COOKIE, { fetchImpl: async () => new Response('', { status: 401 }) });
  assert.deepEqual(unauthorized, { ok: false, failure: 'unauthenticated' });

  const serverError = await fetchMe(COOKIE, { fetchImpl: async () => new Response('', { status: 503 }) });
  assert.deepEqual(serverError, { ok: false, failure: 'unavailable' });

  const networkError = await fetchMe(COOKIE, {
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED');
    },
  });
  assert.deepEqual(networkError, { ok: false, failure: 'unavailable' });
});

test('其它 4xx 与响应体解析失败都属于服务不可用，不误判为未登录', async () => {
  assert.deepEqual(await fetchMe(COOKIE, { fetchImpl: async () => new Response('', { status: 403 }) }), {
    ok: false,
    failure: 'unavailable',
  });
  assert.deepEqual(await fetchMe(COOKIE, { fetchImpl: async () => new Response('not json', { status: 200 }) }), {
    ok: false,
    failure: 'unavailable',
  });
});

test('无 Cookie 等价于未登录，且不发起请求', async () => {
  let called = false;
  const result = await fetchMe(undefined, {
    fetchImpl: async () => {
      called = true;
      return jsonResponse(ME);
    },
  });
  assert.deepEqual(result, { ok: false, failure: 'unauthenticated' });
  assert.equal(called, false);
});

test('成功请求透传 Cookie 与内部地址，返回原始数据', async () => {
  let seenUrl = '';
  let seenCookie = '';
  const result = await fetchMe(COOKIE, {
    fetchImpl: async (input, init) => {
      seenUrl = String(input);
      seenCookie = String((init?.headers as Record<string, string>)?.cookie ?? '');
      return jsonResponse(ME);
    },
  });
  assert.deepEqual(result, { ok: true, data: ME });
  assert.equal(seenUrl, `${API_INTERNAL_URL}/api/auth/me`);
  assert.equal(seenCookie, COOKIE);
});

test('模型状态查询失败时按未知处理，不显示误导性的未配置提示', async () => {
  assert.equal(await fetchChatStatus(COOKIE, { fetchImpl: async () => jsonResponse({ modelConfigured: false }) }), false);
  assert.equal(await fetchChatStatus(COOKIE, { fetchImpl: async () => new Response('', { status: 500 }) }), null);
  assert.equal(await fetchChatStatus(COOKIE, { fetchImpl: async () => jsonResponse({}) }), null);
});

test('助手列表：成功返回数组，结构异常判为服务不可用，401 判为登录失效', async () => {
  const agents = [{ id: 'a1', slug: 'main', name: '豆沙包', emoji: '🥟', theme: '通用助手', isDefault: true }];
  assert.deepEqual(await fetchAgents(COOKIE, { fetchImpl: async () => jsonResponse({ agents }) }), {
    ok: true,
    data: agents,
  });
  assert.deepEqual(await fetchAgents(COOKIE, { fetchImpl: async () => jsonResponse({}) }), {
    ok: false,
    failure: 'unavailable',
  });
  assert.deepEqual(await fetchAgents(COOKIE, { fetchImpl: async () => new Response('', { status: 401 }) }), {
    ok: false,
    failure: 'unauthenticated',
  });
});

test('会话列表与详情保留失败原因，成功时返回规范化数据', async () => {
  const list = [{ id: 'c1', title: '新会话', createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z' }];
  assert.deepEqual(await fetchConversations(COOKIE, { fetchImpl: async () => jsonResponse({ conversations: list }) }), {
    ok: true,
    data: list,
  });
  assert.deepEqual(await fetchConversations(COOKIE, { fetchImpl: async () => new Response('', { status: 401 }) }), {
    ok: false,
    failure: 'unauthenticated',
  });
  assert.deepEqual(await fetchConversations(COOKIE, { fetchImpl: async () => jsonResponse({}) }), {
    ok: false,
    failure: 'unavailable',
  }, '200 但结构异常应判为服务不可用，不能伪装成空列表');

  const detail = await fetchConversationDetail(COOKIE, 'c1', {
    fetchImpl: async () => jsonResponse({ conversation: list[0], messages: [] }),
  });
  assert.equal(detail.ok, true);
  assert.ok(detail.ok && Array.isArray(detail.data.messages));
});
