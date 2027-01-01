'use strict';
// Golden cases for prices.js. Network is always stubbed (fetchImpl); secrets come from fixed env values.
const { open } = require('../db');
const P = require('../prices');

const NOW = Date.UTC(2026, 5, 15, 9, 0, 0);
const HOUR = 3600e3;
const STORE = 'G1';
const SECRET = 'golden-test-key';
// Fixed ciphertext of 'IQW-TEST-KEY-0001' under DATA_KEY=golden-test-key (generated once; decrypt is deterministic).
// P8a.4 (SEC-1): v2:<kid>: of the same key (dec reads v2 only since P8a.4); the v1: blob it replaces was
// 'v1:N+rpwYnnC9QACEKcDAy0hTMA+G1W55gx57csH7oBxKWM/w2EkLmWiJjuHDuY', and test-pg/rekey-v1.test.js still reads it with openV1.
const FIXED_BLOB = 'v2:MJ7TlENDALIl:VPlrcQlE/MGzrlROLBBJnckil6WbDCHDPYWjc/zP6Cx50DvkwDaEHW9dPa59';
const PLAIN_KEY = 'IQW-TEST-KEY-0001';
const NOKEY = { DATA_KEY: undefined, JWT_SECRET: undefined, IQW_BASE: undefined };
const WITH_SECRET = { DATA_KEY: SECRET, JWT_SECRET: undefined, IQW_BASE: undefined };

const cases = [];
const add = (id, input, exec, env) => cases.push({ id, input, exec, env });

// ---- DAILY_LIMIT and parseGold (IQWealth shapes and tolerant readers)
add('DAILY_LIMIT/constant', null, () => P.DAILY_LIMIT);

const goldByCarat = (extra = {}) => ({
  data: {
    gramByCarat: [
      { karat: 24, iqd: 120000, usd: 91.6, mithqalIqd: 600000 }, { karat: 22, iqd: 110000, usd: 84, mithqalIqd: 550000 },
      { karat: 21, iqd: 105000, usd: 80.2, mithqalIqd: 525000 }, { karat: 18, iqd: 90000, usd: 68.7, mithqalIqd: 450000 },
      { karat: 14, iqd: 72000, usd: 55, mithqalIqd: 360000 }, { karat: 9, iqd: 50000, usd: 38.2, mithqalIqd: 250000 },
    ],
    previous: [{ karat: 24, iqd: 1 }], history: [{ karat: 24, iqd: 2 }], iraqi: { k24: 3 },
  },
  asOf: '2026-06-15T06:00:00Z', license: 'CC-BY-4.0', attribution: 'Source: IQWealth',
  ...extra,
});
const parseCases = [
  ['iqwealth-gramByCarat', goldByCarat()],
  ['iqwealth-string-numbers', { data: { gramByCarat: [{ karat: 24, iqd: '120,000' }, { karat: 21, iqd: '105,000' }, { karat: 18, iqd: '90,000' }] } }],
  ['karat_24-objects', { karat_24: { gram: 120000, mithqal: 600000 }, karat_21: { gram: 105000 }, karat_18: { gram: 90000 } }],
  ['bare-numeric-keys', { 24: 120000, 21: 105000, 18: 90000 }],
  ['array-root-price-field', [{ karat: 24, price: 120000 }, { karat: 18, price: 90000 }]],
  ['array-root-carat-field', [{ carat: 21, value: 105000 }, { carat: 18, per_gram: 90000 }]],
  ['data.gold-with-k-suffix', { data: { gold: { '24k': 120000, '18kt': 90000, '21karat': 105000 } } }],
  ['data.prices-with-underscores', { data: { prices: { karat_18: { iqd: 90000 }, karat_24: { iqd: 120000 } } } }],
  ['zero-negative-ignored', { 24: 0, 21: -5, 18: 90000 }],
  ['non-numeric-ignored', { 24: 'abc', 21: null, 18: 90000 }],
  ['out-of-set-karats-ignored', { 100: 5, 20: 1000, 24: 120000, 18: 90000, 21: 105000 }],
  ['uppercase-K-prefix', { K24: 120000, K18: 90000 }],
  ['arabic-label-key', { 'عيار 24': 120000, 'عيار 18': 90000 }],
  ['fraction-rounding', { 24: 120000.5, 21: 104999.4, 18: 89999.5 }],
  ['null-json', null],
  ['empty-object', {}],
  ['empty-array', []],
  ['timestamp-generatedAt', { generatedAt: '2026-06-15T05:00:00Z', 24: 120000, 18: 90000 }],
  ['timestamp-numeric-in-data', { data: { timestamp: 1750000000, 24: 120000 } }],
  ['long-attribution-truncated', { attribution: 'A'.repeat(400), 24: 120000 }],
  ['license-object-serialized', { license: { type: 'paid', tier: 2 }, 24: 120000 }],
  ['mithqal-only-no-gram', { 24: { mithqalIqd: 600000 } }],
];
for (const [name, json] of parseCases) add(`parseGold/${name}`, json, () => P.parseGold(json));

