import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  IMPORT_ACTION_LABELS,
  IMPORT_IGNORE_REASON_LABELS,
  type ImportSummary,
  type UserProfileResponse,
} from '../src/lib/memory-types';

test('导入覆盖更新文案（D-062）：delete 动作、EXTRA_PART 原因与摘要字段', () => {
  assert.equal(IMPORT_ACTION_LABELS.delete, '删除');
  assert.equal(IMPORT_ACTION_LABELS.update, '更新');
  assert.equal(IMPORT_IGNORE_REASON_LABELS.EXTRA_PART, '多余旧分段');
  const summary: ImportSummary = {
    sourceFiles: 1,
    documentsCreated: 0,
    documentsUpdated: 1,
    documentsDeleted: 1,
    documentsSkipped: 0,
    dailyNotesCreated: 0,
    dailyNotesSkipped: 1,
    knowledgePagesCreated: 0,
    knowledgePagesUpdated: 1,
    knowledgePagesSkipped: 0,
    userProfile: 'update',
    ignored: 0,
    errors: 0,
  };
  assert.equal(summary.documentsUpdated + summary.documentsDeleted, 2);
});

test('用户画像响应结构（D-062）：空画像时 updatedAt 为 null', () => {
  const empty: UserProfileResponse = { profile: { content: '', updatedAt: null } };
  assert.equal(empty.profile.content, '');
  assert.equal(empty.profile.updatedAt, null);
});
