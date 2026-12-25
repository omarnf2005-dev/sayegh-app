'use strict';
// P5-U.1 (docs/migration-plan.md «P5-U: PR plan»): the base of the console's analytics section (web/src/admin/analytics.ts), with no
// browser. What it proves:
//  1. every check made before a request agrees with the server: a day, a period and a span of months are refused by the client exactly
//     when lib/domain/metrics.ts refuses them, with the server's own message, and empty fields leave the server its default;
//  2. the weights are refused by the client exactly when billing.setSettings refuses them;
//  3. a correction body is one the server takes (correctSnapshot writes the next rev), and what it would refuse the client refuses first;
//  4. per-mille shows with one decimal as it is, with no new rounding; the paths and CSV links; the labels; the funnel bars; the cohort
//     cells; the churn denominator in words.
// SQLite in memory; run with test:pg (separate from the 412).
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const dbjs = require('../db.js');
const B = require('../billing');
const Mt = require('../lib/domain/metrics.ts');
const Sn = require('../lib/domain/snapshots.ts');
const AN = require('../web/src/admin/analytics.ts');

let db;
before(async () => { db = await dbjs.open(':memory:'); });
const refusal = async (fn) => { try { await fn(); return null; } catch (e) { return e.message; } };

test('a day and a period: refused by the client exactly when the server refuses, with its message', async () => {
  for (const d of ['2026-12-20', '2026-02-28', '2024-02-29', '2026-02-29', '2026-02-30', '2026-13-01', '20261220', '2026-1-1', ' 2026-12-20', 'x']) {
    const server = await refusal(() => Mt.dayMetrics(db, d));
    assert.equal(AN.dayProblem(d), server, d);
    assert.equal(AN.isDay(d), server === null, d);
  }
  assert.equal(AN.dayProblem(''), null, "empty leaves the server today's Baghdad day");
  const cases = [['2026-12-01', '2026-12-01'], ['2026-12-01', '2026-12-31'], ['2026-12-05', '2026-12-01'], ['2026-01-01', '2027-01-01'], ['2026-01-01', '2026-12-31'],
    ['2025-12-31', '2026-12-31'], ['2024-01-01', '2024-12-31'], ['2024-01-01', '2025-01-01'], ['2026-02-30', '2026-03-01'], ['2026-12-01', ''], ['', '2026-12-01'], ['nope', 'nope']];
  for (const [f, t] of cases) assert.equal(AN.periodProblem(f, t), await refusal(() => Mt.period(f, t)), `${f}..${t}`);
  assert.equal(AN.periodProblem('', ''), null, 'both empty: the server picks the last 30 days');
});

test('months: refused by the client exactly when retention() refuses, with its message', async () => {
  const cases = [['2026-01', '2026-12'], ['2025-12', '2026-12'], ['2025-11', '2026-12'], ['2025-10', '2026-12'], ['2026-12', '2026-01'], ['2026-12', '2026-12'],
    ['2024-02', '2025-02'], ['2024-01', '2025-02'], ['2023-12', '2024-12'], ['2023-11', '2024-12'], ['2024-12', '2025-12'], ['2026-13', '2026-12'], ['2026-1', '2026-12'], ['2026-01', ''], ['x', 'y']];
  for (const [f, t] of cases) assert.equal(AN.monthsProblem(f, t), await refusal(() => Mt.retention(db, f, t, Date.UTC(2026, 11, 20))), `${f}..${t}`);
  assert.equal(AN.monthsProblem('', ''), null);
});

test('the weights: refused by the client exactly when setSettings refuses them', async () => {
  const W = B.DEFAULTS.health_weights;
  const cases = [W, { ...W, login: 21 }, { ...W, login: 19 }, { ...W, login: 21, payment: 14 }, { ...W, login: 1.5, payment: 33.5 }, { ...W, login: -10, payment: 45 }, { ...W, login: 101 },
    { login: 100, activity: 0, invoices: 0, inventory: 0, sync: 0, payment: 0 }, { ...W, extra: 0 }, (({ payment, ...r }) => r)(W), { ...W, login: '20' }];
  for (const w of cases) {
    const server = await refusal(() => B.setSettings(db, { health_weights: w }));
    assert.equal(AN.weightsProblem(w) === null, server === null, JSON.stringify(w) + ' ' + server);
  }
  await B.setSettings(db, { health_weights: W });
});