// ---- validate: mandatory 18/21/24 present and > 0; strict descending order among present karats
const validateCases = [
  ['full-valid', { 24: 120000, 22: 110000, 21: 105000, 18: 90000, 14: 72000, 9: 50000 }],
  ['missing-18', { 24: 120000, 21: 105000 }],
  ['missing-21', { 24: 120000, 18: 90000 }],
  ['missing-24', { 21: 105000, 18: 90000 }],
  ['22-optional-valid', { 24: 120000, 21: 105000, 18: 90000 }],
  ['24-equals-22', { 24: 110000, 22: 110000, 21: 105000, 18: 90000 }],
  ['22-above-24', { 24: 100000, 22: 110000, 21: 105000, 18: 90000 }],
  ['14-not-below-18', { 24: 120000, 21: 105000, 18: 90000, 14: 90000 }],
  ['9-above-14', { 24: 120000, 21: 105000, 18: 90000, 14: 72000, 9: 80000 }],
  ['zero-18-is-missing', { 24: 120000, 21: 105000, 18: 0 }],
  ['negative-18-is-missing', { 24: 120000, 21: 105000, 18: -1 }],
  ['minimal-strictly-descending', { 24: 3, 21: 2, 18: 1 }],
  ['all-equal-rejected', { 24: 1, 21: 1, 18: 1 }],
  ['string-prices-compared-lexicographically', { 24: '120000', 21: '105000', 18: '90000' }],
  ['empty-map', {}],
];
for (const [name, p] of validateCases) add(`validate/${name}`, p, () => P.validate(p));

// ---- enc / dec (AES-256-GCM, key derived from DATA_KEY or JWT_SECRET)
add('dec/empty-string', '', () => P.dec(''), WITH_SECRET);
add('dec/unknown-prefix', 'v0:abc', () => P.dec('v0:abc'), WITH_SECRET);
add('dec/fixed-blob-right-key', FIXED_BLOB, () => P.dec(FIXED_BLOB), WITH_SECRET);
add('dec/fixed-blob-wrong-key', FIXED_BLOB, () => P.dec(FIXED_BLOB), { DATA_KEY: 'other-key', JWT_SECRET: undefined, IQW_BASE: undefined });
add('dec/fixed-blob-no-secret', FIXED_BLOB, () => P.dec(FIXED_BLOB), NOKEY);
add('dec/tampered-last-char', FIXED_BLOB.slice(0, -1) + (FIXED_BLOB.slice(-1) === 'A' ? 'B' : 'A'), () => P.dec(FIXED_BLOB.slice(0, -1) + (FIXED_BLOB.slice(-1) === 'A' ? 'B' : 'A')), WITH_SECRET);
add('dec/jwt-secret-fallback-is-not-same-key', FIXED_BLOB, () => P.dec(FIXED_BLOB), { DATA_KEY: undefined, JWT_SECRET: SECRET, IQW_BASE: undefined });
add('enc/no-secret-throws', 'x', () => P.enc('x'), NOKEY);
add('enc-dec/roundtrip-ascii', 'API-KEY-123', () => ({ plain: P.dec(P.enc('API-KEY-123')), prefix: P.enc('API-KEY-123').startsWith('v1:'), length: P.enc('API-KEY-123').length }), WITH_SECRET);
add('enc-dec/roundtrip-arabic', 'مفتاح-٣٢', () => ({ plain: P.dec(P.enc('مفتاح-٣٢')), length: P.enc('مفتاح-٣٢').length }), WITH_SECRET);
add('enc-dec/roundtrip-empty', '', () => ({ plain: P.dec(P.enc('')), length: P.enc('').length }), WITH_SECRET);

