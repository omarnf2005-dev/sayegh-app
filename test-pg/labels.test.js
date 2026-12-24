'use strict';
// M3.4c.0 (docs/migration-plan.md «M3.4c: PR plan»; the owner's explicit approval 2026-12-24): barcode labels, optional for each store and
// off by default. On an in-memory SQLite database through the real HTTP paths (no PostgreSQL needed; RLS on item_labels is in
// roles-rls.test.js and the cross-store matrix). What it proves:
//  1. GET /labels for every role: the settings off by default, nothing printed; and /state is unchanged (no label key in it);
//  2. labels.set: the owner alone; each value at and past its bounds; a bad value refuses the whole operation; the audit line
//     «إعدادات الملصقات» with what changed, and none when nothing changed;
//  3. label.printed: the owner and the seller, not the accountant; the count, the time and who; an unknown piece or a bad list refuses
//     the whole operation; a piece twice in one list counts once; the audit line «طباعة ملصق»; accepted while labels are off;
//  4. another store sees neither the settings nor the printed pieces;
//  5. an older database gets the columns (with their defaults) and the table when it is opened.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

let db, srv, base, O, Sl, Ac, B;
let n = 0;
async function call(method, p, token, body) {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, next: r.headers.get('x-next-cursor'), ...(text ? JSON.parse(text) : {}) };
}
async function push(token, type, payload) {
  const op_id = `op-lbl-${++n}-${Math.random().toString(36).slice(2, 8)}`;
  const res = await call('POST', '/sync/push', token, { device: 'd', ops: [{ op_id, type, payload, t: Date.now() }] });
  assert.equal(res.s, 200, type);
  return res.results[0];
}
async function applied(token, type, payload) {
  const r = await push(token, type, payload);
  assert.equal(r.status, 'applied', `${type}: ${JSON.stringify(r)}`);
}
async function rejected(token, type, payload, code = 'INVALID') {
  const r = await push(token, type, payload);
  assert.deepEqual([r.status, r.code], ['rejected', code], `${type} ${JSON.stringify(payload)}: ${JSON.stringify(r)}`);
  return r.message;
}
const settings = async (t = O) => (await call('GET', '/labels', t)).settings;
const printed = async (t = O) => (await call('GET', '/labels', t)).printed;
const auditOf = async (type) => (await call('GET', '/audit?type=' + encodeURIComponent(type), O)).rows;
const DEF = { on: false, size: '40x25', code: 'auto', dpi: 203, dx: 0 };

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  const reg = await call('POST', '/auth/register', null, { store_name: 'متجر الملصقات', name: 'مالك', password: 'password-1', password_confirm: 'password-1' });
  O = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'مالك', password: 'password-1' })).token;
  await call('POST', '/users', O, { name: 'بائع', role: 'seller', password: 'password-2' });
  Sl = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'بائع', password: 'password-2' })).token;
  await call('POST', '/users', O, { name: 'محاسب', role: 'accountant', password: 'password-3' });
  Ac = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'محاسب', password: 'password-3' })).token;
  const regB = await call('POST', '/auth/register', null, { store_name: 'متجر آخر', name: 'مالك ب', password: 'password-4', password_confirm: 'password-4' });
  B = (await call('POST', '/auth/login', null, { store_id: regB.store_id, name: 'مالك ب', password: 'password-4' })).token;
  for (const id of ['lbl-item-1', 'lbl-item-2', 'lbl-item-3']) await applied(O, 'item.add', { item: { id, name: 'خاتم ' + id.slice(-1), w: 5, k: 21, origin: 'عراقي محلي', stamped: true } });
});
after(async () => { await new Promise((r) => srv.close(r)); });

test('GET /labels: every role reads the settings, off by default, and nothing printed; /state carries no label key', async () => {
  for (const t of [O, Sl, Ac]) {
    const r = await call('GET', '/labels', t);
    assert.equal(r.s, 200);
    assert.deepEqual([r.settings, r.printed, r.next], [DEF, [], null]);
  }
  assert.equal((await call('GET', '/labels', null)).s, 401);
  const st = (await call('GET', '/state', O)).store;
  assert.deepEqual(Object.keys(st).filter((k) => /label/.test(k)), [], 'the store in /state keeps its shape');
});

test('labels.set: the owner alone; values at and past their bounds; one bad value refuses the whole operation', async () => {
  assert.equal(await rejected(Sl, 'labels.set', { on: true }, 'FORBIDDEN'), 'لا تملك صلاحية هذه العملية');
  await rejected(Ac, 'labels.set', { on: true }, 'FORBIDDEN');
  assert.deepEqual(await settings(), DEF);
  await applied(O, 'labels.set', { on: true, size: '72x10', code: 'qr', dpi: 300, dx: -30 });
  assert.deepEqual(await settings(Sl), { on: true, size: '72x10', code: 'qr', dpi: 300, dx: -30 }, 'the seller reads what the owner set');
  for (const dx of [30, 0, -30]) { await applied(O, 'labels.set', { dx }); assert.equal((await settings()).dx, dx); }
  for (const size of ['40x25', '50x30', '72x10']) { await applied(O, 'labels.set', { size }); assert.equal((await settings()).size, size); }
  for (const code of ['auto', 'code128', 'qr']) { await applied(O, 'labels.set', { code }); assert.equal((await settings()).code, code); }
  await applied(O, 'labels.set', { dpi: 203 }); await applied(O, 'labels.set', { on: 0 }); await applied(O, 'labels.set', { on: 1 });
  const before = await settings();
  const BAD = [
    [{ dx: 31 }, 'الإزاحة عدد صحيح من −30 إلى 30 (بالعُشر من الملم)'], [{ dx: -31 }], [{ dx: 1.5 }], [{ dx: '3' }],
    [{ dpi: 204 }, 'دقة الطابعة 203 أو 300 نقطة في البوصة'], [{ dpi: '203' }],
    [{ size: '40X25' }, 'مقاس الملصق غير معروف'], [{ size: '' }], [{ code: 'ean13' }, 'نوع الرمز غير معروف'],
    [{ on: 2 }, 'قيمة التفعيل غير صالحة'], [{ on: 'yes' }], [{ on: null }],
    [{ size: '50x30', dx: 99 }], [{ on: false, code: 'x' }],
  ];
  for (const [p, msg] of BAD) { const m = await rejected(O, 'labels.set', p); if (msg) assert.equal(m, msg); }
  assert.deepEqual(await settings(), before, 'nothing changed: a bad value refuses the whole operation');
});

