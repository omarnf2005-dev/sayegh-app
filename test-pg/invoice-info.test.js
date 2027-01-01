'use strict';
// INV.1 (docs/migration-plan.md «12. INV»; the owner's answers 1 to 4, 8, 22 and 25, 2026-12-29): «معلومات الفاتورة» for each store.
// What it proves, on SQLite through the real HTTP paths, and the PostgreSQL half through applyOp on the migrated database:
//  1. GET /invoice-info for every role: everything empty and nothing shown by default, the Kurdistan switch off; /state is unchanged;
//  2. invoice_info.set: the owner alone; each text at and past its length; markup, a line break and a control character refused with
//     the field's name; the phone's characters; the stamp a small PNG, JPEG or WebP data: URL, and '' removes it; show takes the six keys
//     as booleans only, and what is not sent stays; one bad value refuses the whole operation;
//  3. the audit line «معلومات الفاتورة» names what changed (never the stamp's content), and none when nothing changed;
//  4. another store sees nothing of it; the export carries the eight columns; an older database gets them with their defaults;
//  5. on PostgreSQL the operation writes the eight columns of 0012_invoice_info.sql.
// Needs DATABASE_URL for the PostgreSQL half (npm run test:pg). Separate from `npm test` (the 412 stay untouched).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const Ops = require('../ops');
const { OWNER, withDb } = require('./lib/ops-pg.js');
const { SPEC } = require('../lib/domain/export.ts');

let db, srv, base, O, Sl, Ac, B;
let n = 0;
async function call(method, p, token, body) {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
async function push(token, payload) {
  const op_id = `op-inv-${++n}-${Math.random().toString(36).slice(2, 8)}`;
  const res = await call('POST', '/sync/push', token, { device: 'd', ops: [{ op_id, type: 'invoice_info.set', payload, t: Date.now() }] });
  assert.equal(res.s, 200);
  return res.results[0];
}
const applied = async (payload, t = O) => { const r = await push(t, payload); assert.equal(r.status, 'applied', JSON.stringify(r)); };
const refused = async (payload, message, code = 'INVALID', t = O) => {
  const r = await push(t, payload);
  assert.deepEqual([r.status, r.code, r.message], ['rejected', code, message], JSON.stringify(payload).slice(0, 120));
};
const info = async (t = O) => { const r = await call('GET', '/invoice-info', t); assert.equal(r.s, 200); delete r.s; return r; };
const auditOf = async () => (await call('GET', '/audit?type=' + encodeURIComponent('معلومات الفاتورة'), O)).rows.map((r) => r.det);
const NONE = { address: false, phone: false, license: false, tax_no: false, policy: false, stamp: false };
const DEF = { address: '', phone: '', license: '', tax_no: '', policy: '', stamp: '', show: NONE, kurdistan: false, qr: true, logo: { ver: '', docs: true, header: true, grey: false } }; // L.1: the logo's version and toggles, the image at /store-logo
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  const reg = await call('POST', '/auth/register', null, { store_name: 'متجر الفاتورة', name: 'مالك', password: 'password-1', password_confirm: 'password-1' });
  O = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'مالك', password: 'password-1' })).token;
  await call('POST', '/users', O, { name: 'بائع', role: 'seller', password: 'password-2' });
  Sl = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'بائع', password: 'password-2' })).token;
  await call('POST', '/users', O, { name: 'محاسب', role: 'accountant', password: 'password-3' });
  Ac = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'محاسب', password: 'password-3' })).token;
  const regB = await call('POST', '/auth/register', null, { store_name: 'متجر آخر', name: 'مالك ب', password: 'password-4', password_confirm: 'password-4' });
  B = (await call('POST', '/auth/login', null, { store_id: regB.store_id, name: 'مالك ب', password: 'password-4' })).token;
});
after(async () => { await new Promise((r) => srv.close(r)); });

test('GET /invoice-info: every role reads it, empty and nothing shown by default; /state keeps its shape', async () => {
  for (const t of [O, Sl, Ac]) assert.deepEqual(await info(t), DEF);
  assert.equal((await call('GET', '/invoice-info', null)).s, 401);
  const st = (await call('GET', '/state', O)).store;
  assert.deepEqual(Object.keys(st).filter((k) => /^inv_/.test(k)), [], 'the store in /state keeps its shape');
});