// ---- syncStore: scheduling, quota, jump guard, and error mapping. Each case builds its own store row.
function stubFetch(reply) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET' });
    return {
      ok: reply.status >= 200 && reply.status < 300, status: reply.status,
      json: async () => { if (reply.bad) throw new SyntaxError('Unexpected token < in JSON'); return reply.body; },
    };
  };
  return { fetchImpl, calls };
}
const goldFor = (prices) => ({ data: { gramByCarat: Object.entries(prices).map(([k, v]) => ({ karat: +k, iqd: v })) } });
const PRICES_A = { 24: 120000, 22: 110000, 21: 105000, 18: 90000, 14: 72000, 9: 50000 };

async function scenario(s) {
  const db = await open(':memory:');
  db.prepare('INSERT INTO stores(id,name,created_at,price_source,iqw_key,iqw_license,iqw_interval,iqw_status,iqw_pause_until,iqw_review) VALUES(?,?,?,?,?,?,?,?,?,0)')
    .run(STORE, 'محل الاختبار', NOW - 100 * 864e5, s.source ?? 'iqwealth', s.key === undefined ? FIXED_BLOB : s.key, s.license ?? 1, s.interval ?? 30, s.status ?? '', s.pauseUntil ?? 0);
  db.prepare('INSERT INTO branches(id,store_id,name,active) VALUES(?,?,?,1)').run('main', STORE, 'الفرع الرئيسي');
  for (const [k, price, t] of s.history ?? []) db.prepare('INSERT INTO price_history(store_id,t,k,price,by,source) VALUES(?,?,?,?,?,?)').run(STORE, t, k, price, 'المالك', 'manual');
  const { fetchImpl, calls } = stubFetch(s.reply ?? { status: 200, body: goldFor(PRICES_A) });
  return { db, fetchImpl, calls, opts: { now: NOW, fetchImpl, ...(s.opts ?? {}) } };
}
const after = (db, calls, result) => ({
  result,
  calls: calls.map((c) => c.method + ' ' + c.url),
  status_after: JSON.parse(db.prepare('SELECT iqw_status FROM stores WHERE id=?').get(STORE).iqw_status || '{}'),
  pause_after: db.prepare('SELECT iqw_pause_until p FROM stores WHERE id=?').get(STORE).p,
  history_rows: db.prepare('SELECT COUNT(*) c FROM price_history WHERE store_id=?').get(STORE).c,
  latest: Object.fromEntries(db.prepare('SELECT k, price FROM price_history WHERE store_id=? AND id IN (SELECT MAX(id) FROM price_history WHERE store_id=? GROUP BY k) ORDER BY k').all(STORE, STORE).map((r) => [r.k, r.price])),
});
const H = (n) => NOW - n * HOUR;
const syncCases = [
  ['manual-source-skipped', { source: 'manual' }],
  ['no-license-ack-skipped', { license: 0 }],
  ['pause-override-skipped', { pauseUntil: NOW + HOUR }],
  ['interval-not-elapsed', { status: JSON.stringify({ t: H(0.1) }) }],
  ['interval-exactly-elapsed-proceeds', { status: JSON.stringify({ t: NOW - 30 * 60e3 }) }],
  ['interval-one-ms-short-skipped', { status: JSON.stringify({ t: NOW - (30 * 60e3 - 1) }) }],
  ['no-key-message', { key: '' }],
  ['first-sync-applies', {}],
  ['same-prices-recent-no-apply', { history: [[24, 120000, H(1)], [22, 110000, H(1)], [21, 105000, H(1)], [18, 90000, H(1)], [14, 72000, H(1)], [9, 50000, H(1)]] }],
  ['same-18-21-24-recent-no-apply', { history: [[24, 120000, H(1)], [21, 105000, H(1)], [18, 90000, H(1)]], reply: { status: 200, body: goldFor({ 24: 120000, 21: 105000, 18: 90000 }) } }],
  ['same-prices-stale-6h-applies', { history: [[24, 120000, H(7)], [21, 105000, H(7)], [18, 90000, H(7)]] }],
  ['same-prices-exactly-6h-not-stale', { history: [[24, 120000, H(6)], [21, 105000, H(6)], [18, 90000, H(6)]] }],
  ['change-exactly-15pct-not-a-jump', { history: [[24, 100000, H(1)], [21, 90000, H(1)], [18, 80000, H(1)]], reply: { status: 200, body: goldFor({ 24: 115000, 21: 90000, 18: 80000 }) } }],
  ['change-15pct-plus-1-is-pending', { history: [[24, 100000, H(1)], [21, 90000, H(1)], [18, 80000, H(1)]], reply: { status: 200, body: goldFor({ 24: 115001, 21: 90000, 18: 80000 }) } }],
  ['drop-20pct-pending', { history: [[24, 100000, H(1)], [21, 70000, H(1)], [18, 60000, H(1)]], reply: { status: 200, body: goldFor({ 24: 80000, 21: 70000, 18: 60000 }) } }],
  ['jump-only-in-22-ignored', { history: [[24, 200000, H(1)], [22, 110000, H(1)], [21, 105000, H(1)], [18, 90000, H(1)]], reply: { status: 200, body: goldFor({ 24: 200000, 22: 160000, 21: 105000, 18: 90000 }) } }],
  ['http-401-message', { reply: { status: 401, body: {} } }],
  ['http-403-message', { reply: { status: 403, body: {} } }],
  ['http-429-quota-message', { reply: { status: 429, body: {} } }],
  ['http-500-unexpected', { reply: { status: 500, body: {} } }],
  ['invalid-json-body', { reply: { status: 200, bad: true } }],
  ['missing-24-validation', { reply: { status: 200, body: goldFor({ 21: 105000, 18: 90000 }) } }],
  ['order-violation-validation', { reply: { status: 200, body: goldFor({ 24: 100000, 22: 110000, 21: 105000, 18: 90000 }) } }],
  ['quota-89-allows-90th-call', { status: JSON.stringify({ req: { d: '2026-06-15', n: 89 } }) }],
  ['quota-90-blocks-without-fetch', { status: JSON.stringify({ req: { d: '2026-06-15', n: 90 } }) }],
  ['quota-resets-next-utc-day', { status: JSON.stringify({ req: { d: '2026-06-14', n: 90 } }) }],
  ['force-bypasses-pause-and-interval', { pauseUntil: NOW + HOUR, status: JSON.stringify({ t: NOW - 60e3 }), opts: { force: true } }],
];
for (const [name, s] of syncCases) {
  const input = { ...s, key: s.key === undefined ? 'FIXED_BLOB' : s.key };
  add(`syncStore/${name}`, input, async () => {
    const sc = await scenario(s);
    const r = await P.syncStore(sc.db, STORE, sc.opts);
    return after(sc.db, sc.calls, r);
  }, WITH_SECRET);
}
add('syncAll/manual-and-iqwealth-stores', { stores: ['manual', 'iqwealth'] }, async () => {
  const db = await open(':memory:');
  db.prepare('INSERT INTO stores(id,name,created_at,price_source) VALUES(?,?,?,?)').run('M1', 'يدوي', NOW, 'manual');
  db.prepare('INSERT INTO stores(id,name,created_at,price_source,iqw_key,iqw_license,iqw_review) VALUES(?,?,?,?,?,1,0)').run('G2', 'آلي', NOW, 'iqwealth', FIXED_BLOB);
  db.prepare('INSERT INTO branches(id,store_id,name,active) VALUES(?,?,?,1)').run('main', 'G2', 'الفرع الرئيسي');
  const { fetchImpl, calls } = stubFetch({ status: 200, body: goldFor(PRICES_A) });
  const out = await P.syncAll(db, { now: NOW, fetchImpl });
  return { out: out.map(([id, r]) => [id, r]), calls: calls.map((c) => c.url) };
}, WITH_SECRET);

