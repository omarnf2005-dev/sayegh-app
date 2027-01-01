'use strict';
// P3-S.4 (docs/migration-plan.md «P3-S: PR plan»): d6, the owner's explicit decision of 2026-12-25: «يُمنع صاحب المحل وحده من التعديل
// حتى يوافق». While a legal document the platform published asking for re-acceptance waits for the store (legal.pendingFor with
// requires_reacceptance, as /legal/status shows it), what it proves:
//  1. every store POST route of the route table, sent by the owner, is refused with 403 LEGAL_REACCEPT_REQUIRED and its message, except
//     what the owner needs to accept or to run the subscription and its data (auth, legal, subscription, payments, refunds, export) and
//     /sync/push, which is never refused for the terms (an owner's operation still applies); GET is never refused;
//  2. the seller and the accountant go on (their writes are not refused for it);
//  3. accepting through /legal/accept lifts it at once; a new version that does not ask for re-acceptance does not set it, even for a
//     store that never accepted (as test9.js registers before the documents); read-only (402) still comes first.
// SQLite in memory, no database server needed; run with test:pg (separate from the 412).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const B = require('../billing');
const TABLE = require('./fixtures/routes.json');

const MSG = 'نُشرت شروط جديدة تنتظر موافقتك — راجعها ووافق عليها لمتابعة التعديل. البيع والمزامنة مستمرّان';
const ALLOW = ['/auth/', '/legal/', '/subscription', '/payments', '/refunds', '/export/', '/sync/push', '/messages']; // P4-S.2: reading and dismissing the platform's messages
let db, srv, base, dir, n = 0;
const call = async (method, p, token, body) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* */ }
  return { s: r.status, j, text };
};
const login = async (store, name, password) => (await call('POST', '/auth/login', null, { store_id: store, name, password })).j.token;
/** A store by the real sign-up (it accepts the published terms and privacy), with an owner, a seller and an accountant. */
const newStore = async () => {
  const pw = 'owner-pass-1', reg = (await call('POST', '/auth/register', null, { store_name: 'متجر الشروط ' + (++n), name: 'المالك', password: pw, password_confirm: pw, accept_legal: true })).j;
  const owner = await login(reg.store_id, 'المالك', pw);
  for (const [name, role] of [['البائع', 'seller'], ['المحاسب', 'accountant']]) assert.equal((await call('POST', '/users', owner, { name, role, password: 'staff-pass-1' })).s, 200);
  return { id: reg.store_id, owner, seller: await login(reg.store_id, 'البائع', 'staff-pass-1'), accountant: await login(reg.store_id, 'المحاسب', 'staff-pass-1') };
};
/** Publishes a new version of a document, as the platform panel does (the older one archived). */
const publish = (kind, reaccept) => {
  const v = db.prepare('SELECT MAX(version) v FROM legal_documents WHERE kind=?').get(kind).v + 1;
  db.prepare("UPDATE legal_documents SET status='archived' WHERE kind=? AND status='published'").run(kind);
  db.prepare("INSERT INTO legal_documents(id,kind,version,title,body,status,requires_reacceptance,published_at,created_at) VALUES(?,?,?,?,?,'published',?,?,?)")
    .run(crypto.randomUUID(), kind, v, 'شروط ' + v, 'نص ' + v, reaccept ? 1 : 0, Date.now(), Date.now());
  return v;
};
const refused = (r) => r.s === 403 && r.j && r.j.error === 'LEGAL_REACCEPT_REQUIRED';
const op = (type, payload) => ({ op_id: 'op-' + crypto.randomUUID(), type, payload, t: Date.now() });

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3s4-'));
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db, { archiveDir: path.join(dir, 'archives'), uploadDir: path.join(dir, 'uploads'), googleClientId: '' }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => { await new Promise((r) => srv.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });

test('with a document waiting: every owner POST route is refused but the allowed ones and /sync/push; GET is never refused', async () => {
  const s = await newStore();
  assert.deepEqual((await call('GET', '/legal/status', s.owner)).j.pending, [], 'nothing waits after sign-up');
  // L2: POST /auth/logout ends the owner's session, so it is sent once, last, below
  const posts = TABLE.store.filter((r) => r.method === 'POST' && !r.open && r.roles.includes('owner') && r.path !== '/auth/logout').map((r) => r.path);
  for (const p of posts) assert.ok(!refused(await call('POST', p, s.owner, {})), p + ': not refused before a new version');
  const v = publish('terms', true);
  const st = (await call('GET', '/legal/status', s.owner)).j;
  assert.deepEqual(st.pending.map((d) => [d.kind, d.version]), [['terms', v]]);
  const blocked = [];
  for (const p of posts) {
    const r = await call('POST', p, s.owner, {});
    const allowed = ALLOW.some((x) => p.startsWith(x));
    if (refused(r)) { assert.equal(r.j.message, MSG, p); blocked.push(p); }
    assert.equal(refused(r), !allowed, p + (allowed ? ' is allowed' : ' must be refused') + ': ' + r.text.slice(0, 160));
  }
  assert.deepEqual(blocked, ['/apikeys', '/apikeys/revoke', '/archive/run', '/assistant', '/conflicts/resolve', '/prices/apply-pending', '/prices/source', '/prices/sync-now', '/prices/test', '/store-logo', '/users', '/users/update']); // L.1: /store-logo too
  for (const r of TABLE.store.filter((x) => x.method === 'GET' && !x.open && x.roles.includes('owner') && !/:/.test(x.path))) assert.ok(!refused(await call('GET', r.path, s.owner)), 'GET ' + r.path);
  // /sync/push: never refused for the terms, and an owner's operation still applies (d6)
  const push = await call('POST', '/sync/push', s.owner, { device: 'd1', ops: [op('origin.set', { name: 'تركي', active: true })] });
  assert.equal(push.s, 200, push.text); assert.equal(push.j.results[0].status, 'applied', JSON.stringify(push.j.results[0]));
  const lo = await call('POST', '/auth/logout', s.owner, {});
  assert.ok(!refused(lo) && lo.s === 200, '/auth/logout is allowed with a document waiting: ' + lo.text.slice(0, 160));
});

test('the seller and the accountant go on, and accepting lifts it at once', async () => {
  const s = await newStore();
  const v = publish('privacy', true);
  assert.ok(refused(await call('POST', '/users', s.owner, { name: 'جديد', role: 'seller', password: 'staff-pass-2' })));
  const sp = await call('POST', '/sync/push', s.seller, { device: 'd2', ops: [op('attempt.log', { kind: 'unstamped', item_id: 'x' })] });
  assert.equal(sp.s, 200, sp.text); assert.ok(!refused(sp));
  const as = await call('POST', '/assistant', s.accountant, { q: 'ما مبيعات اليوم' });
  assert.ok(!refused(as), 'the accountant is not held: ' + as.text.slice(0, 120));
  assert.ok(!refused(await call('POST', '/auth/password', s.seller, {})), 'the seller\'s own account');
  // the owner accepts the waiting version, and the next write goes through
  const acc = await call('POST', '/legal/accept', s.owner, { docs: [{ kind: 'privacy', version: v }] });
  assert.equal(acc.s, 200, acc.text);
  assert.deepEqual((await call('GET', '/legal/status', s.owner)).j.pending, []);
  const u = await call('POST', '/users', s.owner, { name: 'جديد', role: 'seller', password: 'staff-pass-2' });
  assert.equal(u.s, 200, u.text);
});

test('a version without re-acceptance holds nothing; a store that never accepted is held; read-only still comes first', async () => {
  const s = await newStore();
  publish('terms', false); publish('privacy', false); // both current versions ask for no re-acceptance
  assert.deepEqual((await call('GET', '/legal/status', s.owner)).j.pending, [], 'accepted v1, the new version asks nothing');
  assert.equal((await call('POST', '/users', s.owner, { name: 'أ', role: 'seller', password: 'staff-pass-3' })).s, 200);
  // a store that never accepted (registered before the documents were published, as in test9.js): /legal/status shows them pending,
  // but the platform did not ask for re-acceptance, so nothing is held; once a version asks for it, the store is held like any other
  const t = await newStore();
  db.prepare('DELETE FROM legal_acceptances WHERE store_id=?').run(t.id); // the test removes what the app never removes
  assert.deepEqual((await call('GET', '/legal/status', t.owner)).j.pending.map((d) => [d.kind, d.requires_reacceptance]).sort(), [['privacy', false], ['terms', false]]);
  assert.equal((await call('POST', '/users', t.owner, { name: 'ب', role: 'seller', password: 'staff-pass-3' })).s, 200, 'not held: no re-acceptance asked');
  publish('privacy', true);
  assert.ok(refused(await call('POST', '/users', t.owner, { name: 'ب2', role: 'seller', password: 'staff-pass-3' })), 'held once a version asks for it');
  // read-only first: 402 before the terms
  const ro = await newStore();
  publish('terms', true);
  db.prepare('UPDATE subscriptions SET trial_ends_at=? WHERE store_id=?').run(Date.now() - B.DAY, ro.id);
  const r = await call('POST', '/users', ro.owner, { name: 'ج', role: 'seller', password: 'staff-pass-3' });
  assert.equal(r.s, 402); assert.equal(r.j.error, 'SUBSCRIPTION_READONLY');
});