test('invoice_info.set: the owner alone; lengths, markup, lines, the phone, the stamp and show; one bad value refuses it all', async () => {
  await refused({ address: 'بغداد' }, 'لا تملك صلاحية هذه العملية', 'FORBIDDEN', Sl);
  await refused({ address: 'بغداد' }, 'لا تملك صلاحية هذه العملية', 'FORBIDDEN', Ac);
  for (const [key, label, max] of [['address', 'العنوان', 200], ['phone', 'الهاتف', 30], ['license', 'رقم الإجازة', 60], ['tax_no', 'الرقم الضريبي', 60], ['policy', 'سياسة الإرجاع والاستبدال', 200]]) {
    const ok = key === 'phone' ? '0' + '7'.repeat(max - 1) : 'أ'.repeat(max);
    await applied({ [key]: '  ' + ok + '  ' });
    assert.equal((await info())[key], ok, key + ' trimmed, at its length');
    await refused({ [key]: ok + '1' }, `${label}: حتى ${max} حرف`);
    if (key !== 'phone') {
      await refused({ [key]: 'نص <b>عريض</b>' }, label + ': لا يُقبل HTML، اكتب نصاً عادياً');
      await refused({ [key]: 'سطر\nثانٍ' }, label + ': سطر واحد بلا محارف خاصة');
      await refused({ [key]: 'نص\u0007' }, label + ': سطر واحد بلا محارف خاصة');
    }
    await refused({ [key]: 12 }, label + ': نص');
    await applied({ [key]: '' });
    assert.equal((await info())[key], '', key + ': empty clears it');
  }
  for (const ok of ['+964 770 123 4567', '0770-123-4567', '07701234567']) { await applied({ phone: ok }); assert.equal((await info()).phone, ok); }
  for (const bad of ['0770', 'phone 1234', '07701234567x', '++9647701234']) await refused({ phone: bad }, 'الهاتف: أرقام ومسافات وشرطة، و+ في أوله إن شئت');
  await applied({ stamp: PNG });
  assert.equal((await info()).stamp, PNG);
  for (const bad of ['data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,<script>', 'http://x/y.png', 'data:image/png;base64,' + 'A'.repeat(400000), 7])
    await refused({ stamp: bad }, 'ختم المحل: صورة PNG أو JPEG أو WebP صغيرة');
  await refused({ show: { address: 'yes' } }, 'الإظهار غير صالح');
  await refused({ show: { other: true } }, 'الإظهار غير صالح');
  await refused({ show: [true] }, 'الإظهار غير صالح');
  await refused({ kurdistan: 1 }, 'إقليم كوردستان: نعم أو لا');
  await applied({ show: { address: true, stamp: true } });
  await applied({ show: { phone: true } });
  assert.deepEqual((await info()).show, { ...NONE, address: true, stamp: true, phone: true }, 'what is not sent stays');
  const before1 = await info();
  await refused({ address: 'الكرادة', license: 'x'.repeat(61) }, 'رقم الإجازة: حتى 60 حرف');
  assert.deepEqual(await info(), before1, 'nothing written when one value is bad');
  await applied({ address: 'بغداد، الكرادة', kurdistan: true, show: { phone: false } });
  const got = await info();
  assert.deepEqual([got.address, got.kurdistan, got.show.phone, got.show.address], ['بغداد، الكرادة', true, false, true]);
  await applied({ stamp: '' });
  assert.equal((await info()).stamp, '', "'' removes the stamp");
});

test('the audit names what changed, never the stamp itself, and nothing when nothing changed; another store sees none of it', async () => {
  const was = (await auditOf()).length;
  await applied({ tax_no: 'TX-1', stamp: PNG, show: { tax_no: true } });
  const det = (await auditOf())[0];
  assert.equal(det, 'الرقم الضريبي · ختم المحل · الإظهار');
  assert.ok(!det.includes('base64'));
  await applied({ tax_no: 'TX-1', stamp: PNG, show: { tax_no: true } });
  assert.equal((await auditOf()).length, was + 1, 'no line when nothing changed');
  assert.deepEqual(await info(B), DEF, 'another store');
});

test('the export carries the eight columns; an older database gets them with their defaults', async () => {
  const cols = ['inv_address', 'inv_phone', 'inv_license', 'inv_tax_no', 'inv_policy', 'inv_stamp', 'inv_show', 'inv_kurdistan'];
  for (const c of cols) assert.ok(SPEC.stores.cols.includes(c), c);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'invinfo-')), file = path.join(dir, 'old.db');
  try {
    const raw = new DatabaseSync(file);
    raw.exec(dbjs.SCHEMA);
    raw.exec("INSERT INTO stores(id,name,created_at) VALUES('old','متجر قديم',1)");
    raw.close();
    const d = await dbjs.open(file);
    assert.deepEqual({ ...d.prepare(`SELECT ${cols.join(',')} FROM stores WHERE id='old'`).get() },
      { inv_address: '', inv_phone: '', inv_license: '', inv_tax_no: '', inv_policy: '', inv_stamp: '', inv_show: '{}', inv_kurdistan: 0 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('PostgreSQL: invoice_info.set writes the eight columns of 0012_invoice_info.sql', async () => {
  await withDb(async ({ ha, sql }) => {
    const r = await Ops.applyOp(ha, { store: 'S1', user: OWNER }, { op_id: 'op-inv-pg-1', type: 'invoice_info.set', t: Date.now(), payload: { address: 'أربيل', phone: '0750 123 4567', license: 'L-9', tax_no: 'T-9', policy: 'الاستبدال خلال 7 أيام', stamp: PNG, show: { address: true, policy: true }, kurdistan: true } });
    assert.equal(r.status, 'applied', JSON.stringify(r));
    const [row] = await sql`SELECT inv_address, inv_phone, inv_license, inv_tax_no, inv_policy, inv_stamp, inv_show, inv_kurdistan FROM stores WHERE id = 'S1'`;
    assert.deepEqual({ ...row, inv_show: JSON.parse(row.inv_show) }, { inv_address: 'أربيل', inv_phone: '0750 123 4567', inv_license: 'L-9', inv_tax_no: 'T-9', inv_policy: 'الاستبدال خلال 7 أيام', inv_stamp: PNG,
      inv_show: { address: true, phone: false, license: false, tax_no: false, policy: true, stamp: false }, inv_kurdistan: 1 });
  }, { items: [] });
});
