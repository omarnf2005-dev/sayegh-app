'use strict';
// P4-S.2 (docs/migration-plan.md «P4: PR plan»; phase-4.md items 1, 2, 3, 5 and 6): the platform's messages to the stores, over
// HTTP, with a fixed clock where time matters. What it proves:
//  1. the console: the platform owner writes (draft, publish, edit a draft, cancel, duplicate) and every write is in platform_audit;
//     support and finance read the list and the counts and are refused the writes (403); a store's token never reaches the console;
//  2. the text: plain only (a tag-like "<x" in the title or the body is refused, before anything is written), lengths, kinds, the
//     target (one key: all, plans, states or stores), start and end (UTC milliseconds, the end after the start);
//  3. targeting: all, a plan code, a subscription state and explicit store ids, through the live count and through what each store sees;
//  4. scheduling: a published message shows from starts_at (not one millisecond before) until ends_at (not at it); a draft and a
//     cancelled message never show; the console shows the status computed from the time;
//  5. the store: every role reads its messages; the first read records one delivery per store; read and dismiss are per user and once;
//     a message that does not dismiss refuses it; a message not delivered to the store cannot be read or dismissed; another store's
//     messages never show; the routes work in read-only and while new terms wait for the owner;
//  6. the promo limit (promo_per_day, 1 by default): a second promo waits for the next UTC day, an already delivered promo keeps
//     showing, the other kinds (critical among them) are not counted; the setting is validated (0 to 10);
//  7. the counts per message: targeted now, delivered, read, dismissed.
// SQLite in memory; run with test:pg (separate from the 412).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const B = require('../billing');
const A = require('../admin');
const { subscriberRows } = require('../lib/domain/admin.ts');
const { dayStart } = require('../lib/domain/messages.ts');

