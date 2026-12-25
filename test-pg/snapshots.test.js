'use strict';
// P5-S1.2 (docs/migration-plan.md «P5-S1: PR plan»; phase-5.md item 1): the daily snapshot job, the correction and the read of
// lib/domain/snapshots.ts, with a fixed clock. What it proves:
//  1. each of the eight states gives its fields and its share of the monthly revenue: paid active, cancelled at period end and grace
//     count (the owner's rule of 2026-12-25), the rest is zero; the share rounds half up at the boundaries of a quarter and a year;
//     grace alone is also «at risk», a part of MRR and not added to it;
//  2. the job writes rev 1 once per store and Baghdad day (P5-S2.1: from 21:00 UTC, UTC midnight is not the boundary): twice the
//     same day, at the boundary exactly, and two runs at once; a missed
//     day stays empty;
//  3. a correction is a new row with the next rev and a reason, the other fields from the latest rev, in platform_audit; rev 1 never
//     changes, the read gives the latest rev; a correction without a reason, with a field outside the list or a bad amount, or of a
//     day without a snapshot, is refused before any write;
//  4. the boot takes the day's snapshot at start; and on PostgreSQL the job, the correction and the read run as dhahab_app under RLS, through the DEFINER functions alone.
// SQLite in memory, and one case on PostgreSQL (needs DATABASE_URL); run with test:pg (separate from the 412).
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const dbjs = require('../db.js');
const B = require('../billing');
const users = require('../lib/domain/users.ts');
const snaps = require('../lib/domain/snapshots.ts');
const { dbErrorKind } = require('../lib/db/errors.ts');

const DAY = B.DAY, T0 = Date.UTC(2026, 11, 20, 12, 0, 0); // noon UTC, 20 December 2026
const ADMIN = { id: 'adm-1', name: 'مالك المنصة', role: 'owner' };
let db, S, n = 0;
const store = async () => (await users.register(db, { store_name: 'متجر اللقطة ' + (++n), name: 'المالك', password: 'owner-pass-1', password_confirm: 'owner-pass-1', accept_legal: true })).store_id;
const set = (id, o) => {
  const k = Object.keys(o);
  db.prepare(`UPDATE subscriptions SET ${k.map((x) => x + '=?').join(',')} WHERE store_id=?`).run(...k.map((x) => o[x]), id);
};
const paid = (period, price, o = {}) => ({ kind: 'paid', period, price_snapshot: JSON.stringify({ price_iqd: price }), trial_ends_at: null, period_end: T0 + 10 * DAY, grace_ends_at: T0 + 17 * DAY, cancel_at_period_end: 0, suspended: 0, ...o });
const rowOf = async (day, id) => (await snaps.snapshotsFor(db, day)).find((r) => r.store_id === id);

before(async () => {
  db = await dbjs.open(':memory:');
  S = await B.getSettings(db);
});

