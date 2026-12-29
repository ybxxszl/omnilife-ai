import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SseParser } from '@omnilife/shared';

test('解析流式 delta/done 事件并支持跨分片与 CRLF', () => {
  const parser = new SseParser();
  assert.deepEqual(parser.push('event: delta\r\ndata: {"text":"你"}\r\n\r\nevent: del'), [
    { event: 'delta', data: '{"text":"你"}' },
  ]);
  assert.deepEqual(parser.push('ta\ndata: {"text":"好"}\n\nevent: done\ndata: {"ok":true}\n\n'), [
    { event: 'delta', data: '{"text":"好"}' },
    { event: 'done', data: '{"ok":true}' },
  ]);
  assert.deepEqual(parser.end(), []);
});

test('多行 data、注释行与未以空行结尾的残留事件', () => {
  const parser = new SseParser();
  assert.deepEqual(parser.push(': ping\n\n'), []);
  assert.deepEqual(parser.push('data: a\ndata: b\n\n'), [{ event: 'message', data: 'a\nb' }]);
  assert.deepEqual(parser.push('event: error\ndata: {"code":"UPSTREAM_ERROR"}'), []);
  assert.deepEqual(parser.end(), [{ event: 'error', data: '{"code":"UPSTREAM_ERROR"}' }]);
});