test('a correction body: one the server takes, and what it would refuse is refused first', async () => {
  const day = '2026-12-20';
  db.prepare("INSERT INTO stores(id,name,created_at) VALUES('S1','محل',1)").run();
  await Sn.takeDailySnapshots(db, Date.UTC(2026, 11, 20, 9));
  const row = (await Sn.snapshotsFor(db, day)).find((r) => r.store_id === 'S1');
  const form = Object.fromEntries(AN.CORRECTABLE.map(([k]) => [k, row[k] == null ? '' : String(row[k])]));
  assert.deepEqual(AN.correctionBody(day, 'S1', row, form, 'س'), { error: 'لم يتغيّر شيء' });
  const ok = AN.correctionBody(day, 'S1', row, { ...form, users: '7', plan_code: 'pro' }, ' عدد خاطئ ');
  assert.deepEqual(ok, { body: { day, store_id: 'S1', fields: { users: 7, plan_code: 'pro' }, reason: 'عدد خاطئ' } });
  const r = await Sn.correctSnapshot(db, { ...ok.body, admin: { id: 'a', name: 'مالك', role: 'owner' } }, Date.UTC(2026, 11, 20, 10));
  assert.deepEqual([r.after.users, r.after.plan_code], [7, 'pro'], 'the server takes it');
  const row2 = (await Sn.snapshotsFor(db, day)).find((x) => x.store_id === 'S1');
  const f2 = Object.fromEntries(AN.CORRECTABLE.map(([k]) => [k, row2[k] == null ? '' : String(row2[k])]));
  for (const [change, reason] of [[{ users: '1.5' }, 'س'], [{ users: '-1' }, 'س'], [{ users: '' }, 'س'], [{ branches: '9007199254740993' }, 'س'], [{ status: 'gone' }, 'س'],
    [{ kind: 'x'.repeat(61) }, 'س'], [{ users: '2' }, ''], [{ users: '2' }, 'سطر\nثانٍ'], [{ users: '2' }, 'س'.repeat(501)]]) {
    const c = AN.correctionBody(day, 'S1', row2, { ...f2, ...change }, reason);
    assert.ok(c.error, JSON.stringify(change) + ' refused by the client');
    const fields = Object.fromEntries(Object.entries(change).map(([k, v]) => [k, /^-?[\d.]+$/.test(v) ? Number(v) : v === '' ? null : v]));
    assert.ok(await refusal(() => Sn.correctSnapshot(db, { day, store_id: 'S1', fields, reason, admin: { id: 'a', name: 'م', role: 'owner' } })), JSON.stringify(change) + ' refused by the server too');
  }
  const cleared = AN.correctionBody(day, 'S1', row2, { ...f2, price_iqd: '' }, 'س');
  assert.deepEqual(row2.price_iqd == null ? cleared : cleared.body.fields, row2.price_iqd == null ? { error: 'لم يتغيّر شيء' } : { price_iqd: null }, 'a nullable field empties to null');
});

