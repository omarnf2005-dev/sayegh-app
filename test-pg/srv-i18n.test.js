'use strict';
// L.11 (docs/migration-plan.md «17. L»): رسائل الخادم بالرمز. Separate from `npm test` (the 412 stay untouched). What it proves:
//  1. the catalogue lib/i18n/srv-ar.ts: every text trimmed and Arabic, every key used by the server code (srv('…') or SRV['…']),
//     every key the code names exists;
//  2. srv(): the text is the catalogue's; carry() copies the key (and the slots) to an error whose message stays the Arabic
//     text; srvFields() gives { key, vars } or nothing;
//  3. on the live server (SQLite): an error the router raises carries message (as before) plus key; the public API (/api/v1/)
//     answers as before, without key; «JSON غير صالح» stays without key (its whole body is fixed by test8.js);
//  4. the ratchet: Arabic text lines (comments aside) in each server file outside lib/i18n/ are exactly the counts in
//     test-pg/fixtures/srv-i18n-ratchet.json (`node test-pg/lib/srv-i18n-count.cjs --write` after moving texts). Some stay on
//     purpose (logs, start-up refusals, stored values, public HTML pages), so it is a bound, not a goal of zero.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { SRV } = require('../lib/i18n/srv-ar.ts');
const S = require('../lib/i18n/srv.ts');
const { counts, files, FIXTURE, ROOT } = require('./lib/srv-i18n-count.cjs');

