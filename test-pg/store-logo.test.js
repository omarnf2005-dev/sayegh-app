'use strict';
// L.1 (plans/logo-plan.md; the owner's ask of 2027-01-01 with the coordinator's technical calls): the store's optional logo.
// What it proves, on SQLite through the real HTTP paths, and the PostgreSQL half on the migrated database:
//  1. parse(): PNG, JPEG and WebP (VP8, VP8L, VP8X) read their dimensions from the file header; the declared type must match the
//     bytes; SVG, GIF, text or loose base64 are refused (400 LOGO_INVALID); over 100 KB or over the character bound is 413
//     LOGO_TOO_BIG before any decoding; a side over 512 or under 16 pixels is refused;
//  2. POST /store-logo: the owner alone (seller and accountant 403); the same image twice writes once; '' removes it; each change is
//     one audit line with the size and the version, never the image;
//  3. GET /store-logo: every role of the store; the bytes with their type, nosniff, ETag; 304 on If-None-Match; a year's immutable
//     cache only with ?v=<version>; 404 without a logo; another store never sees it; /invoice-info carries the version and the
//     three toggles; the toggles change through invoice_info.set, as booleans only, with one audit word;
//  4. the row is never deleted (trigger), and on PostgreSQL the application role has no DELETE, the bytes round-trip as bytea.
// Needs DATABASE_URL for the PostgreSQL half (npm run test:pg). Separate from `npm test` (the 412 stay untouched).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const L = require('../lib/domain/logo.ts');
const { clientOf } = require('../lib/db/client-of.ts');
const { withStore } = require('../lib/db/store-context.ts');
const { withDb } = require('./lib/ops-pg.js');

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const le = (n, k) => { const b = Buffer.alloc(k); b.writeUIntLE(n, 0, k); return b; };
const pad = (n) => Buffer.alloc(n, 7);
const png = (w, h, extra = 40) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), u32(13), Buffer.from('IHDR'), u32(w), u32(h), Buffer.from([8, 6, 0, 0, 0]), u32(0), pad(extra)]);
const jpeg = (w, h) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), u16(16), pad(14), Buffer.from([0xff, 0xc0]), u16(17), Buffer.from([8]), u16(h), u16(w), pad(12), Buffer.from([0xff, 0xd9])]);
const riff = (chunk, body) => Buffer.concat([Buffer.from('RIFF'), le(4 + 8 + body.length, 4), Buffer.from('WEBP'), Buffer.from(chunk), le(body.length, 4), body]);
const vp8x = (w, h) => riff('VP8X', Buffer.concat([Buffer.from([0x10, 0, 0, 0]), le(w - 1, 3), le(h - 1, 3), pad(8)]));
const vp8 = (w, h) => riff('VP8 ', Buffer.concat([Buffer.from([0, 0, 0, 0x9d, 0x01, 0x2a]), le(w, 2), le(h, 2), pad(10)]));
const vp8l = (w, h) => { const v = (w - 1) | ((h - 1) << 14); return riff('VP8L', Buffer.concat([Buffer.from([0x2f]), le(v, 4), pad(10)])); };
const url = (mime, b) => `data:${mime};base64,${b.toString('base64')}`;

let db, srv, base, O, Sl, Ac, B, SID;
async function call(method, p, token, body, headers = {}) {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const buf = Buffer.from(await r.arrayBuffer()), type = r.headers.get('content-type') || '';
  return { s: r.status, h: r.headers, buf, ...(type.startsWith('application/json') && buf.length ? JSON.parse(buf.toString()) : {}) };
}
let n = 0;
async function push(token, payload) {
  const r = await call('POST', '/sync/push', token, { device: 'd', ops: [{ op_id: `op-logo-${++n}`, type: 'invoice_info.set', payload, t: Date.now() }] });
  assert.equal(r.s, 200);
  return r.results[0];
}
const auditOf = async (type) => (await call('GET', '/audit?type=' + encodeURIComponent(type), O)).rows.map((r) => r.det);
const UP = 'رفع شعار المحل', DEL = 'حذف شعار المحل';

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  const reg = await call('POST', '/auth/register', null, { store_name: 'متجر الشعار', name: 'مالك', password: 'password-1', password_confirm: 'password-1' });
  SID = reg.store_id;
  O = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'مالك', password: 'password-1' })).token;
  await call('POST', '/users', O, { name: 'بائع', role: 'seller', password: 'password-2' });
  Sl = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'بائع', password: 'password-2' })).token;
  await call('POST', '/users', O, { name: 'محاسب', role: 'accountant', password: 'password-3' });
  Ac = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'محاسب', password: 'password-3' })).token;
  const regB = await call('POST', '/auth/register', null, { store_name: 'متجر آخر', name: 'مالك ب', password: 'password-4', password_confirm: 'password-4' });
  B = (await call('POST', '/auth/login', null, { store_id: regB.store_id, name: 'مالك ب', password: 'password-4' })).token;
});
after(async () => { await new Promise((r) => srv.close(r)); });