test('the eight states: their fields and their share of MRR (paid active, cancelled at period end and grace), rounded half up', async () => {
  const ids = {};
  const make = async (name, o) => { ids[name] = await store(); if (o) set(ids[name], o); };
  await make('trial', { kind: 'trial', trial_ends_at: T0 + DAY, period: null, price_snapshot: '{}' });
  await make('month', paid('month', 25000));
  await make('quarter', paid('quarter', 10001)); // 3333.67 → 3334
  await make('quarter0', paid('quarter', 10000)); // 3333.33 → 3333
  await make('year_half', paid('year', 18)); // 1.5 → 2
  await make('year_below', paid('year', 17)); // 1.42 → 1
  await make('year_low', paid('year', 6)); // 0.5 → 1
  await make('year_zero', paid('year', 5)); // 0.42 → 0
  await make('cancelled', paid('month', 30000, { cancel_at_period_end: 1 }));
  await make('grace', paid('month', 40000, { period_end: T0 - DAY, grace_ends_at: T0 + 6 * DAY }));
  await make('readonly', paid('month', 50000, { period_end: T0 - 10 * DAY, grace_ends_at: T0 - 3 * DAY }));
  await make('expired', paid('month', 60000, { period_end: T0 - (S.readonly_retention_days + 20) * DAY, grace_ends_at: T0 - (S.readonly_retention_days + 13) * DAY }));
  await make('suspended', paid('month', 70000, { suspended: 1, suspended_at: T0 - DAY }));
  await make('partner', { kind: 'partner', plan_id: (await B.getPlanByCode(db, 'partner')).id, trial_ends_at: null, period: null, price_snapshot: '{}' });
  await make('none');
  db.prepare('DELETE FROM subscriptions WHERE store_id=?').run(ids.none);
  db.prepare("INSERT INTO payment_orders(id,store_id,kind,plan_id,period,amount_iqd,status,created_at,expires_at) VALUES('o1',?,'renew',?,'month',25000,'submitted',?,?)")
    .run(ids.month, (await B.getPlanByCode(db, 'pro')).id, T0 - 1, T0 + DAY);
  const r = await snaps.takeDailySnapshots(db, T0);
  assert.equal(r.day, '2026-12-20');
  assert.equal(r.wrote, n, 'one row for every store');
  const want = { trial: ['trial', 0], month: ['active', 25000], quarter: ['active', 3334], quarter0: ['active', 3333], year_half: ['active', 2], year_below: ['active', 1],
    year_low: ['active', 1], year_zero: ['active', 0], cancelled: ['cancelled_pending', 30000], grace: ['grace', 40000], readonly: ['readonly', 0], expired: ['expired', 0],
    suspended: ['suspended', 0], partner: ['active', 0], none: ['none', 0] };
  for (const [name, [status, mrr]] of Object.entries(want)) {
    const row = await rowOf('2026-12-20', ids[name]);
    assert.deepEqual([row.status, row.mrr_iqd], [status, mrr], name);
    assert.deepEqual([row.rev, row.taken_at, row.taken_by, row.reason], [1, T0, 'system', ''], name);
  }
  const m = await rowOf('2026-12-20', ids.month), sub = db.prepare('SELECT plan_id FROM subscriptions WHERE store_id=?').get(ids.month);
  assert.deepEqual([m.plan_id, m.kind, m.period, m.price_iqd, m.branches, m.users, m.open_orders], [sub.plan_id, 'paid', 'month', 25000, 1, 1, 1]);
  assert.ok(m.last_activity > 0, 'the last audit row of the store');
  const none = await rowOf('2026-12-20', ids.none);
  assert.deepEqual([none.plan_id, none.kind, none.period, none.price_iqd], [null, null, null, null]);
  assert.equal((await rowOf('2026-12-20', ids.trial)).price_iqd, null, 'no price for a trial');
  const t = snaps.totals((await snaps.snapshotsFor(db, '2026-12-20')).filter((x) => Object.values(ids).includes(x.store_id)));
  const mrr = 25000 + 3334 + 3333 + 2 + 1 + 1 + 0 + 30000 + 40000;
  assert.deepEqual(t, { mrr, arr: mrr * 12, atRisk: 40000 }, 'at risk is the grace share, already in MRR');
  // the rule itself, at its edges
  assert.equal(snaps.mrrOf('grace', 'paid', 'month', 7), 7);
  assert.equal(snaps.mrrOf('active', 'trial', 'month', 7), 0, 'not paid');
  assert.equal(snaps.mrrOf('active', 'paid', 'week', 7), 0, 'an unknown period');
  assert.equal(snaps.mrrOf('active', 'paid', 'month', 2 ** 53), 0, 'an unsafe price');
  assert.equal(snaps.mrrOf('active', 'paid', 'month', null), 0);
});

test('once per store and Baghdad day: twice the same day, at 21:00 UTC exactly, two runs at once; a missed day stays empty', async () => {
  const a = await store(), b = await store();
  set(a, paid('month', 1000, { period_end: T0 + 40 * DAY, grace_ends_at: T0 + 47 * DAY }));
  const end = Date.UTC(2026, 11, 20, 21, 0, 0); // midnight of the 21st in Baghdad
  assert.equal(snaps.dayOf(end - 1), '2026-12-20');
  assert.equal(snaps.dayOf(end), '2026-12-21');
  assert.equal(snaps.dayOf(Date.UTC(2026, 11, 21, 0, 0, 0) - 1), '2026-12-21', 'UTC midnight is not the boundary');
  assert.equal(snaps.dayOf(Date.UTC(2026, 11, 20, 0, 0, 0)), '2026-12-20', '03:00 in Baghdad');
  await snaps.takeDailySnapshots(db, end - 1); // 23:59:59.999 in Baghdad: still the 20th
  const before20 = (await snaps.snapshotsFor(db, '2026-12-20')).length;
  assert.equal((await snaps.takeDailySnapshots(db, end - 1)).wrote, 0, 'the same day again: nothing');
  assert.ok((await rowOf('2026-12-20', a)) && (await rowOf('2026-12-20', b)), 'the stores made after the first run get theirs that day');
  set(a, { price_snapshot: JSON.stringify({ price_iqd: 9999 }) });
  await snaps.takeDailySnapshots(db, end - 1);
  assert.equal((await rowOf('2026-12-20', a)).price_iqd, 1000, 'the row of the day does not change');
  const [x, y] = await Promise.all([snaps.takeDailySnapshots(db, end), snaps.takeDailySnapshots(db, end)]);
  assert.equal(x.day, '2026-12-21');
  assert.equal(x.wrote + y.wrote, before20, 'midnight in Baghdad starts a new day, and two runs at once write each store once');
  assert.equal((await rowOf('2026-12-21', a)).price_iqd, 9999);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM store_daily_snapshots WHERE day='2026-12-21'").get().c, before20);
  await snaps.takeDailySnapshots(db, end + 2 * DAY);
  assert.deepEqual(await snaps.snapshotsFor(db, '2026-12-22'), [], 'the day the job did not run stays empty');
  assert.equal((await snaps.snapshotsFor(db, '2026-12-23')).length, before20);
});