test('per-mille, paths, CSV links, labels, funnel bars, cohort cells and the churn denominator', () => {
  assert.deepEqual([0, 1, 9, 10, 333, 500, 1000, 1234, -15, null, undefined, 1.5, NaN].map(AN.pct), ['0.0%', '0.1%', '0.9%', '1.0%', '33.3%', '50.0%', '100.0%', '123.4%', '-1.5%', '—', '—', '—', '—']);
  assert.equal(AN.paths.day(), '/analytics/day');
  assert.equal(AN.paths.day('2026-12-20'), '/analytics/day?day=2026-12-20');
  assert.equal(AN.paths.flows('2026-12-01', '2026-12-31'), '/analytics/flows?from=2026-12-01&to=2026-12-31');
  assert.equal(AN.paths.funnel(), '/analytics/funnel');
  assert.equal(AN.paths.retention('2026-01', ''), '/analytics/retention?from=2026-01');
  assert.equal(AN.paths.health(2, 50), '/analytics/health?page=2&size=50');
  assert.equal(AN.paths.snapshots('', 1, 25), '/analytics/snapshots?page=1&size=25');
  assert.deepEqual([AN.paths.actions(), AN.paths.correct()], ['/analytics/actions', '/snapshots/correct']);
  assert.deepEqual([AN.csv.health(), AN.csv.retention(), AN.csv.actions('grace')], ['/analytics/health.csv', '/analytics/retention.csv', '/analytics/actions.csv?list=grace']);
  assert.equal(AN.subLink('S 1/x'), '/admin/subs?id=S%201%2Fx');
  assert.deepEqual(AN.STATES, ['active', 'trial', 'cancelled_pending', 'grace', 'readonly', 'expired', 'suspended', 'none'], 'the eight states of metrics.ts');
  assert.deepEqual([...AN.STATES].sort(), [...Mt.STATES].sort());
  assert.deepEqual(AN.STATES.map(AN.stateLabel), ['فعّال', 'تجربة', 'إلغاء مجدول', 'سماح', 'قراءة فقط', 'منتهي', 'موقوف', 'بلا اشتراك']);
  assert.deepEqual(AN.STATES.map(AN.stateTone), ['ok', '', '', 'warn', 'warn', 'bad', '', '']);
  assert.deepEqual(AN.LISTS.map((l) => l[0]), [...require('../lib/domain/actions.ts').LISTS], 'the five lists of actions.ts, in order');
  assert.deepEqual(Object.keys(AN.SIGNALS), [...require('../lib/domain/health.ts').SIGNALS], 'the six signals of health.ts, in order');
  assert.equal(AN.AT_RISK_SCORE, require('../lib/domain/actions.ts').AT_RISK_SCORE);
  assert.deepEqual([0, 39, 40, 69, 70, 100].map(AN.scoreTone), ['bad', 'bad', 'warn', 'warn', 'ok', 'ok']);
  assert.deepEqual(AN.CORRECTABLE.map((c) => c[0]).filter((k) => !Sn.CORRECTABLE.includes(k)), [], 'only fields the server corrects');
  assert.deepEqual([AN.more(200, 203), AN.more(5, 5)], [true, false]);
  const bars = AN.funnelBars({ started: 4, paid_in_trial: 1, paid_within_30d: 1, paid_later: 0, never: 2, rates: { paid_in_trial: 250, paid_within_30d: 250, paid_later: 0, never: 500 } });
  assert.deepEqual(bars.map((b) => [b.key, b.n, b.rate, b.share]), [['paid_in_trial', 1, '25.0%', 0.25], ['paid_within_30d', 1, '25.0%', 0.25], ['paid_later', 0, '0.0%', 0], ['never', 2, '50.0%', 0.5]]);
  assert.deepEqual(AN.funnelBars({ started: 0, paid_in_trial: 0, paid_within_30d: 0, paid_later: 0, never: 0, rates: { paid_in_trial: null } }).map((b) => [b.rate, b.share]), [['—', 0], ['—', 0], ['—', 0], ['—', 0]]);
  assert.deepEqual([null, { due: 4, retained: 0, rate: 0 }, { due: 4, retained: 1, rate: 250 }, { due: 3, retained: 2, rate: 667 }, { due: 1, retained: 1, rate: 1000 }].map(AN.retCell),
    [{ text: 'لم يحن', sub: '', level: 0 }, { text: '0.0%', sub: '0 من 4', level: 0 }, { text: '25.0%', sub: '1 من 4', level: 2 }, { text: '66.7%', sub: '2 من 3', level: 3 }, { text: '100.0%', sub: '1 من 1', level: 4 }]);
  assert.deepEqual([null, 0, 1, 2, 3, 10, 11, 103, 111].map(AN.churnBase), ['لا تُحسب: لا لقطة لأول يوم في الفترة.', 'لا تُحسب: لا متجر مدفوعاً في أول يوم.',
    'من متجر مدفوع واحد في أول يوم من الفترة.', 'من متجرين مدفوعين في أول يوم من الفترة.', 'من 3 متاجر مدفوعة في أول يوم من الفترة.', 'من 10 متاجر مدفوعة في أول يوم من الفترة.',
    'من 11 متجراً مدفوعاً في أول يوم من الفترة.', 'من 103 متاجر مدفوعة في أول يوم من الفترة.', 'من 111 متجراً مدفوعاً في أول يوم من الفترة.'], 'Arabic number agreement');
  assert.deepEqual(AN.FLOWS.map((f) => f[0]), ['new', 'activations', 'churned', 'suspended', 'reactivated', 'upgrades', 'downgrades'], 'the flows flowMetrics returns');
});