test('parse(): the dimensions from each header, the type from the bytes, the size and character bounds, nothing else', () => {
  for (const [mime, b, w, h] of [['image/png', png(512, 128), 512, 128], ['image/jpeg', jpeg(300, 200), 300, 200], ['image/webp', vp8x(512, 512), 512, 512],
    ['image/webp', vp8(64, 48), 64, 48], ['image/webp', vp8l(200, 100), 200, 100]]) {
    const r = L.parse(url(mime, b));
    assert.deepEqual([r.mime, r.w, r.h, r.bytes.length, r.hash.length], [mime, w, h, b.length, 16], mime);
  }
  const code = (f) => { try { f(); } catch (e) { return [e.status, e.code, e.message]; } return null; };
  const INVALID = [400, 'LOGO_INVALID', 'صورة الشعار غير صالحة: PNG أو JPEG أو WebP بين 16 و512 بكسل'];
  assert.deepEqual(code(() => L.parse(url('image/jpeg', png(64, 64)))), INVALID, 'a PNG declared as JPEG');
  assert.deepEqual(code(() => L.parse(url('image/png', jpeg(64, 64)))), INVALID, 'a JPEG declared as PNG');
  assert.deepEqual(code(() => L.parse(url('image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')))), INVALID, 'SVG');
  assert.deepEqual(code(() => L.parse(url('image/gif', Buffer.from('GIF89a' + 'x'.repeat(20))))), INVALID, 'GIF');
  assert.deepEqual(code(() => L.parse('data:image/png;base64,' + png(64, 64).toString('base64') + '\n')), INVALID, 'text after the base64');
  assert.deepEqual(code(() => L.parse('data:image/png;base64,iVBORw0KGgo=A')), INVALID, 'loose base64');
  assert.deepEqual(code(() => L.parse(url('image/png', Buffer.from('not a png at all, just text')))), INVALID, 'text as PNG');
  assert.deepEqual(code(() => L.parse(url('image/png', png(513, 64)))), INVALID, 'a side over 512');
  assert.deepEqual(code(() => L.parse(url('image/png', png(64, 15)))), INVALID, 'a side under 16');
  assert.deepEqual(code(() => L.parse(42)), INVALID, 'not a string');
  const TOO_BIG = [413, 'LOGO_TOO_BIG', 'صورة الشعار أكبر من الحد المسموح (100 كيلوبايت)'];
  assert.doesNotThrow(() => L.parse(url('image/png', png(64, 64, L.MAX_BYTES - 33))), 'exactly 100 KB');
  assert.deepEqual(code(() => L.parse(url('image/png', png(64, 64, L.MAX_BYTES - 32)))), TOO_BIG, 'one byte over');
  assert.deepEqual(code(() => L.parse('data:image/png;base64,' + 'A'.repeat(L.MAX_CHARS))), TOO_BIG, 'over the character bound, before decoding');
});

test('POST /store-logo: the owner alone; once for the same image; removal; one audit line each, never the image', async () => {
  const img = png(256, 64), v = L.parse(url('image/png', img)).hash;
  for (const t of [Sl, Ac]) assert.equal((await call('POST', '/store-logo', t, { logo: url('image/png', img) })).s, 403);
  assert.equal((await call('POST', '/store-logo', null, { logo: url('image/png', img) })).s, 401);
  const bad = await call('POST', '/store-logo', O, { logo: url('image/jpeg', img) });
  assert.deepEqual([bad.s, bad.error, bad.key], [400, 'LOGO_INVALID', 'logo.invalid']);
  assert.deepEqual(await auditOf(UP), [], 'a refusal writes nothing');
  let r = await call('POST', '/store-logo', O, { logo: url('image/png', img) });
  assert.deepEqual([r.s, r.hash, r.size], [200, v, img.length]);
  r = await call('POST', '/store-logo', O, { logo: url('image/png', img) });
  assert.deepEqual([r.s, r.hash], [200, v], 'the same image again');
  const ups = await auditOf(UP);
  assert.deepEqual(ups, [`256\u00d764 \u00b7 ${img.length} B \u00b7 ${v}`], 'one line, with the size and the version');
  assert.ok(!ups[0].includes(img.toString('base64').slice(0, 20)), 'never the image');
  assert.equal((await call('GET', '/invoice-info', Sl)).logo.ver, v);
  r = await call('POST', '/store-logo', O, { logo: '' });
  assert.deepEqual([r.s, r.hash, r.size], [200, '', 0]);
  assert.deepEqual(await auditOf(DEL), [v]);
  r = await call('POST', '/store-logo', O, { logo: '' });
  assert.equal((await auditOf(DEL)).length, 1, 'removing nothing writes nothing');
  assert.equal((await call('GET', '/invoice-info', O)).logo.ver, '');
  const big = await call('POST', '/store-logo', O, { logo: 'data:image/png;base64,' + 'A'.repeat(140000) });
  assert.deepEqual([big.s, big.error], [413, 'TOO_BIG'], 'the router refuses a body over 140 KB before reading it');
});