test('a correction: the next rev with a reason, the rest from the latest rev, in platform_audit; rev 1 never changes; refusals', async () => {
  const id = await store();
  set(id, paid('month', 2000));
  const day = '2026-12-24', now = Date.UTC(2026, 11, 24, 9);
  await snaps.takeDailySnapshots(db, now);
  const r1 = await rowOf(day, id);
  const c = await snaps.correctSnapshot(db, { day, store_id: id, fields: { mrr_iqd: 1500 }, reason: '  خصم يدوي لم يُسجَّل  ', admin: ADMIN }, now + 1);
  assert.equal(c.rev, 2);
  const c2 = await snaps.correctSnapshot(db, { day, store_id: id, fields: { users: 3, plan_code: null }, reason: 'المستخدمون', admin: ADMIN }, now + 2);
  assert.equal(c2.rev, 3);
  const latest = await rowOf(day, id);
  assert.deepEqual([latest.rev, latest.mrr_iqd, latest.users, latest.plan_code, latest.price_iqd, latest.taken_by, latest.reason], [3, 1500, 3, null, 2000, 'adm-1', 'المستخدمون'],
    'the fields not given come from the latest rev');
  const revs = db.prepare('SELECT * FROM store_daily_snapshots WHERE store_id=? AND day=? ORDER BY rev').all(id, day).map((r) => ({ ...r }));
  assert.deepEqual(revs[0], { ...r1 }, 'rev 1 as it was');
  assert.equal(revs[1].reason, 'خصم يدوي لم يُسجَّل');
  const audit = db.prepare("SELECT * FROM platform_audit WHERE action='snapshot.correct' AND store_id=? ORDER BY t").all(id);
  assert.deepEqual(audit.map((a) => [a.target, a.admin_id, a.admin_name, JSON.parse(a.before).mrr_iqd, JSON.parse(a.after).mrr_iqd]), [[day + ':2', 'adm-1', 'مالك المنصة', 2000, 1500], [day + ':3', 'adm-1', 'مالك المنصة', 1500, 1500]]);
  const bad = async (o, code) => {
    const rows = db.prepare('SELECT COUNT(*) c FROM store_daily_snapshots').get().c, aud = db.prepare('SELECT COUNT(*) c FROM platform_audit').get().c;
    await assert.rejects(snaps.correctSnapshot(db, { day, store_id: id, fields: { mrr_iqd: 1 }, reason: 'سبب', admin: ADMIN, ...o }, now + 3), (e) => e.code === code, JSON.stringify(o));
    assert.equal(db.prepare('SELECT COUNT(*) c FROM store_daily_snapshots').get().c, rows);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM platform_audit').get().c, aud);
  };
  for (const reason of ['', '   ', 'x'.repeat(501), 'سطر\nثانٍ', null, 5]) await bad({ reason }, 'BAD_REASON');
  await snaps.correctSnapshot(db, { day, store_id: id, fields: { mrr_iqd: 1 }, reason: 'x'.repeat(500), admin: ADMIN }, now + 3); // 500 is allowed
  for (const fields of [{}, [], null, { store_id: 'x' }, { taken_by: 'x' }, { reason: 'x' }, { rev: 9 }, { day: '2026-12-25' }, { status: 'gone' }, { users: null }, { period: '' }]) await bad({ fields }, 'BAD_FIELDS');
  for (const v of [-1, 1.5, '5', 2 ** 53, NaN]) await bad({ fields: { mrr_iqd: v } }, 'BAD_AMOUNT');
  await bad({ day: '2026-12-01' }, 'NOT_FOUND');
  await bad({ store_id: 'no-such-store' }, 'NOT_FOUND');
  // the triggers stay the last word (P5-S1.1)
  assert.equal(dbErrorKind((() => { try { db.prepare('UPDATE store_daily_snapshots SET mrr_iqd=0 WHERE store_id=?').run(id); } catch (e) { return e; } })()), 'trigger');
});