// ---- applyPending: owner approval of a held jump
add('applyPending/no-pending', {}, async () => {
  const db = await open(':memory:');
  db.prepare('INSERT INTO stores(id,name,created_at,price_source,iqw_status) VALUES(?,?,?,?,?)').run(STORE, 'محل', NOW, 'iqwealth', '');
  return P.applyPending(db, STORE, 'المالك', NOW);
});
add('applyPending/unknown-store-throws', { pending: null }, async () => P.applyPending(await open(':memory:'), 'NOPE', 'المالك', NOW));
add('applyPending/pending-applied', { pending: PRICES_A }, async () => {
  const db = await open(':memory:');
  db.prepare('INSERT INTO stores(id,name,created_at,price_source,iqw_status) VALUES(?,?,?,?,?)').run(STORE, 'محل', NOW, 'iqwealth', JSON.stringify({ ok: false, pending: { prices: PRICES_A, ts: null } }));
  db.prepare('INSERT INTO branches(id,store_id,name,active) VALUES(?,?,?,1)').run('main', STORE, 'الفرع الرئيسي');
  const r = await P.applyPending(db, STORE, 'المالك', NOW);
  return { r, status: JSON.parse(db.prepare('SELECT iqw_status s FROM stores WHERE id=?').get(STORE).s), rows: db.prepare('SELECT k,price FROM price_history ORDER BY k').all().map((x) => [x.k, x.price]) };
});
add('applyPending/invalid-pending-rejected-by-ops', { pending: { 24: 0 } }, async () => {
  const db = await open(':memory:');
  db.prepare('INSERT INTO stores(id,name,created_at,price_source,iqw_status) VALUES(?,?,?,?,?)').run(STORE, 'محل', NOW, 'iqwealth', JSON.stringify({ ok: false, pending: { prices: { 24: 0 }, ts: null } }));
  db.prepare('INSERT INTO branches(id,store_id,name,active) VALUES(?,?,?,1)').run('main', STORE, 'الفرع الرئيسي');
  return P.applyPending(db, STORE, 'المالك', NOW);
});

