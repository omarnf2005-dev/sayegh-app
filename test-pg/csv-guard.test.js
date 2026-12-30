'use strict';
// The CSV formula-injection guard of the app's Excel exports (the pre-launch checklist; the coordinator's review of #375): cell() in
// web/src/app/reports.ts puts an apostrophe before a cell that starts with = + - @ a tab or a carriage return, so Excel never reads
// it as a formula, the same rule as csvCell in lib/domain/admin.ts. Every export of the app goes through it: the reports CSV (csv()),
// the sales register (lgCsv), the monthly and yearly register (regCsv) and the limit notes. No database (pure functions).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const RP = require('../web/src/app/reports.ts');
const AD = require('../lib/domain/admin.ts');

test('cell(): an apostrophe before = + - @ tab and carriage return, quotes doubled, the rest as it was', () => {
  for (const c of ['=', '+', '-', '@', '\t', '\r']) assert.equal(RP.cell(c + 'SUM(A1)'), '"\'' + c + 'SUM(A1)"', JSON.stringify(c));
  assert.equal(RP.cell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"', 'quotes doubled after the guard');
  for (const v of ['خاتم', 'a=b', ' =x', '1500', 4.5, 21, '']) assert.equal(RP.cell(v), '"' + String(v) + '"', String(v));
  assert.equal(RP.cell('خاتم "ذهب"'), '"خاتم ""ذهب"""');
  for (const c of ['=', '+', '-', '@', '\t', '\r']) assert.ok(AD.csvCell(c + 'x').includes("'" + c + 'x'), 'the same rule as the platform panel: ' + JSON.stringify(c));
});

test('every export goes through it: csv(), lgCsv, regCsv', () => {
  const line = { item: { id: 'i', name: '=cmd|calc', w: 4, k: 21, origin: '+عراقي' }, gp: 1, metal: 1, wage: 0, stamp: 0, total: 5 };
  const inv = [{ op_id: 'o', no: 'S-1', type: 'sale', t: 0, by: '@بائع', lines: [line], total: 5, pay: 'cash' }];
  const csv = RP.csvLines(inv).join('\n'), lg = RP.lgLines(inv).join('\n');
  for (const out of [csv, lg]) { assert.ok(out.includes('"\'=cmd|calc"') && out.includes('"\'@بائع"') && out.includes('"\'+عراقي"'), out); assert.ok(!/(^|,)"[=+@-]/.test(out), out); }
  const reg = RP.regCsv([{ kind: 'sale', no: '-S', t: 0, recorded_at: null, by: '=x', branch_id: 'main', total: 5, pay: 'cash', invoice_no: null, lines: [{ name: '@n', w: 1, k: 21, origin: 'o', total: 5 }] }], () => '+فرع', true);
  for (const s of ['"\'-S"', '"\'=x"', '"\'+فرع"', '"\'@n"']) assert.ok(reg.includes(s), s);
  assert.ok(reg.endsWith(RP.cell('تنبيه: ' + RP.REG_CAP)), 'the limit note as a cell');
});
