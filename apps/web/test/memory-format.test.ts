import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  exportFilename,
  fileDownloadName,
  formatBytes,
  formatDateTime,
  previewText,
  splitTags,
} from '../src/lib/memory-format';

test('formatBytes：B / KB / MB 与非法输入', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1023), '1023 B');
  assert.equal(formatBytes(1024), '1.0 KB');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(1024 * 1024), '1.0 MB');
  assert.equal(formatBytes(Number.NaN), '0 B');
  assert.equal(formatBytes(-1), '0 B');
});

test('splitTags：中英文逗号、顿号、换行分隔，去空白并去重', () => {
  assert.deepEqual(splitTags('健康，工作, 生活、健康\n资料'), ['健康', '工作', '生活', '资料']);
  assert.deepEqual(splitTags('  '), []);
  assert.deepEqual(splitTags('  笔记  '), ['笔记']);
});

test('exportFilename：由生成时间得到稳定文件名，非法时间回退默认名', () => {
  assert.equal(
    exportFilename('2026-12-30T09:41:22.123Z'),
    'omnilife-memory-export-20261230-094122.json',
  );
  assert.equal(exportFilename('not-a-date'), 'omnilife-memory-export.json');
});

test('fileDownloadName：取路径最后一段并替换不安全字符', () => {
  assert.equal(fileDownloadName('workspace/MEMORY.md'), 'MEMORY.md');
  assert.equal(fileDownloadName('wiki/shared/concepts/咖啡偏好.md'), '咖啡偏好.md');
  assert.equal(fileDownloadName('shared/a:b?.md'), 'a_b_.md');
  assert.equal(fileDownloadName(''), 'memory.md');
});

test('formatDateTime：按 Asia/Shanghai 展示并处理跨日边界', () => {
  assert.equal(formatDateTime('2026-12-30T15:59:00.000Z'), '2026-12-30 23:59');
  assert.equal(formatDateTime('2026-12-30T16:00:00.000Z'), '2026-12-31 00:00');
  assert.equal(formatDateTime('bad'), 'bad');
});

test('previewText：不超长原样返回，超长截断并加省略号', () => {
  assert.equal(previewText('短文本', 10), '短文本');
  assert.equal(previewText('0123456789', 10), '0123456789');
  assert.equal(previewText('01234567890', 10), '0123456789…');
});
