import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SseParser } from '../../src/chat/sse-parser';

test('解析标准事件并在空行处触发', () => {
  const parser = new SseParser();
  const events = parser.push('event: delta\ndata: {"text":"你好"}\n\nevent: done\ndata: {}\n\n');
  assert.deepEqual(events, [
    { event: 'delta', data: '{"text":"你好"}' },
    { event: 'done', data: '{}' },
  ]);
});

test('跨分片缓冲：事件被拆成多次 push 仍能正确解析', () => {
  const parser = new SseParser();
  assert.deepEqual(parser.push('data: {"a"'), []);
  assert.deepEqual(parser.push(':1}\n'), []);
  assert.deepEqual(parser.push('\ndata: second\n\n'), [
    { event: 'message', data: '{"a":1}' },
    { event: 'message', data: 'second' },
  ]);
});

test('CRLF 换行、注释行、无冒号字段与多行 data 按规范处理', () => {
  const parser = new SseParser();
  const events = parser.push(': keep-alive\r\nevent: chunk\r\ndata: line1\r\ndata: line2\r\n\r\ndata\r\n\r\n');
  assert.deepEqual(events, [
    { event: 'chunk', data: 'line1\nline2' },
    { event: 'message', data: '' },
  ]);
});

test('data 值只去掉冒号后的一个空格', () => {
  const parser = new SseParser();
  assert.deepEqual(parser.push('data:  two spaces\n\n'), [{ event: 'message', data: ' two spaces' }]);
  assert.deepEqual(parser.push('data:{"x":1}\n\n'), [{ event: 'message', data: '{"x":1}' }]);
});

test('end() 冲刷未以空行结尾的残留事件，空输入不产生事件', () => {
  const parser = new SseParser();
  assert.deepEqual(parser.push('data: tail'), []);
  assert.deepEqual(parser.end(), [{ event: 'message', data: 'tail' }]);
  assert.deepEqual(new SseParser().end(), []);
});