test('on PostgreSQL as dhahab_app under RLS: the job, the correction and the read through the DEFINER functions alone', async () => {
  const { withDb } = require('./lib/ops-pg.js');
  const { bindClient } = require('../lib/db/client-of.ts');
  await withDb(async ({ client, sql }) => {
    const app = client({ connection: { role: 'dhahab_app' } });
    const h = {}; bindClient(h, app);
    await sql`INSERT INTO plans (id, code, name, features, created_at) VALUES ('P1', 'pro', 'احترافية', '{}', 1)`;
    await sql`UPDATE subscriptions SET plan_id='P1', kind='paid', period='quarter', price_snapshot=${JSON.stringify({ price_iqd: 30001 })}, period_start=${T0 - DAY}, period_end=${T0 - DAY}, grace_ends_at=${T0 + 6 * DAY} WHERE store_id='S2'`;
    await sql`INSERT INTO payment_orders (id, store_id, kind, plan_id, period, amount_iqd, status, created_at, expires_at) VALUES ('o1', 'S2', 'renew', 'P1', 'quarter', 30001, 'pending', 1, ${T0 + DAY})`;
    const [x, y] = await Promise.all([snaps.takeDailySnapshots(h, T0), snaps.takeDailySnapshots(h, T0)]);
    assert.equal(x.wrote + y.wrote, 2, 'two runs at once: one row per store');
    const day = await snaps.snapshotsFor(h, '2026-12-20');
    assert.deepEqual(day.map((r) => [r.store_id, r.status, r.kind, r.period, r.price_iqd, r.mrr_iqd, r.branches, r.open_orders]),
      [['S1', 'active', 'partner', null, null, 0, 2, 0], ['S2', 'grace', 'paid', 'quarter', 30001, 10000, 2, 1]]);
    assert.deepEqual(snaps.totals(day), { mrr: 10000, arr: 120000, atRisk: 10000 });
    const c = await snaps.correctSnapshot(h, { day: '2026-12-20', store_id: 'S2', fields: { mrr_iqd: 9000 }, reason: 'تصحيح', admin: ADMIN }, T0 + 1);
    assert.equal(c.rev, 2);
    assert.deepEqual((await snaps.snapshotsFor(h, '2026-12-20')).map((r) => [r.store_id, r.rev, r.mrr_iqd]), [['S1', 1, 0], ['S2', 2, 9000]]);
    assert.equal((await sql`SELECT COUNT(*)::int c FROM platform_audit WHERE action='snapshot.correct'`)[0].c, 1);
    assert.equal((await sql`SELECT mrr_iqd FROM store_daily_snapshots WHERE store_id='S2' AND rev=1`)[0].mrr_iqd, '10000', 'rev 1 as it was');
    await assert.rejects(app.all('SELECT * FROM store_daily_snapshots', []), (e) => e.code === '42501', 'and never the table itself');
  });
});

test('the boot: lib/api/boot.ts takes the day\'s snapshot at start, not only an hour later', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { spawn } = require('node:child_process');
  const bdir = fs.mkdtempSync(path.join(os.tmpdir(), 'p5s12-boot-')), file = path.join(bdir, 'boot.db');
  const pre = await dbjs.open(file); // db.js keeps no close(): the file is in WAL mode, so the child opens it while this handle stays open
  const reg = await users.register(pre, { store_name: 'متجر الإقلاع', name: 'المالك', password: 'owner-pass-1', password_confirm: 'owner-pass-1', accept_legal: true });
  const env = { ...process.env, DB_FILE: file, BACKUP_DIR: path.join(bdir, 'b'), ARCHIVE_DIR: path.join(bdir, 'a'), JWT_SECRET: 'x'.repeat(40) };
  for (const k of ['NODE_ENV', 'DATA_KEY', 'JWT_SECRET_PREVIOUS', 'BACKUP_MIRROR_DIR']) delete env[k];
  const src = `import { boot } from ${JSON.stringify(require('node:url').pathToFileURL(path.resolve(__dirname, '..', 'lib', 'api', 'boot.ts')).href)};
    const { db } = await boot();
    for (let i = 0; i < 100; i++) { const r = db.prepare('SELECT store_id, day, rev FROM store_daily_snapshots').all(); if (r.length) { console.log('ROWS ' + JSON.stringify(r.map((x) => ({ ...x })))); process.exit(0); } await new Promise((r) => setTimeout(r, 100)); }
    console.log('NONE'); process.exit(0);`;
  const out = await new Promise((resolve) => {
    let o = ''; const c = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', src], { cwd: bdir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    c.stdout.on('data', (d) => { o += d; }); c.stderr.on('data', (d) => { o += d; });
    const k = setTimeout(() => c.kill('SIGKILL'), 30000); c.on('exit', () => { clearTimeout(k); resolve(o); });
  });
  fs.rmSync(bdir, { recursive: true, force: true });
  const m = /ROWS (.*)/.exec(out);
  assert.ok(m, out.slice(0, 500));
  assert.deepEqual(JSON.parse(m[1]), [{ store_id: reg.store_id, day: snaps.dayOf(Date.now()), rev: 1 }]);
});