test('GET /store-logo: every role; type, nosniff, ETag and 304; the immutable cache with ?v only; 404 without; another store never', async () => {
  const img = vp8x(128, 128), v = L.parse(url('image/webp', img)).hash;
  assert.equal((await call('POST', '/store-logo', O, { logo: url('image/webp', img) })).s, 200);
  for (const t of [O, Sl, Ac]) {
    const r = await call('GET', '/store-logo', t);
    assert.equal(r.s, 200);
    assert.deepEqual(r.buf, img, 'the same bytes');
    assert.deepEqual([r.h.get('content-type'), r.h.get('x-content-type-options'), r.h.get('etag'), r.h.get('cache-control')], ['image/webp', 'nosniff', `"${v}"`, 'private, no-cache']);
  }
  const imm = await call('GET', '/store-logo?v=' + v, Sl);
  assert.equal(imm.h.get('cache-control'), 'private, max-age=31536000, immutable');
  assert.equal((await call('GET', '/store-logo?v=old', Sl)).h.get('cache-control'), 'private, no-cache', 'an old version is not cached for a year');
  const nm = await call('GET', '/store-logo', Sl, null, { 'if-none-match': `"${v}"` });
  assert.deepEqual([nm.s, nm.buf.length, nm.h.get('etag')], [304, 0, `"${v}"`]);
  assert.equal((await call('GET', '/store-logo', Sl, null, { 'if-none-match': '"other"' })).s, 200);
  const other = await call('GET', '/store-logo', B);
  assert.deepEqual([other.s, other.error, other.key], [404, 'NO_LOGO', 'logo.none'], 'another store has none and sees none');
  assert.equal((await call('GET', '/invoice-info', B)).logo.ver, '');
  assert.equal((await call('GET', '/store-logo', null)).s, 401);
});

test('the toggles: invoice_info.set, booleans only, the owner alone, one audit word; defaults on, on, off', async () => {
  assert.deepEqual((await call('GET', '/invoice-info', B)).logo, { ver: '', docs: true, header: true, grey: false });
  const no = await push(Sl, { logo_grey: true });
  assert.deepEqual([no.status, no.code], ['rejected', 'FORBIDDEN']);
  const bad = await push(O, { logo_docs: 'yes' });
  assert.deepEqual([bad.status, bad.message], ['rejected', 'إظهار الشعار: نعم أو لا']);
  assert.equal((await push(O, { logo_docs: false, logo_header: false, logo_grey: true })).status, 'applied');
  const got = (await call('GET', '/invoice-info', Ac)).logo;
  assert.deepEqual([got.docs, got.header, got.grey], [false, false, true]);
  const lines = await auditOf('معلومات الفاتورة');
  assert.deepEqual(lines, ['إظهار الشعار'], 'one word for the three');
  assert.equal((await push(O, { logo_docs: false })).status, 'applied');
  assert.equal((await auditOf('معلومات الفاتورة')).length, 1, 'nothing changed, no line');
});

test('the row is never deleted (SQLite), and the export carries it without the image being lost', async () => {
  const sid = SID;
  await assert.rejects(withStore(sid, () => clientOf(db).run('DELETE FROM store_logos WHERE store_id=?', [sid])), /never deleted/);
  const { SPEC } = require('../lib/domain/export.ts');
  assert.deepEqual(SPEC.store_logos.cols, ['mime', 'bytes', 'ver', 'size', 'updated_at']);
  const out = SPEC.store_logos.map({ mime: 'image/png', bytes: Buffer.from([1, 2, 3]), ver: 'v', size: 3, updated_at: 1 });
  assert.equal(out.bytes, 'AQID', 'base64 in the file');
});

test('PostgreSQL: save and read round-trip the bytes as bytea; the application role has no DELETE; the trigger refuses it', async () => {
  await withDb(async ({ ha, sql }) => {
    const img = jpeg(120, 80);
    const r = await L.save(ha, 'S1', 'المالك', url('image/jpeg', img), 1000);
    assert.equal(r.size, img.length);
    const got = await withStore('S1', () => L.read(ha, 'S1'));
    assert.deepEqual([got.mime, Buffer.compare(got.bytes, img), got.hash], ['image/jpeg', 0, r.hash]);
    const [st] = await sql`SELECT logo_ver, logo_docs, logo_header, logo_grey FROM stores WHERE id = 'S1'`;
    assert.deepEqual(st, { logo_ver: r.hash, logo_docs: 1, logo_header: 1, logo_grey: 0 });
    const [p] = await sql`SELECT has_table_privilege('dhahab_app', 'store_logos', 'DELETE') d, has_table_privilege('dhahab_app', 'store_logos', 'UPDATE') u`;
    assert.deepEqual([p.d, p.u], [false, true]);
    await assert.rejects(sql`DELETE FROM store_logos WHERE store_id = 'S1'`, /never deleted/);
    await L.save(ha, 'S1', 'المالك', '', 2000);
    const [row] = await sql`SELECT mime, bytes, ver, size FROM store_logos WHERE store_id = 'S1'`;
    assert.deepEqual(row, { mime: '', bytes: null, ver: '', size: 0 }, 'removed: the row stays, empty');
    await assert.rejects(sql`UPDATE store_logos SET mime = 'image/png' WHERE store_id = 'S1'`, /check/i, 'the CHECK keeps an empty row empty');
  }, { items: [] });
});
