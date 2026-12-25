'use strict';
// P4-S.3 (docs/migration-plan.md «P4: PR plan»; phase-4.md item 4): the lifecycle messages written by lifecycleTick (from the tick
// job, never a request handler), with a fixed clock. What it proves:
//  1. the trial: one message 3 days before its end (not 3 days and 1 ms before) and one 1 day before (not before that), each once
//     however often the job runs; both end with the trial, and are cancelled when the store pays;
//  2. renewal 3 days before a paid period ends (none for a cancelled or partner subscription), and a renewal cancels it; grace and
//     read-only once each, read-only as a critical message; leaving them cancels them;
//  3. payment approved and rejected, and refund decided: one message per decision of the last 7 days, the reason filled in plain
//     text (markup stripped), nothing for an older decision;
//  4. every message targets its store alone, is delivered to it as any message, and has its lifecycle key; the texts are the
//     setting lifecycle_texts, editable from the console (validated: known keys, 1 to 500 characters, one line, no markup), and a
//     later edit changes new messages only.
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
const msgs = require('../lib/domain/messages.ts');

const DAY = B.DAY;
let db, srv, base, dir, n = 0, ownerA;
const call = async (method, p, { token, body } = {}) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* */ }
  return { s: r.status, j, text };
};
const ok = async (method, p, token, body) => { const r = await call(method, p, { token, body }); assert.equal(r.s, 200, method + ' ' + p + ': ' + r.text.slice(0, 300)); return r.j; };
const own = () => A.makeToken(ownerA, Date.now());
const newStore = async () => {
  const name = 'متجر الدورة ' + (++n), pw = 'owner-pass-1';
  const reg = await ok('POST', '/auth/register', null, { store_name: name, name: 'المالك', password: pw, password_confirm: pw, accept_legal: true });
  const u = db.prepare("SELECT id FROM users WHERE store_id=? AND role='owner'").get(reg.store_id);
  return { id: reg.store_id, user: u.id };
};
const lifeOf = (store) => db.prepare("SELECT lifecycle_key k, kind, status, body, ends_at, target FROM platform_messages WHERE source='lifecycle' AND lifecycle_key LIKE ? ORDER BY created_at, lifecycle_key").all(store + '|%');
const events = (store, st = 'scheduled') => lifeOf(store).filter((m) => m.status === st).map((m) => m.k.split('|')[1]);
const sub = (store) => db.prepare('SELECT * FROM subscriptions WHERE store_id=?').get(store);
const T = B.DEFAULTS.lifecycle_texts;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p4s3-'));
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db, { archiveDir: path.join(dir, 'archives'), uploadDir: path.join(dir, 'uploads'), googleClientId: '' }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  ownerA = await A.createAdmin(db, { name: 'life-owner', password: 'admin-pass-12345', role: 'owner' });
});
after(async () => { await new Promise((r) => srv.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });

test('the trial: 3 days and 1 day before its end, each once; they end with the trial and are cancelled when the store pays', async () => {
  const s = await newStore(), end = sub(s.id).trial_ends_at;
  await msgs.lifecycleTick(db, end - 3 * DAY - 1);
  assert.deepEqual(events(s.id), [], 'not 3 days and 1 ms before');
  await msgs.lifecycleTick(db, end - 3 * DAY);
  assert.deepEqual(events(s.id), ['trial_3d'], 'at 3 days exactly');
  await msgs.lifecycleTick(db, end - 2 * DAY);
  assert.deepEqual(events(s.id), ['trial_3d'], 'once however often the job runs');
  const m3 = lifeOf(s.id)[0];
  assert.deepEqual([m3.kind, m3.body, m3.ends_at, JSON.parse(m3.target)], ['warning', T.trial_3d, end, { stores: [s.id] }]);
  assert.equal(m3.k, `${s.id}|trial_3d|${end}`);
  await msgs.lifecycleTick(db, end - DAY - 1);
  assert.deepEqual(events(s.id), ['trial_3d'], 'not 1 day and 1 ms before');
  await msgs.lifecycleTick(db, end - DAY);
  assert.deepEqual(events(s.id), ['trial_1d'], 'at 1 day; the 3-day message no longer holds and is cancelled');
  assert.deepEqual(events(s.id, 'cancelled'), ['trial_3d']);
  // the store sees it as any message, and a second store does not
  const other = await newStore();
  const seen = await msgs.storeMessages(db, s.id, s.user, end - DAY + 1);
  assert.deepEqual(seen.messages.map((m) => m.title), ['تجربتك تنتهي غداً']);
  assert.equal(seen.messages[0].banner, true);
  assert.ok(!(await msgs.storeMessages(db, other.id, other.user, end - DAY + 1)).messages.some((m) => m.title === 'تجربتك تنتهي غداً'));
  // paying ends the trial: its message is cancelled at the next run
  await B.activate(db, s.id, { planId: (await B.getPlanByCode(db, 'pro')).id, period: 'month', now: end - DAY + 2 });
  const r = await msgs.lifecycleTick(db, end - DAY + 3);
  assert.ok(r.cancelled >= 1);
  assert.deepEqual(events(s.id), [], 'no trial message once the store pays');
});

test('renewal, grace and read-only: once each per period, read-only critical; a renewal or a cancellation clears what no longer holds', async () => {
  const s = await newStore(), t0 = Date.now();
  await B.activate(db, s.id, { planId: (await B.getPlanByCode(db, 'pro')).id, period: 'month', now: t0 });
  const S = await B.getSettings(db);
  let p = sub(s.id);
  await msgs.lifecycleTick(db, p.period_end - 3 * DAY - 1);
  assert.deepEqual(events(s.id), []);
  await msgs.lifecycleTick(db, p.period_end - 3 * DAY);
  await msgs.lifecycleTick(db, p.period_end - 1);
  assert.deepEqual(events(s.id), ['renew_3d']);
  await msgs.lifecycleTick(db, p.period_end);
  assert.deepEqual(events(s.id), ['grace'], 'the period ended: grace, and the renewal message is cancelled');
  assert.equal(lifeOf(s.id).find((m) => m.k.includes('|grace|')).ends_at, p.grace_ends_at);
  await msgs.lifecycleTick(db, p.grace_ends_at - 1);
  assert.equal(lifeOf(s.id).filter((m) => m.k.includes('|grace|')).length, 1, 'grace once');
  await msgs.lifecycleTick(db, p.grace_ends_at);
  assert.deepEqual(events(s.id), ['readonly']);
  const ro = lifeOf(s.id).find((m) => m.k.includes('|readonly|'));
  assert.deepEqual([ro.kind, ro.body, ro.ends_at], ['critical', T.readonly, null]);
  await msgs.lifecycleTick(db, p.grace_ends_at + DAY);
  assert.equal(lifeOf(s.id).filter((m) => m.k.includes('|readonly|')).length, 1, 'read-only once');
  // a renewal: read-only no longer holds
  await B.activate(db, s.id, { planId: (await B.getPlanByCode(db, 'pro')).id, period: 'month', now: p.grace_ends_at + DAY + 1 });
  await msgs.lifecycleTick(db, p.grace_ends_at + DAY + 2);
  assert.deepEqual(events(s.id), [], 'renewed: nothing holds');
  // the new period has its own renewal message; a cancellation at period end does not get one
  p = sub(s.id);
  await msgs.lifecycleTick(db, p.period_end - 2 * DAY);
  assert.deepEqual(events(s.id), ['renew_3d']);
  assert.equal(lifeOf(s.id).filter((m) => m.k.includes('|renew_3d|')).length, 2, 'one per period');
  await B.requestCancel(db, s.id, { reason: 'price', now: p.period_end - 2 * DAY + 1 });
  await msgs.lifecycleTick(db, p.period_end - 2 * DAY + 2);
  assert.deepEqual(events(s.id), [], 'cancelled for the period end: no renewal reminder');
  void S;
  // a partner subscription has no end: no renewal reminder, whatever its period_end column says
  const pt = await newStore(), t1 = Date.now();
  db.prepare("UPDATE subscriptions SET kind='partner', plan_id=(SELECT id FROM plans WHERE code='partner'), trial_ends_at=NULL, period_end=? WHERE store_id=?").run(t1 + 2 * DAY, pt.id);
  await msgs.lifecycleTick(db, t1);
  assert.deepEqual(events(pt.id), [], 'partner: nothing');
});

test('payment approved and rejected, and refund decided: one message per decision of the last 7 days, the reason in plain text', async () => {
  const s = await newStore(), now = Date.now();
  const order = (id, status, reason, at) => db.prepare("INSERT INTO payment_orders(id,store_id,kind,plan_id,period,amount_iqd,status,created_at,expires_at,decided_at,decision_reason) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, s.id, 'subscribe', sub(s.id).plan_id, 'month', 1000, status, at - 1, at + DAY, at, reason);
  order('o-ok', 'approved', null, now - DAY);
  order('o-no', 'rejected', 'الإيصال <b>غير واضح</b>', now - 2 * DAY);
  order('o-old', 'rejected', 'قديم', now - 8 * DAY);
  order('o-wait', 'submitted', null, now - DAY);
  db.prepare("INSERT INTO refund_requests(id,store_id,order_id,reason,status,decision_reason,created_at,updated_at) VALUES('rf-1',?,'o-ok','duplicate','approved','مبلغ مكرر',?,?)").run(s.id, now - DAY, now - DAY);
  db.prepare("INSERT INTO refund_requests(id,store_id,order_id,reason,status,created_at,updated_at) VALUES('rf-2',?,'o-no','wrong_amount','new',?,?)").run(s.id, now - DAY, now - DAY);
  await msgs.lifecycleTick(db, now);
  await msgs.lifecycleTick(db, now + 1);
  const got = Object.fromEntries(lifeOf(s.id).filter((m) => !m.k.includes('trial')).map((m) => [m.k.split('|').slice(1).join('|'), m]));
  assert.deepEqual(Object.keys(got).sort(), ['pay_no|o-no', 'pay_ok|o-ok', 'refund|rf-1:approved'], 'one per decision, none for an older one or one not decided');
  assert.equal(got['pay_ok|o-ok'].body, T.pay_ok);
  assert.equal(got['pay_no|o-no'].body, T.pay_no.replace('{السبب}', 'الإيصال غير واضح'), 'the reason without its markup');
  assert.equal(got['refund|rf-1:approved'].body, T.refund.replace('{القرار}', 'قُبل، مبلغ مكرر'));
  assert.equal(got['pay_ok|o-ok'].ends_at, now - DAY + 7 * DAY, 'shown for 7 days after the decision');
  // the refund rejected later is a decision of its own
  db.prepare("UPDATE refund_requests SET status='rejected', decision_reason=NULL, updated_at=? WHERE id='rf-2'").run(now + 2);
  await msgs.lifecycleTick(db, now + 3);
  assert.equal(lifeOf(s.id).find((m) => m.k.endsWith('|rf-2:rejected')).body, T.refund.replace('{القرار}', 'رُفض'));
});

test('the texts: lifecycle_texts from the console, validated, and a later edit changes new messages only', async () => {
  const bad = async (v) => { const r = await call('POST', '/admin/api/settings', { token: own(), body: { settings: { lifecycle_texts: v } } }); assert.equal(r.s, 400, r.text); assert.equal(r.j.error, 'BAD_SETTING'); };
  for (const v of [[], 'x', { nope: 'x' }, { trial_3d: '' }, { trial_3d: 'x'.repeat(501) }, { trial_3d: 'سطر\nثانٍ' }, { trial_3d: '<i>x</i>' }, { trial_3d: 5 }]) await bad(v);
  const s1 = await newStore(), end1 = sub(s1.id).trial_ends_at;
  await msgs.lifecycleTick(db, end1 - 2 * DAY);
  const old = lifeOf(s1.id).find((m) => m.k.includes('trial_3d')).body;
  await ok('POST', '/admin/api/settings', own(), { settings: { lifecycle_texts: { trial_1d: 'نص اليوم الأخير' } } });
  const r = await ok('POST', '/admin/api/settings', own(), { settings: { lifecycle_texts: { trial_3d: '  نص جديد للتجربة  ' } } });
  assert.equal(r.settings.lifecycle_texts.trial_3d, 'نص جديد للتجربة');
  assert.equal(r.settings.lifecycle_texts.trial_1d, 'نص اليوم الأخير', 'an edit keeps the texts edited before');
  assert.equal(r.settings.lifecycle_texts.grace, T.grace, 'and the texts never edited keep their default');
  assert.equal(r.settings.promo_per_day, 1);
  const s2 = await newStore(), end2 = sub(s2.id).trial_ends_at;
  await msgs.lifecycleTick(db, end2 - 2 * DAY);
  assert.equal(lifeOf(s2.id).find((m) => m.k.includes('trial_3d')).body, 'نص جديد للتجربة', 'new messages take the new text');
  assert.equal(lifeOf(s1.id).find((m) => m.k.includes('trial_3d')).body, old, 'a message already written keeps its text');
  await ok('POST', '/admin/api/settings', own(), { settings: { lifecycle_texts: { trial_3d: T.trial_3d, trial_1d: T.trial_1d } } });
});

test('the boot: the tick job of lib/api/boot.ts writes the lifecycle messages at start', async () => {
  const { spawn } = require('node:child_process');
  const bdir = fs.mkdtempSync(path.join(os.tmpdir(), 'p4s3-boot-')), file = path.join(bdir, 'boot.db');
  const pre = await dbjs.open(file); // a store whose trial ends in 2 days, before the server boots
  const users = require('../lib/domain/users.ts');
  const reg = await users.register(pre, { store_name: 'متجر الإقلاع', name: 'المالك', password: 'owner-pass-1', password_confirm: 'owner-pass-1', accept_legal: true });
  pre.prepare('UPDATE subscriptions SET trial_ends_at=? WHERE store_id=?').run(Date.now() + 2 * DAY, reg.store_id);
  // db.js keeps no close(): the file is in WAL mode, so the child opens it while this handle stays open
  const env = { ...process.env, DB_FILE: file, BACKUP_DIR: path.join(bdir, 'b'), ARCHIVE_DIR: path.join(bdir, 'a') };
  for (const k of ['NODE_ENV', 'DATA_KEY', 'JWT_SECRET_PREVIOUS', 'BACKUP_MIRROR_DIR']) delete env[k];
  env.JWT_SECRET = 'x'.repeat(40);
  const src = `import { boot } from ${JSON.stringify(require('node:url').pathToFileURL(path.resolve(__dirname, '..', 'lib', 'api', 'boot.ts')).href)};
    const { db } = await boot();
    for (let i = 0; i < 100; i++) { const r = db.prepare("SELECT lifecycle_key FROM platform_messages WHERE source='lifecycle'").all(); if (r.length) { console.log('KEYS ' + JSON.stringify(r.map((x) => x.lifecycle_key))); process.exit(0); } await new Promise((r) => setTimeout(r, 100)); }
    console.log('NONE'); process.exit(0);`;
  const out = await new Promise((resolve) => {
    let o = ''; const c = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', src], { cwd: bdir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    c.stdout.on('data', (d) => { o += d; }); c.stderr.on('data', (d) => { o += d; });
    const k = setTimeout(() => c.kill('SIGKILL'), 30000); c.on('exit', () => { clearTimeout(k); resolve(o); });
  });
  fs.rmSync(bdir, { recursive: true, force: true });
  const m = /KEYS (.*)/.exec(out);
  assert.ok(m, out.slice(0, 500));
  assert.deepEqual(JSON.parse(m[1]).map((k) => k.split('|').slice(0, 2).join('|')), [reg.store_id + '|trial_3d']);
});