const DAY = B.DAY;
let db, srv, base, dir, n = 0, ownerA, support, finance;
// the owner's session is signed at the call's time, so that it holds when a test moves the clock
const own = () => A.makeToken(ownerA, Date.now());
const call = async (method, p, { token, body } = {}) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* */ }
  return { s: r.status, j, text, next: r.headers.get('x-next-cursor') };
};
const ok = async (method, p, token, body) => { const r = await call(method, p, { token, body }); assert.equal(r.s, 200, method + ' ' + p + ': ' + r.text.slice(0, 300)); return r.j; };
const refused = async (method, p, token, body, status, code) => {
  const r = await call(method, p, { token, body }); assert.equal(r.s, status, method + ' ' + p + ': ' + r.text.slice(0, 300)); if (code) assert.equal(r.j.error, code, r.text); return r.j;
};
const newStore = async () => {
  const name = 'متجر الرسائل ' + (++n), pw = 'owner-pass-1';
  const reg = await ok('POST', '/auth/register', null, { store_name: name, name: 'المالك', password: pw, password_confirm: pw, accept_legal: true });
  const login = await ok('POST', '/auth/login', null, { store_id: reg.store_id, name: 'المالك', password: pw });
  const s = { id: reg.store_id, token: login.token };
  // a session is signed for a time: after moving the clock, sign in again at the new time
  s.relog = async () => { s.token = (await ok('POST', '/auth/login', null, { store_id: s.id, name: 'المالك', password: pw })).token; return s.token; };
  return s;
};
const staff = async (s, role) => {
  const name = role + '-' + (++n), pw = 'staff-pass-1';
  await ok('POST', '/users', s.token, { name, role, password: pw });
  return (await ok('POST', '/auth/login', null, { store_id: s.id, name, password: pw })).token;
};
const newAdmin = (role) => A.createAdmin(db, { name: role + '-admin-' + (++n), password: 'admin-pass-12345', role });
const adminTok = async (role) => A.makeToken(await newAdmin(role), Date.now());
const M = (o = {}) => ({ title: 'صيانة مجدولة', body: 'سيتوقف النظام\nساعة واحدة', kind: 'maintenance', ...o });
const post = async (o) => (await ok('POST', '/admin/api/messages', own(), M({ publish: true, ...o }))).message;
const mine = async (x) => ok('GET', '/messages', typeof x === 'string' ? x : await x.relog());
const ids = (r) => r.messages.map((m) => m.id);
const realNow = Date.now;
const at = (t) => { Date.now = () => t; };

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p4s2-'));
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db, { archiveDir: path.join(dir, 'archives'), uploadDir: path.join(dir, 'uploads'), googleClientId: '' }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  ownerA = await newAdmin('owner'); support = await adminTok('support'); finance = await adminTok('finance');
});
after(async () => { Date.now = realNow; await new Promise((r) => srv.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });
const cleanup = () => { Date.now = realNow; db.prepare("UPDATE platform_messages SET status='cancelled'").run(); };

test('the console: the owner writes and every write is audited; support and finance read and are refused writes; a store never reaches it', async (t) => {
  t.after(cleanup);
  const s = await newStore();
  const d = (await ok('POST', '/admin/api/messages', own(), M())).message;
  assert.equal(d.status, 'draft');
  assert.deepEqual(d.target, { all: true });
  assert.equal(d.body, 'سيتوقف النظام\nساعة واحدة', 'a line break is kept');
  const e = (await ok('POST', '/admin/api/messages/' + d.id, own(), M({ title: 'صيانة', kind: 'info' }))).message;
  assert.deepEqual([e.title, e.kind, e.status], ['صيانة', 'info', 'draft']);
  const p = (await ok('POST', `/admin/api/messages/${d.id}/publish`, own())).message;
  assert.equal(p.status, 'active');
  await refused('POST', `/admin/api/messages/${d.id}/publish`, own(), undefined, 400, 'NOT_DRAFT');
  await refused('POST', '/admin/api/messages/' + d.id, own(), M(), 400, 'NOT_DRAFT');
  const c = (await ok('POST', `/admin/api/messages/${d.id}/duplicate`, own())).message;
  assert.deepEqual([c.status, c.title, c.kind], ['draft', 'صيانة', 'info']);
  assert.notEqual(c.id, d.id);
  assert.equal((await ok('POST', `/admin/api/messages/${d.id}/cancel`, own(), { reason: 'خطأ' })).message.status, 'cancelled');
  await refused('POST', `/admin/api/messages/${d.id}/cancel`, own(), {}, 400, 'CANCELLED');
  await refused('POST', '/admin/api/messages/nope/cancel', own(), {}, 404, 'NOT_FOUND');
  const audit = db.prepare("SELECT action, target FROM platform_audit WHERE action LIKE 'message.%' ORDER BY id").all().map((r) => [r.action, r.target]);
  assert.deepEqual(audit, [['message.draft', d.id], ['message.update', d.id], ['message.publish', d.id], ['message.draft', c.id], ['message.cancel', d.id]]);
  for (const tok of [support, finance]) {
    assert.ok((await ok('GET', '/admin/api/messages', tok)).messages.some((m) => m.id === d.id), 'reads the list');
    assert.equal((await ok('GET', '/admin/api/messages/' + d.id, tok)).message.id, d.id);
    assert.equal(typeof (await ok('POST', '/admin/api/messages/target-count', tok, { target: { all: true } })).matched, 'number');
    for (const [p2, b] of [['/admin/api/messages', M()], ['/admin/api/messages/' + c.id, M()], [`/admin/api/messages/${c.id}/publish`, {}], [`/admin/api/messages/${c.id}/cancel`, {}], [`/admin/api/messages/${c.id}/duplicate`, {}]]) {
      await refused('POST', p2, tok, b, 403);
    }
  }
  for (const p2 of ['/admin/api/messages', '/admin/api/messages/' + d.id]) assert.equal((await call('GET', p2, { token: s.token })).s, 401, 'a store token is not an admin session');
});

test('the text: plain only, lengths, kinds, the target and the times are checked before anything is written', async () => {
  const before0 = db.prepare('SELECT COUNT(*) n FROM platform_messages').get().n;
  for (const [o, code] of [[{ title: '<b>عرض</b>' }, 'MARKUP'], [{ body: 'نص <script>x</script>' }, 'MARKUP'], [{ body: 'رابط <a href=x>' }, 'MARKUP'], [{ body: '<!-- x -->' }, 'MARKUP'],
    [{ title: '' }, 'BAD_TEXT'], [{ title: '   ' }, 'BAD_TEXT'], [{ title: 'x'.repeat(121) }, 'BAD_TEXT'], [{ body: 'x'.repeat(2001) }, 'BAD_TEXT'], [{ title: 'سطر\nثانٍ' }, 'BAD_TEXT'],
    [{ body: 'محرف\u0007' }, 'BAD_TEXT'], [{ title: 5 }, 'BAD_TEXT'], [{ kind: 'spam' }, 'BAD_KIND'], [{ target: { all: false } }, 'BAD_TARGET'], [{ target: { plans: [] } }, 'BAD_TARGET'],
    [{ target: { plans: ['pro'], states: ['trial'] } }, 'BAD_TARGET'], [{ target: { states: ['gone'] } }, 'BAD_TARGET'], [{ target: { stores: [1] } }, 'BAD_TARGET'], [{ target: { cities: ['x'] } }, 'BAD_TARGET'],
    [{ target: [] }, 'BAD_TARGET'], [{ starts_at: -1 }, 'BAD_TIME'], [{ starts_at: 1.5 }, 'BAD_TIME'], [{ starts_at: 2 ** 53 }, 'BAD_TIME'], [{ starts_at: '5' }, 'BAD_TIME'],
    [{ starts_at: 100, ends_at: 100 }, 'BAD_TIME'], [{ starts_at: 100, ends_at: 99 }, 'BAD_TIME'], [{ dismissible: 'no' }, 'BAD_REQUEST']]) {
    await refused('POST', '/admin/api/messages', own(), M(o), 400, code);
  }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM platform_messages').get().n, before0, 'nothing written');
  // accepted: a 2 < 3 comparison is not markup; exactly 120 and 2000 characters; CRLF becomes LF
  const pre = 'إذا كان 2 < 3 فـ';
  const m = (await ok('POST', '/admin/api/messages', own(), M({ title: 'x'.repeat(120), body: pre + '\r\n' + 'y'.repeat(2000 - pre.length - 1) }))).message;
  assert.equal(m.title.length, 120);
  assert.equal(m.body.length, 2000);
  assert.ok(!m.body.includes('\r'));
  await refused('POST', '/admin/api/messages/target-count', own(), { target: { states: ['x'] } }, 400, 'BAD_TARGET');
});

test('targeting and scheduling: all, plan, state and store ids, from starts_at until ends_at, and never a draft or a cancelled one', async (t) => {
  t.after(cleanup);
  const s1 = await newStore(), s2 = await newStore();
  await B.activate(db, s2.id, { planId: (await B.getPlanByCode(db, 'pro')).id, period: 'month' });
  const t0 = Date.now() + DAY;
  const all = await post({ title: 'للكل', starts_at: t0, ends_at: t0 + 10 * DAY });
  const pro = await post({ title: 'باقة pro', target: { plans: ['pro'] }, starts_at: t0 });
  const trial = await post({ title: 'التجربة', target: { states: ['trial'] }, starts_at: t0 });
  const only1 = await post({ title: 'متجر واحد', target: { stores: [s1.id] }, starts_at: t0 });
  const draft = (await ok('POST', '/admin/api/messages', own(), M({ title: 'مسودة', starts_at: t0 }))).message;
  const gone = await post({ title: 'ملغاة', starts_at: t0 });
  await ok('POST', `/admin/api/messages/${gone.id}/cancel`, own(), {});
  at(t0 - 1);
  assert.deepEqual(ids(await mine(s1)), [], 'not one millisecond before starts_at');
  assert.equal((await ok('GET', '/admin/api/messages/' + all.id, own())).message.status, 'scheduled');
  at(t0);
  assert.deepEqual(new Set(ids(await mine(s1))), new Set([all.id, trial.id, only1.id]), 's1 is on trial');
  assert.deepEqual(new Set(ids(await mine(s2))), new Set([all.id, pro.id]), 's2 pays for pro');
  assert.equal((await ok('GET', '/admin/api/messages/' + all.id, own())).message.status, 'active');
  const cnt = async (target) => (await ok('POST', '/admin/api/messages/target-count', own(), { target })).matched;
  const S = await subscriberRows(db, Date.now());
  assert.equal(await cnt({ all: true }), S.length);
  assert.equal(await cnt({ plans: ['pro'] }), S.filter((r) => r.plan_code === 'pro').length);
  assert.equal(await cnt({ states: ['trial'] }), S.filter((r) => r.status === 'trial').length);
  assert.equal(await cnt({ stores: [s1.id, s2.id, 'nope'] }), 2);
  at(t0 + 10 * DAY);
  assert.ok(!ids(await mine(s1)).includes(all.id), 'not at ends_at');
  assert.equal((await ok('GET', '/admin/api/messages/' + all.id, own())).message.status, 'expired');
  assert.ok(ids(await mine(s1)).includes(only1.id), 'no end: still showing');
  for (const x of [draft, gone]) assert.ok(!ids(await mine(s1)).includes(x.id));
});

test('the store: every role reads; one delivery per store; read and dismiss per user, once; not dismissible, not delivered and another store are refused', async (t) => {
  t.after(cleanup);
  const s = await newStore(), other = await newStore();
  const seller = await staff(s, 'seller'), acc = await staff(s, 'accountant');
  const m1 = await post({ title: 'أولى', kind: 'warning', target: { stores: [s.id] } });
  const m2 = await post({ title: 'ثابتة', kind: 'critical', dismissible: false, target: { stores: [s.id] } });
  const o = await post({ title: 'للآخر', target: { stores: [other.id] } });
  const r = await mine(s.token);
  assert.deepEqual(new Set(ids(r)), new Set([m1.id, m2.id]));
  assert.equal(r.unread, 2);
  assert.ok(r.messages.every((m) => m.banner), 'warning and critical go to the banner');
  for (const tok of [seller, acc]) assert.deepEqual(new Set(ids(await mine(tok))), new Set([m1.id, m2.id]), 'every role');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM message_deliveries WHERE store_id=?').get(s.id).n, 2, 'one delivery per store, however many read');
  assert.equal((await ok('POST', '/messages/read', s.token, { ids: [m1.id, m1.id, o.id, 'nope'] })).marked, 1, 'only what reached the store, once');
  assert.equal((await ok('POST', '/messages/read', s.token, { ids: [m1.id] })).marked, 0);
  const after1 = await mine(s.token);
  assert.equal(after1.unread, 1);
  assert.equal((await mine(seller)).unread, 2, 'the read is the owner\'s alone');
  await ok('POST', '/messages/dismiss', seller, { id: m1.id });
  await ok('POST', '/messages/dismiss', seller, { id: m1.id }); // twice: no error, no second row
  const sel = (await mine(seller)).messages.find((m) => m.id === m1.id);
  assert.deepEqual([sel.read, sel.dismissed, sel.banner], [true, true, false]);
  assert.equal((await mine(s.token)).messages.find((m) => m.id === m1.id).banner, true, 'the owner still sees it');
  await refused('POST', '/messages/dismiss', s.token, { id: m2.id }, 400, 'NOT_DISMISSIBLE');
  await refused('POST', '/messages/dismiss', s.token, { id: o.id }, 404, 'NOT_FOUND');
  for (const b of [{}, { ids: [] }, { ids: 'x' }, { ids: Array(101).fill('a') }]) await refused('POST', '/messages/read', s.token, b, 400, 'BAD_REQUEST');
  await refused('POST', '/messages/dismiss', s.token, { id: 5 }, 400, 'BAD_REQUEST');
  assert.ok(!ids(await mine(other.token)).includes(m1.id), 'another store never sees it');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM message_reads WHERE store_id=? AND message_id=? AND action='dismissed'").get(s.id, m1.id).n, 1);
  // read-only, and new terms waiting for the owner: the routes still work
  const sub = await B.getSubscription(db, s.id);
  db.prepare('UPDATE subscriptions SET trial_ends_at=? WHERE store_id=?').run(Date.now() - 400 * DAY, s.id); void sub;
  assert.equal((await B.entitlement(db, s.id)).can_write, false, 'read-only now');
  await ok('POST', '/messages/read', s.token, { ids: [m2.id] });
  db.prepare("INSERT INTO legal_documents(id,kind,version,title,body,status,requires_reacceptance,published_at,created_at) VALUES('lg-p4','terms',99,'t','b','published',1,1,1)").run();
  try { await ok('POST', '/messages/read', s.token, { ids: [m1.id] }); await ok('POST', '/messages/dismiss', s.token, { id: m1.id }); await ok('GET', '/messages', acc); }
  finally { db.prepare("UPDATE legal_documents SET status='archived' WHERE id='lg-p4'").run(); }
});

test('the promo limit: one a Baghdad day by default, a delivered one keeps showing, other kinds do not count; the setting is 0 to 10', async (t) => {
  t.after(cleanup);
  const s = await newStore();
  const B3 = 3 * 3600e3, day = Math.floor((Date.now() + B3) / DAY) * DAY - B3 + 2 * DAY, to = { stores: [s.id] }; // P4-S.3: the day of Baghdad (21:00 UTC), not of UTC
  assert.equal(dayStart(day + DAY - 1), day); assert.equal(dayStart(day + DAY), day + DAY);
  const p1 = await post({ title: 'عرض 1', kind: 'promo', target: to, starts_at: day });
  const p2 = await post({ title: 'عرض 2', kind: 'promo', target: to, starts_at: day + 1 });
  const cr = await post({ title: 'حرجة', kind: 'critical', target: to, starts_at: day + 2 });
  at(day + 3);
  assert.deepEqual(new Set(ids(await mine(s))), new Set([p1.id, cr.id]), 'the second promo waits');
  assert.deepEqual(new Set(ids(await mine(s))), new Set([p1.id, cr.id]), 'and again the same day');
  at(day + 3 * 3600e3);
  assert.ok(!ids(await mine(s)).includes(p2.id), 'UTC midnight is not the boundary: still the same day in Baghdad');
  at(day + DAY - 1);
  assert.ok(!ids(await mine(s)).includes(p2.id), 'until the last millisecond of the Baghdad day');
  at(day + DAY);
  assert.deepEqual(new Set(ids(await mine(s))), new Set([p1.id, p2.id, cr.id]), 'the next day: delivered, and the first keeps showing');
  const p3 = await post({ title: 'عرض 3', kind: 'promo', target: to, starts_at: day + DAY });
  assert.ok(!ids(await mine(s)).includes(p3.id), 'p2 used the day');
  Date.now = realNow;
  await ok('POST', '/admin/api/settings', own(), { settings: { promo_per_day: 2 } });
  try {
    at(day + 2 * DAY);
    const p4 = await post({ title: 'عرض 4', kind: 'promo', target: to, starts_at: day + 2 * DAY });
    assert.ok(ids(await mine(s)).includes(p3.id) && ids(await mine(s)).includes(p4.id), 'two a day');
    Date.now = realNow;
    for (const v of [-1, 11, 1.5]) await refused('POST', '/admin/api/settings', own(), { settings: { promo_per_day: v } }, 400, 'BAD_SETTING');
    await ok('POST', '/admin/api/settings', own(), { settings: { promo_per_day: 0 } });
    at(day + 3 * DAY);
    const p5 = await post({ title: 'عرض 5', kind: 'promo', target: to, starts_at: day + 3 * DAY });
    assert.ok(!ids(await mine(s)).includes(p5.id), 'zero: no new promo');
  } finally { Date.now = realNow; await ok('POST', '/admin/api/settings', own(), { settings: { promo_per_day: 1 } }); }
  assert.equal((await B.getSettings(db)).promo_per_day, 1);
});

test('the counts: targeted now, delivered, read and dismissed, in the console list, newest first by pages', async (t) => {
  t.after(cleanup);
  const s1 = await newStore(), s2 = await newStore(), seller = await staff(s1, 'seller');
  const m = await post({ title: 'إحصاء', target: { stores: [s1.id, s2.id] } });
  await mine(s1.token); await mine(s2.token); await mine(seller);
  await ok('POST', '/messages/read', s1.token, { ids: [m.id] });
  await ok('POST', '/messages/read', seller, { ids: [m.id] });
  await ok('POST', '/messages/dismiss', s2.token, { id: m.id });
  const row = (await ok('GET', '/admin/api/messages', own())).messages.find((x) => x.id === m.id);
  assert.deepEqual(row.stats, { targeted: 2, delivered: 2, read: 3, dismissed: 1 }, 'a dismissal is also a read');
  // 105 messages: two pages of 100 and the rest, newest first, each once
  for (let i = 0; i < 105; i++) db.prepare("INSERT INTO platform_messages(id,title,body,kind,starts_at,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)").run('pg-' + String(i).padStart(3, '0'), 't', 'b', 'info', 1, 'draft', 1, 1);
  const seen = []; let after = null;
  do { const r = await call('GET', '/admin/api/messages' + (after ? '?after=' + encodeURIComponent(after) : ''), { token: own() }); assert.equal(r.s, 200); assert.ok(r.j.messages.length <= 100); seen.push(...r.j.messages.map((x) => x.id)); after = r.next; } while (after);
  const all = db.prepare('SELECT id FROM platform_messages ORDER BY created_at DESC, id DESC').all().map((r) => r.id);
  assert.deepEqual(seen, all);
  await refused('GET', '/admin/api/messages?after=zzz', own(), undefined, 400, 'INVALID');
});