test('labels.set: the audit line says what changed, and nothing is written when nothing changed', async () => {
  await applied(O, 'labels.set', { on: false, size: '40x25', code: 'auto', dpi: 203, dx: 0 });
  const was = (await auditOf('إعدادات الملصقات')).length;
  await applied(O, 'labels.set', { on: true, size: '50x30' });
  const rows = await auditOf('إعدادات الملصقات');
  assert.equal(rows.length, was + 1);
  assert.equal(rows.map((r) => r.det).find((d) => /50x30/.test(d)), 'labels_on: 0 ← 1 · label_size: 40x25 ← 50x30');
  await applied(O, 'labels.set', { on: true, size: '50x30' });
  await applied(O, 'labels.set', {});
  assert.equal((await auditOf('إعدادات الملصقات')).length, was + 1, 'no line for a change of nothing');
});

test('label.printed: the owner and the seller; the count, the time and who; bad lists and unknown pieces refuse it all', async () => {
  await rejected(Ac, 'label.printed', { item_ids: ['lbl-item-1'] }, 'FORBIDDEN');
  const t0 = Date.now();
  await applied(Sl, 'label.printed', { item_ids: ['lbl-item-1', 'lbl-item-2', 'lbl-item-1'] });
  let p = await printed(Ac);
  assert.deepEqual(p.map((r) => [r.item_id, r.n, r.by]), [['lbl-item-1', 1, 'بائع'], ['lbl-item-2', 1, 'بائع']], 'a piece twice in one list counts once');
  assert.ok(p.every((r) => r.t >= t0 - 1000 && r.t <= Date.now()));
  await applied(O, 'label.printed', { item_ids: ['lbl-item-2'] });
  p = await printed();
  assert.deepEqual(p.map((r) => [r.item_id, r.n, r.by]), [['lbl-item-1', 1, 'بائع'], ['lbl-item-2', 2, 'مالك']], 'a reprint adds one and keeps who printed last');
  assert.equal(await rejected(O, 'label.printed', { item_ids: ['lbl-item-3', 'no-such-item'] }, 'NOT_FOUND'), 'القطعة غير موجودة');
  for (const item_ids of [[], undefined, 'lbl-item-3', [''], ['x'.repeat(81)], [3], [null], Array.from({ length: 501 }, (_, i) => 'lbl-many-' + i)]) {
    assert.equal(await rejected(O, 'label.printed', { item_ids }), 'قائمة القطع غير صالحة (1 إلى 500 معرّف)');
  }
  assert.deepEqual((await printed()).map((r) => r.item_id), ['lbl-item-1', 'lbl-item-2'], 'nothing written by a refused operation (lbl-item-3 too)');
  const a = await auditOf('طباعة ملصق');
  assert.deepEqual(a.map((r) => r.det).sort(), ['1 · خاتم 2', '2 · خاتم 1، خاتم 2'].sort());
  await applied(O, 'labels.set', { on: false });
  await applied(Sl, 'label.printed', { item_ids: ['lbl-item-3'] });
  assert.equal((await printed()).length, 3, 'accepted while labels are off (printed before they were turned off, offline)');
});

test('another store sees neither the settings nor the printed pieces, and cannot record a piece of this store', async () => {
  assert.deepEqual([await settings(B), await printed(B)], [DEF, []]);
  assert.equal(await rejected(B, 'label.printed', { item_ids: ['lbl-item-1'] }, 'NOT_FOUND'), 'القطعة غير موجودة');
  await applied(B, 'labels.set', { on: true, dx: 12 });
  assert.equal((await settings()).dx, 0, 'this store is unchanged');
});

test('an older database gets the five columns with their defaults, and the table, when it is opened', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'labels-')), file = path.join(dir, 'old.db');
  try {
    const raw = new DatabaseSync(file);
    raw.exec(dbjs.SCHEMA.replace(/CREATE TABLE IF NOT EXISTS item_labels\([^;]*\);/, ''));
    raw.exec("INSERT INTO stores(id,name,created_at) VALUES('old','متجر قديم',1)");
    assert.equal(raw.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='item_labels'").get().n, 0);
    raw.close();
    const d = await dbjs.open(file);
    assert.deepEqual({ ...d.prepare("SELECT labels_on,label_size,label_code,label_dpi,label_dx FROM stores WHERE id='old'").get() },
      { labels_on: 0, label_size: '40x25', label_code: 'auto', label_dpi: 203, label_dx: 0 });
    assert.equal(d.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='item_labels'").get().n, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