// ---- testConnection: diagnostic call that spends one unit of the quota
const tc = (name, input, s, env = WITH_SECRET) => add(`testConnection/${name}`, input, async () => {
  const sc = await scenario(s.store ?? {});
  const r = await P.testConnection(sc.db, STORE, s.key, { now: NOW, fetchImpl: sc.fetchImpl });
  return { r, calls: sc.calls.map((c) => c.url), status: JSON.parse(sc.db.prepare('SELECT iqw_status s FROM stores WHERE id=?').get(STORE).s || '{}') };
}, env);
tc('no-key-anywhere', { key: undefined }, { key: undefined, store: { key: '' } }, NOKEY);
tc('explicit-key-valid-reply', { key: PLAIN_KEY }, { key: PLAIN_KEY, store: { reply: { status: 200, body: goldByCarat() } } });
tc('stored-key-decrypted', { key: undefined }, { store: { reply: { status: 200, body: goldByCarat() } } });
tc('invalid-reply-reports-validation', { key: PLAIN_KEY }, { key: PLAIN_KEY, store: { reply: { status: 200, body: goldFor({ 21: 105000 }) } } });
tc('http-401-reported', { key: PLAIN_KEY }, { key: PLAIN_KEY, store: { reply: { status: 401, body: {} } } });
tc('quota-reached-refused', { key: PLAIN_KEY }, { key: PLAIN_KEY, store: { status: JSON.stringify({ req: { d: '2026-06-15', n: 90 } }), reply: { status: 200, body: goldByCarat() } } });

module.exports = {
  module: 'prices',
  source: 'prices.js',
  cases,
};