const USE = /\b(?:srv|gerr|keyed)\(\s*'([\w.]+)'|\bSRV\[\s*'([\w.]+)'\s*\]/g;
const used = () => {
  const out = new Map();
  for (const p of files()) {
    for (const m of fs.readFileSync(p, 'utf8').matchAll(USE)) { const k = m[1] || m[2]; if (!out.has(k)) out.set(k, path.relative(ROOT, p)); }
  }
  // lib/domain/capabilities.ts (no import) names its keys as 'caps.' + the CAP_MSG name
  for (const k of Object.keys(require('../lib/domain/capabilities.ts').CAP_MSG)) if (!out.has('caps.' + k)) out.set('caps.' + k, 'lib/domain/capabilities.ts');
  return out;
};

test('the catalogue: trimmed Arabic texts, each key used by the server, each used key in the catalogue', () => {
  const u = used();
  for (const [k, v] of Object.entries(SRV)) {
    assert.ok(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/.test(k), `key form: ${k}`);
    assert.equal(v, v.trim(), `trimmed: ${k}`);
    assert.ok(/[\u0600-\u06FF]/.test(v), `Arabic: ${k}`);
    assert.ok(u.has(k), `unused key: ${k}`);
  }
  for (const [k, f] of u) assert.ok(Object.prototype.hasOwnProperty.call(SRV, k), `${f} names a missing key: ${k}`);
});

test('srv(), carry() and srvFields()', () => {
  const k = Object.keys(SRV)[0];
  const m = S.srv(k);
  assert.equal(String(m), SRV[k]);
  assert.equal(m.key, k);
  const e = new Error(m); S.carry(e, m);
  assert.equal(e.message, SRV[k], 'the message stays the Arabic text');
  assert.equal(typeof e.message, 'string');
  assert.deepEqual(S.srvFields(e), { key: k });
  const e2 = new Error('نص'); S.carry(e2, 'نص');
  assert.deepEqual(S.srvFields(e2), {}, 'a plain message carries nothing');
  assert.deepEqual(S.srvFields(null), {});
});

test('the engine (pure, no import) carries keys whose catalogue texts give its messages word for word', () => {
  const E = require('../lib/domain/engine.ts');
  const got = [];
  const grab = (fn) => { try { fn(); } catch (e) { got.push(e); } };
  grab(() => E.checkPayment({ pay: 'deferred', received: true }));
  grab(() => E.checkPayment({ pay: 'cash', received: false }));
  grab(() => E.checkPayment({ pay: 'card', received: true, card: '' }));
  grab(() => E.checkNoNetting({ diff: 1 }));
  grab(() => E.checkSaleItems([{ status: E.BLOCKED[0] }]));
  grab(() => E.checkSaleItems([{ status: E.BLOCKED[0], note: 'ملاحظة' }]));
  grab(() => E.checkSaleItems([{ status: 'جديد', origin: 'كسر' }]));
  grab(() => E.priceItem({ w: 1 }, 0, 0, 0));
  assert.ok(got.length >= 7, 'the engine threw ' + got.length);
  for (const e of got) {
    assert.equal(typeof e.key, 'string', e.message);
    assert.equal(String(S.srv(e.key, e.vars)), e.message, e.key);
  }
});

test('capability refusals (no import) keep their result as it was, with a hidden key whose catalogue text is the message', () => {
  const { capabilities, assertCan } = require('../lib/domain/capabilities.ts');
  const T0 = Date.UTC(2026, 0, 1);
  const seen = [];
  for (const [sub, status] of [[null, 'none'], [{ kind: 'paid', cancel_at_period_end: 0, period_end: T0 - 1 }, 'grace'], [{ kind: 'partner' }, 'active'], [{ kind: 'paid', suspended: 1 }, 'active']]) {
    for (const c of Object.values(capabilities(sub, { status }, T0))) if (!c.ok) seen.push(c);
  }
  assert.ok(seen.length >= 4, 'refusals seen: ' + seen.length);
  for (const c of seen) {
    assert.ok(!Object.keys(c).includes('key'), 'the key is not enumerable');
    assert.equal(SRV[c.key], c.message, c.key);
  }
  const caps = capabilities(null, { status: 'none' }, T0);
  assert.throws(() => assertCan(caps, 'cancel', class extends Error { constructor(code, m) { super(m); this.code = code; } }), (e) => e.key === 'caps.not_paid' && e.message === SRV['caps.not_paid']);
});

let db, server, base, dir;
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srv-i18n-'));
  const web = path.join(dir, 'web'); fs.mkdirSync(web, { recursive: true });
  fs.writeFileSync(path.join(web, 'index.html'), '<!doctype html><html lang="ar" dir="rtl"><body></body></html>');
  db = await require('../db.js').open(':memory:');
  const { createApp } = require('../server.js');
  server = http.createServer(createApp(db, { archiveDir: path.join(dir, 'archives'), uploadDir: path.join(dir, 'uploads'), googleClientId: '', webDir: web }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  if (db && db.close) await db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
const call = async (method, p, raw, headers = {}) => {
  const r = await fetch(base + p, { method, headers: { ...(raw !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: raw });
  return { s: r.status, j: await r.json().catch(() => null) };
};

test('the live server: message as before plus key; the public API and «JSON غير صالح» without key', async () => {
  const nf = await call('GET', '/no/such/path');
  assert.deepEqual({ s: nf.s, ...nf.j }, { s: 404, error: 'NOT_FOUND', message: 'غير موجود', key: 'http.not_found' });
  const bad = await call('POST', '/auth/login', '{');
  assert.deepEqual({ s: bad.s, ...bad.j }, { s: 400, error: 'INVALID', message: 'JSON غير صالح' });
  const pub = await call('GET', '/api/v1/prices', undefined, { authorization: 'Bearer not-a-key' });
  assert.deepEqual({ s: pub.s, ...pub.j }, { s: 401, error: 'AUTH', message: 'مفتاح API غير صالح' });
  // last: the server answers before reading the whole body, so this connection is not reused
  const big = await call('POST', '/auth/login', JSON.stringify({ x: 'x'.repeat(200_000) }));
  assert.deepEqual({ s: big.s, ...big.j }, { s: 413, error: 'TOO_BIG', message: 'الطلب كبير', key: 'http.too_big' });
});

test('the ratchet: Arabic text lines outside lib/i18n/ in the server code are the fixture\'s counts, file by file', () => {
  const want = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')), got = counts();
  const grew = Object.keys(got).filter((f) => got[f] > (want[f] || 0)).map((f) => `${f}: ${want[f] || 0} → ${got[f]}`);
  assert.deepEqual(grew, [], 'Arabic text added in the server code: put it in lib/i18n/srv-ar.ts and use srv()');
  const fell = Object.keys(want).filter((f) => (got[f] || 0) < want[f]).map((f) => `${f}: ${want[f]} → ${got[f] || 0}`);
  assert.deepEqual(fell, [], 'fewer lines than the fixture: run node test-pg/lib/srv-i18n-count.cjs --write');
});
