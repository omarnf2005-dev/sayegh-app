'use strict';
// BK.4 (docs/migration-plan.md «15. BK»): the logic of the «النسخ الاحتياطي» screen without React (web/src/admin/backups.ts).
//  1. the kinds' labels match the server's kinds (lib/domain/backups.ts kindOf on each name pattern); the size reads in bytes, then
//     kilobytes, then megabytes, at their bounds;
//  2. restoreReady: «استعادة» exactly and a 6-digit code, nothing else (the server checks again);
//  3. the two audit labels name the server's two actions.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const W = require('../web/src/admin/backups.ts');
const Bk = require('../lib/domain/backups.ts');

test('BK.4 the kinds match the server, and the size at its bounds', () => {
  assert.deepEqual(Object.keys(W.KIND).sort(), ['daily', 'pre_restore', 'upload']);
  assert.equal(Bk.kindOf('dhahab-2026-12-30.db'), 'daily'); assert.equal(Bk.kindOf('dhahab-pre-restore-20261230T053000123Z.db'), 'pre_restore'); assert.equal(Bk.kindOf('dhahab-upload-20261230T053000123Z.db'), 'upload');
  assert.deepEqual(W.KIND, { daily: 'يومية', pre_restore: 'قبل الاستعادة', upload: 'مرفوعة' });
  assert.deepEqual([0, 1023, 1024, 1536, 1048575, 1048576, 5 * 1048576 + 104858].map(W.size), ['0 بايت', '1023 بايت', '1.0 كيلوبايت', '1.5 كيلوبايت', '1024.0 كيلوبايت', '1.0 ميغابايت', '5.1 ميغابايت']);
});

test('BK.4 restoreReady: the typed word exactly and six digits', () => {
  assert.equal(W.restoreReady('استعادة', '123456'), true);
  for (const [w, c] of [['استعادة', '12345'], ['استعادة', '1234567'], ['استعادة', '12345a'], ['استعاده', '123456'], [' استعادة', '123456'], ['استعادة ', '123456'], ['', '123456'], ['استعادة', '']]) assert.equal(W.restoreReady(w, c), false, w + '|' + c);
  assert.equal(W.CONFIRM_WORD, 'استعادة');
});

test('BK.4 and BK.5 the audit labels name the server actions', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'api', 'admin.ts'), 'utf8');
  for (const k of Object.keys(W.BK_AL)) assert.ok(src.includes("'" + k + "'"), k);
  assert.deepEqual(W.BK_AL, { 'backup.download': 'تنزيل نسخة احتياطية', 'backup.restore': 'استعادة نسخة احتياطية', 'backup.upload': 'رفع نسخة احتياطية' });
});
