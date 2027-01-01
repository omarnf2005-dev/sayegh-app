'use strict';
// INV.5 (docs/migration-plan.md «12. INV»): the screen's side of «معلومات الفاتورة», in web/src/invoice/info.ts, with no React.
// What it proves:
//  1. infoProblem refuses before the queue exactly what invoice_info.set refuses, with the server's own message, and lets through
//     what it applies: each text at and past its length, markup, a control character, the phone's characters, the stamp;
//  2. infoOf: nothing read is the empty default; what GET /invoice-info gave for this store, with the queued invoice_info.set of this
//     store on top, in order; another store's saved info or queued operation is not this store's; a payload the server would refuse
//     changes nothing on the device;
//  3. printed: only what is written and shown goes on the invoice;
//  4. pullInvoiceInfo writes the dhahab_invinfo_v1 key for the session's store and nothing in dhahab_client_v1, and writes nothing if
//     the store changed while reading.
// Needs DATABASE_URL only because test:pg asks it of every file (this one runs on SQLite).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const C = require('../web/src/client/index.ts');
const I = require('../web/src/invoice/info.ts');

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };
let db, srv, base, O, SID, n = 0;
async function call(method, p, token, body) {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return r.json();
}
async function server(payload) {
  const res = await call('POST', '/sync/push', O, { device: 'd', ops: [{ op_id: 'op-iw-' + (++n), type: 'invoice_info.set', payload, t: Date.now() }] });
  const r = res.results[0];
  return r.status === 'applied' ? null : r.message;
}
before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  const reg = await call('POST', '/auth/register', null, { store_name: 'متجر', name: 'مالك', password: 'password-1', password_confirm: 'password-1' });
  SID = reg.store_id;
  O = (await call('POST', '/auth/login', null, { store_id: SID, name: 'مالك', password: 'password-1' })).token;
});
after(() => srv.close());

test('infoProblem refuses what invoice_info.set refuses, with its message, and passes what it applies', async () => {
  const cases = [];
  for (const [k, , max] of I.TEXTS) {
    if (k === 'phone') continue;
    cases.push({ [k]: 'ع'.repeat(max) }, { [k]: 'ع'.repeat(max + 1) }, { [k]: '  ' + 'ع'.repeat(max) + '  ' }, { [k]: '<b>نص</b>' }, { [k]: 'a < b' }, { [k]: 'سطر\nثانٍ' }, { [k]: 'x\u0007' }, { [k]: '' });
  }
  for (const p of ['07701234567', '+964 770 123 4567', '0770-123-4567', '12345', '1234', '+', '0770x123', ' 0770 123 ', '+ 964 770', '0'.repeat(30), '0'.repeat(31), '']) cases.push({ phone: p });
  for (const st of [PNG, '', 'data:image/jpeg;base64,AAAA', 'data:image/webp;base64,AA==', 'data:image/gif;base64,AAAA', 'data:image/png;base64,AA A', 'data:image/png;base64,' + 'A'.repeat(399978), 'data:image/png;base64,' + 'A'.repeat(399979), 'https://x/stamp.png'])
    cases.push({ stamp: st });
  cases.push({ address: 'بغداد', phone: 'خطأ' }, { address: '<p>', phone: 'خطأ' });
  let refusedCount = 0;
  for (const p of cases) {
    const want = await server(p);
    if (want) refusedCount++;
    assert.equal(I.infoProblem(p), want, JSON.stringify(p).slice(0, 100));
  }
  assert.ok(refusedCount >= 25 && refusedCount < cases.length - 15, 'both kinds are exercised: ' + refusedCount + ' of ' + cases.length);
});

test('infoOf: the default, then what was read, then this store\'s queue on top, in order', () => {
  const s = mem();
  C.applyLogin(s, { token: 't', store_id: 'S1', user: { id: 'u', name: 'مالك', role: 'owner' }, store: { id: 'S1', name: 'متجر' } });
  assert.equal(I.infoRead(s), false);
  assert.deepEqual(I.infoOf(s), I.DEFAULT, 'nothing read: empty and nothing shown');
  s.setItem(I.IKEY, JSON.stringify({ sid: 'S2', info: { ...I.DEFAULT, address: 'غيره' } }));
  assert.equal(I.infoRead(s), false, 'another store\'s info is not a read');
  assert.deepEqual(I.infoOf(s), I.DEFAULT);
  s.setItem(I.IKEY, JSON.stringify({ sid: 'S1', info: { ...I.DEFAULT, address: 'بغداد', show: { ...I.DEFAULT.show, address: true } } }));
  assert.equal(I.infoRead(s), true);
  C.enqueue(s, 'invoice_info.set', { phone: ' 0770 123 4567 ', show: { phone: true } });
  C.enqueue(s, 'invoice_info.set', { phone: 'خطأ', address: 'ضائع' }); // the server refuses it whole
  C.enqueue(s, 'invoice_info.set', { stamp: PNG, kurdistan: true, show: { address: false } });
  const o = JSON.parse(s.getItem(C.KEY)); o.outbox.push({ op_id: 'x', type: 'invoice_info.set', sid: 'S2', t: 1, payload: { policy: 'متجر آخر' } }); s.setItem(C.KEY, JSON.stringify(o));
  assert.deepEqual(I.infoOf(s), { address: 'بغداد', phone: '0770 123 4567', license: '', tax_no: '', policy: '', stamp: PNG, show: { address: false, phone: true, license: false, tax_no: false, policy: false, stamp: false }, kurdistan: true, qr: true, logo: I.NO_LOGO });
});