test('the weights form, the sum, a signal value and the points (P5-U.3)', () => {
  const W = B.DEFAULTS.health_weights, f = AN.weightsForm(W);
  assert.deepEqual(f, { login: '20', activity: '20', invoices: '25', inventory: '10', sync: '10', payment: '15' });
  assert.deepEqual(AN.weightsForm(null), { login: '', activity: '', invoices: '', inventory: '', sync: '', payment: '' });
  assert.deepEqual(AN.weightsOf(f), W);
  assert.equal(AN.weightsProblem(AN.weightsOf(f)), null);
  assert.deepEqual(AN.weightsOf({ ...f, login: ' 21 ' }).login, 21, 'trimmed');
  for (const bad of ['1.5', '-3', '', 'x', '1e2', '1000', '٢٠']) {
    const w = AN.weightsOf({ ...f, login: bad });
    assert.ok(AN.weightsProblem(w), 'refused: ' + bad);
    assert.equal(AN.weightsSum({ ...f, login: bad }), null, bad);
  }
  assert.equal(AN.weightsSum(f), 100);
  assert.equal(AN.weightsSum({ ...f, login: '30' }), 110);
  assert.equal(AN.weightsProblem(AN.weightsOf({ ...f, login: '30' })), 'مجموع الأوزان 110، ويجب أن يكون 100');
  const t = (x) => 'T' + x;
  assert.deepEqual([['login', null], ['login', 5], ['activity', 7], ['invoices', 12], ['inventory', 0], ['sync', undefined], ['payment', 'grace'], ['payment', null]].map(([k, v]) => AN.signalValue(k, v, t)),
    ['لا شيء', 'T5', 'T7', '12', '0', '0', 'سماح', 'بلا اشتراك']);
  assert.deepEqual([7.4, 0, 20, NaN, null, '3'].map(AN.points), ['7.4', '0', '20', '—', '—', '—']);
});

test('the line of an action-list row, with the server values as they are (P5-U.4)', () => {
  const t = (x) => 'T' + x;
  assert.equal(AN.actionLine('at_risk', { reason: 'grace', score: 55 }, t), 'في مهلة السماح · الدرجة 55');
  assert.equal(AN.actionLine('at_risk', { reason: 'low_score', score: 12 }, t), 'درجة الصحة منخفضة · الدرجة 12');
  assert.equal(AN.actionLine('ending_trials', { access_ends_at: 9, days_left: 2 }, t), 'تنتهي التجربة T9 · بعد 2 يوم');
  assert.equal(AN.actionLine('ending_trials', { access_ends_at: 9, days_left: null }, t), 'تنتهي التجربة T9');
  assert.equal(AN.actionLine('grace', { access_ends_at: 4, open_order: true }, t), 'القراءة فقط T4 · طلب دفع مفتوح');
  assert.equal(AN.actionLine('grace', { access_ends_at: 4, open_order: false }, t), 'القراءة فقط T4 · بلا طلب دفع');
  assert.equal(AN.actionLine('upgrade', { branches: 4, max_branches: 5, users: 2, max_users: 10, over: ['branches'] }, t), 'الفروع 4 من 5');
  assert.equal(AN.actionLine('upgrade', { branches: 4, max_branches: 5, users: 8, max_users: 10, over: ['branches', 'users'] }, t), 'الفروع 4 من 5 · المستخدمون 8 من 10');
  assert.equal(AN.actionLine('unpaid_orders', { kind: 'renew', amount_iqd: 1250000, created_at: 1, expires_at: 2 }, t), 'تجديد · 1,250,000 د.ع · منذ T1 · تنتهي المهلة T2');
  assert.deepEqual([AN.CARD_ROWS, AN.SERVER_ROWS], [5, 200]);
});