test('printed: only what is written and shown', () => {
  const all = { address: 'بغداد', phone: '0770', license: 'L', tax_no: 'T', policy: 'سياسة', stamp: PNG, kurdistan: false };
  const on = { address: true, phone: true, license: true, tax_no: true, policy: true, stamp: true };
  assert.deepEqual(I.printed({ ...all, show: on }), { lines: ['بغداد', 'هاتف 0770', 'رقم الإجازة L', 'الرقم الضريبي T'], policy: 'سياسة', stamp: PNG, logo: '', grey: false }); // L.2: no logo
  assert.deepEqual(I.printed({ ...all, show: I.DEFAULT.show }), { lines: [], policy: '', stamp: '', logo: '', grey: false }, 'written, not shown');
  assert.deepEqual(I.printed({ ...I.DEFAULT, show: on }), { lines: [], policy: '', stamp: '', logo: '', grey: false }, 'shown, not written');
  assert.deepEqual(I.printed({ ...all, show: { ...I.DEFAULT.show, tax_no: true, policy: true } }), { lines: ['الرقم الضريبي T'], policy: 'سياسة', stamp: '', logo: '', grey: false });
  // L.2: the logo on the documents when it is there and shown, grey when asked
  const lg = { ver: 'v1', docs: true, header: false, grey: true, data: PNG };
  assert.deepEqual(I.printed({ ...all, show: I.DEFAULT.show, logo: lg }), { lines: [], policy: '', stamp: '', logo: PNG, grey: true });
  assert.deepEqual(I.printed({ ...all, show: I.DEFAULT.show, logo: { ...lg, docs: false } }).logo, '', 'hidden from the documents');
});

test('pullInvoiceInfo: its own key for the session\'s store, and nothing if the store changed meanwhile', async () => {
  assert.equal(await server({ address: 'الكرادة', show: { address: true }, kurdistan: true }), null);
  const s = mem();
  C.applyLogin(s, { token: O, store_id: SID, user: { id: 'u', name: 'مالك', role: 'owner' }, store: { id: SID, name: 'متجر' } });
  const before = s.getItem(C.KEY);
  const api = async (m, p) => { assert.deepEqual([m, p], ['GET', '/invoice-info']); return { body: await call('GET', '/invoice-info', O) }; };
  await I.pullInvoiceInfo(s, api);
  assert.equal(s.getItem(C.KEY), before, 'dhahab_client_v1 untouched');
  const got = JSON.parse(s.getItem(I.IKEY));
  assert.equal(got.sid, SID); assert.equal(got.info.address, 'الكرادة'); assert.equal(got.info.show.address, true); assert.equal(got.info.kurdistan, true);
  const t = mem();
  C.applyLogin(t, { token: O, store_id: SID, user: { id: 'u', name: 'مالك', role: 'owner' }, store: { id: SID, name: 'متجر' } });
  const swap = async () => { C.applyLogin(t, { token: 'o', store_id: 'OTHER', user: { id: 'v', name: 'غيره', role: 'owner' }, store: { id: 'OTHER', name: 'آخر' } }); return { body: await call('GET', '/invoice-info', O) }; };
  await I.pullInvoiceInfo(t, swap);
  assert.equal(t.getItem(I.IKEY), null, 'store changed while reading: nothing written');
});

test('L.2 pullInvoiceInfo: the logo image by its version, once; a new version fetches again; a failed fetch is tried at the next sync', async () => {
  const s = mem();
  C.applyLogin(s, { token: 'tok', store_id: 'S9', user: { id: 'u', name: 'مالك', role: 'owner' }, store: { id: 'S9', name: 'متجر' } });
  let ver = 'aaaaaaaaaaaaaaaa', fail = false;
  const api = async () => ({ body: { ...I.DEFAULT, logo: { ver, docs: true, header: true, grey: false } } });
  const asked = [];
  const get = async (v, tok) => { asked.push([v, tok]); if (fail) throw new Error('net'); return 'data:image/webp;base64,' + v; };
  await I.pullInvoiceInfo(s, api, get);
  assert.deepEqual(asked, [['aaaaaaaaaaaaaaaa', 'tok']], 'fetched with the session token');
  assert.deepEqual(I.infoOf(s).logo, { ver, docs: true, header: true, grey: false, data: 'data:image/webp;base64,' + ver });
  await I.pullInvoiceInfo(s, api, get);
  assert.equal(asked.length, 1, 'the same version is not fetched again');
  ver = 'bbbbbbbbbbbbbbbb'; fail = true;
  await I.pullInvoiceInfo(s, api, get);
  assert.deepEqual([I.infoOf(s).logo.ver, I.infoOf(s).logo.data], [ver, ''], 'a new version drops the old image; the failure leaves it empty');
  fail = false;
  await I.pullInvoiceInfo(s, api, get);
  assert.equal(I.infoOf(s).logo.data, 'data:image/webp;base64,' + ver, 'fetched at the next sync');
  ver = '';
  await I.pullInvoiceInfo(s, api, get);
  assert.deepEqual([I.infoOf(s).logo.ver, I.infoOf(s).logo.data, asked.length], ['', '', 3], 'removed: nothing fetched, nothing kept');
  C.enqueue(s, 'invoice_info.set', { logo_docs: false, logo_grey: true });
  assert.deepEqual([I.infoOf(s).logo.docs, I.infoOf(s).logo.grey], [false, true], 'the queued toggles on top');
});
