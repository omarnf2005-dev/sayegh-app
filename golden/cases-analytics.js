'use strict';
// Golden cases for analytics.js. Store datasets are generated from fixed seeds and a pinned "now".
const crypto = require('node:crypto');
const { open } = require('../db');
const A = require('../analytics');

const DAY = 864e5;
const NOW = Date.UTC(2026, 5, 15, 9, 0, 0); // 2026-06-15 12:00 in Asia/Baghdad (pinned in lib.js)
const STORE = 'G1';
const ORIGINS = ['الإماراتي', 'التركي', 'السعودي'];
const KARATS = [9, 14, 18, 21, 22, 24];
const BASE_PRICE = { 9: 50000, 14: 72000, 18: 90000, 21: 105000, 22: 110000, 24: 120000 };
const FEE = { 14: 3000, 18: 4000, 21: 5000, 22: 5500, 24: 6000 };
const STAMP = 2000;

// Deterministic PRNG (mulberry32, fixed seeds).
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pad = (n, w = 5) => String(n).padStart(w, '0');
const monthMult = [1, 1, 1.3, 1, 1, 1, 1.6, 1.8, 1, 1, 1, 1.2]; // wedding season (Jul/Aug) and pre-Eid peaks

// Build one store dataset. Returns {db: null, log, digest}. Digest covers every row so input drift is detected.
// open() is async (M1.2.11e) but case inputs need the digest at module load, so build only records the rows;
// materialize() (awaited by spec.prepare, before any case runs) opens the database and replays the rows in order.
function build(name) {
  const log = [];
  const ins = (table, row) => { log.push([table, row]); };
  const spec = SPECS[name];
  ins('stores', { id: STORE, name: 'محل الاختبار', created_at: NOW - 900 * DAY, conc_pct: spec.conc, waste_max_pct: 3, lead_days: 7, po_tol_pct: 0.5, currency: 'د.ع' });
  ins('branches', { id: 'main', store_id: STORE, name: 'الفرع الرئيسي', active: 1 });
  for (const o of ORIGINS) ins('origins', { store_id: STORE, name: o, active: 1 });
  for (const o of ORIGINS) for (const k of [14, 18, 21, 22, 24]) ins('wages', { store_id: STORE, origin: o, k, fee: FEE[k] });

  if (spec.days > 0 || spec.single) {
    for (const k of KARATS) {
      ins('price_history', { store_id: STORE, t: NOW - 400 * DAY, k, price: BASE_PRICE[k], by: 'المالك', source: 'manual' });
      ins('price_history', { store_id: STORE, t: NOW - 5 * DAY, k, price: Math.round(BASE_PRICE[k] * 1.1), by: 'المالك', source: 'api' });
    }
  }

  if (spec.single) {
    ins('items', { id: 'it1', store_id: STORE, name: 'خاتم وحيد', w: 10, k: 21, origin: 'الإماراتي', status: 'جديد', stamped: 1, stamp_no: 'ST1', barcode: 'GD00000001', note: '', ver: 1, updated_at: NOW - 10 * DAY, added_at: NOW - 10 * DAY, cost: null, branch_id: 'main' });
    const lines = [{ item: { id: 'x1', name: 'خاتم وحيد', origin: 'الإماراتي', k: 21, w: 3 }, gp: 115500, metal: 346500, wage: 3000, stamp: STAMP, total: 351500, cost: null, fee: 5000, wage_override: 0 }];
    ins('invoices', { store_id: STORE, t: NOW - 5 * DAY, by: 'علي', received: 1, pay: 'cash', branch_id: 'main', card_no: null, customer: null, ex_ref: null, device: null, cust_id: null, id: 'inv-S00001', no: 'S-00001', type: 'sale', lines: JSON.stringify(lines), total: 351500 });
    if (spec.singleSupplier) {
      ins('suppliers', { id: 's1', store_id: STORE, name: 'مورد وحيد', phone: '', notes: '', active: 1 });
      ins('purchase_orders', { id: 'po1', store_id: STORE, no: 'PO-0001', supplier_id: 's1', currency: 'USD', fx_rate: 1310, lines: JSON.stringify([{ origin: 'الإماراتي', k: 21, w: 10, price: 105000 }]), shipping: 0, fees: 0, due: '2026-06-01', status: 'received', created_t: NOW - 20 * DAY, received_t: NOW - 18 * DAY, by: 'المالك' });
      ins('po_receipts', { id: 'rc1', store_id: STORE, po_id: 'po1', t: NOW - 18 * DAY, by: 'المالك', w_total: 10, value_iqd: 1050000, extra_iqd: 0, unstamped: 0, pieces: 2, closing: 1, detail: JSON.stringify({ lines: { 0: 10 } }), note: '' });
    }
    return finish(log, name, { single: true });
  }

  if (spec.days > 0) populate(ins, spec);
  return finish(log, name, {});
}

async function materialize(entry) { // returns the handle; the caller assigns entry.db
  const db = await open(':memory:');
  const stmts = new Map();
  for (const [table, row] of entry.log) {
    const keys = Object.keys(row);
    const sql = `INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`;
    if (!stmts.has(sql)) stmts.set(sql, db.prepare(sql));
    stmts.get(sql).run(...keys.map((k) => (row[k] === undefined ? null : row[k])));
  }
  return db;
}

function finish(log, name, extra) {
  return { db: null, log, digest: crypto.createHash('sha256').update(JSON.stringify(log)).digest('hex'), name, extra };
}

const SPECS = {
  empty: { days: 0, conc: 50 },
  single: { days: 0, single: true, conc: 50 },
  half: { days: 180, salesPerDay: 0.7, seed: 7, conc: 40, fraud: true },
  full: { days: 780, salesPerDay: 0.9, seed: 11, conc: 45, fraud: true },
  single_supplier: { days: 0, single: true, singleSupplier: true, conc: 50 },
};

function populate(ins, spec) {
  const r = rng(spec.seed);
  const pick = (arr) => arr[Math.floor(r() * arr.length)];
  const customers = ['أحمد', 'زينب', 'مروان', 'نور', 'حسن', 'ليلى'].map((n, i) => ({ id: 'c' + i, store_id: STORE, name: n, phone: '', id_no: '', token: 'tok-' + i, created_at: NOW - 800 * DAY, active: i === 5 ? 0 : 1 }));
  for (const c of customers) ins('customers', c);
  const sellers = ['علي', 'سارة', 'محمد'];

  // Stock items: explicit age boundaries (30/31/60/61/90/91/180/181 days) plus random ones.
  const ages = [0, 30, 31, 60, 61, 90, 91, 180, 181, 400];
  let itemNo = 0;
  const addItem = (origin, k, w, status, added) => {
    itemNo++;
    ins('items', { id: 'it' + pad(itemNo), store_id: STORE, name: `قطعة ${itemNo}`, w, k, origin, status, stamped: 1, stamp_no: 'ST' + itemNo, barcode: 'GD' + pad(itemNo, 8), note: '', ver: 1, updated_at: added, added_at: added, cost: null, branch_id: 'main' });
  };
  ages.forEach((a, i) => addItem(ORIGINS[i % 3], KARATS[i % 6], Math.round((1 + r() * 9) * 100) / 100, 'جديد', NOW - a * DAY));
  for (let i = 0; i < 30; i++) addItem(pick(ORIGINS), pick([14, 18, 21, 22, 24]), Math.round((0.5 + r() * 15) * 1000) / 1000, 'جديد', NOW - Math.floor(r() * 200) * DAY);
  for (let i = 0; i < 4; i++) addItem(pick(ORIGINS), pick([9, 14, 18, 21]), Math.round((1 + r() * 5) * 100) / 100, pick(['محجوزة', 'أمانة', 'عند الورشة', 'مباع']), NOW - 20 * DAY);
  for (let i = 0; i < 3; i++) addItem('كسر', pick([14, 18, 21]), Math.round((2 + r() * 40) * 100) / 100, 'كسر', NOW - Math.floor(r() * 60) * DAY);

  // Scrap purchases (type scrap) and sales with ex_ref (exchange) every few days.
  let invNo = 0;
  const scrapNos = [];
  const priceAt = (k, t) => (t >= NOW - 5 * DAY ? Math.round(BASE_PRICE[k] * 1.1) : BASE_PRICE[k]);
  const invoiceBase = (t) => ({ store_id: STORE, t, by: pick(sellers), received: 1, pay: 'cash', branch_id: 'main', card_no: null, customer: null, ex_ref: null, device: null, cust_id: null });
  for (let d = spec.days - 1; d >= 0; d--) {
    if (r() < 0.12) {
      invNo++;
      const t = NOW - d * DAY - Math.floor(r() * 10) * 3600e3;
      const k = pick([14, 18, 21, 24]), w = Math.round((1 + r() * 12) * 100) / 100, total = Math.round(w * priceAt(k, t) * 0.8);
      const no = 'K-' + pad(invNo);
      scrapNos.push({ no, t, k, w });
      ins('invoices', { ...invoiceBase(t), id: 'inv-' + no, no, type: 'scrap', lines: JSON.stringify([{ item: { id: 'sc' + invNo, name: 'كسر', origin: 'كسر', k, w }, gp: priceAt(k, t), metal: total, wage: 0, stamp: 0, total }]), total });
    }
  }

  let saleNo = 0;
  for (let d = spec.days - 1; d >= 0; d--) {
    const t0 = NOW - d * DAY;
    const mo = new Date(t0).getMonth();
    const per = spec.salesPerDay * monthMult[mo];
    const n = Math.floor(per) + (r() < per - Math.floor(per) ? 1 : 0);
    for (let j = 0; j < n; j++) {
      saleNo++;
      const hour = r() < 0.04 ? 1 : 9 + Math.floor(r() * 10); // a few night-time sales for the odd-hours rule
      const t = t0 - (24 - hour) * 3600e3 + Math.floor(r() * 3600e3);
      const lines = [];
      const nl = 1 + Math.floor(r() * 3);
      for (let li = 0; li < nl; li++) {
        const origin = pick(ORIGINS), k = pick(KARATS), w = Math.round((0.3 + r() * 14) * 100) / 100;
        const gp = priceAt(k, t), metal = Math.round(w * gp);
        const fee = FEE[k] || 0;
        const override = spec.fraud && r() < 0.06;
        const feeUsed = override ? Math.round(fee * 0.3) : fee;
        const wage = Math.round(feeUsed * w / 5);
        const cost = r() < 0.8 ? Math.round(w * BASE_PRICE[k] * 0.95) : null;
        lines.push({ item: { id: 'x' + saleNo + '-' + li, name: `قطعة ${saleNo}-${li}`, origin, k, w }, gp, metal, wage, stamp: STAMP, total: metal + wage + STAMP, cost, fee: feeUsed, wage_override: override ? 1 : 0 });
      }
      const total = lines.reduce((s, l) => s + l.total, 0);
      const row = { ...invoiceBase(t), by: spec.fraud && r() < 0.2 ? 'محمد' : pick(sellers), id: 'inv-S' + pad(saleNo), no: 'S-' + pad(saleNo), type: 'sale', lines: JSON.stringify(lines), total };
      if (r() < 0.35) row.cust_id = 'c' + Math.floor(r() * 5);
      if (scrapNos.length && r() < 0.03) row.ex_ref = scrapNos[scrapNos.length - 1].no;
      if (r() < 0.1) row.pay = 'card', row.card_no = '4421';
      ins('invoices', row);
    }
  }

  // Suppliers, purchase orders, receipts (incl. a late delivery and an open PO).
  ins('suppliers', { id: 's1', store_id: STORE, name: 'مورد الإمارات', phone: '', notes: '', active: 1 });
  ins('suppliers', { id: 's2', store_id: STORE, name: 'مورد تركيا', phone: '', notes: '', active: 1 });
  let poNo = 0;
  for (let d = spec.days - 1; d >= 0; d -= 45) {
    poNo++;
    const created = NOW - d * DAY, due = new Date(created + 20 * DAY).toISOString().slice(0, 10);
    const lineW = 40 + Math.floor(r() * 40);
    const lines = [{ origin: 'الإماراتي', k: 21, w: lineW, price: 105000 }, { origin: 'التركي', k: 18, w: lineW / 2, price: 90000 }];
    const received = poNo % 4 !== 0;
    const late = poNo % 3 === 0;
    const recvT = received ? created + (late ? 25 : 12) * DAY : null;
    ins('purchase_orders', { id: 'po' + poNo, store_id: STORE, no: 'PO-' + pad(poNo, 4), supplier_id: poNo % 2 ? 's1' : 's2', currency: 'USD', fx_rate: 1310, lines: JSON.stringify(lines), shipping: 0, fees: 0, due, status: received ? 'received' : 'open', created_t: created, received_t: recvT, by: 'المالك' });
    if (received) {
      const w = lineW + lineW / 2 - (poNo % 5 === 0 ? lineW * 0.04 : 0);
      ins('po_receipts', { id: 'rc' + poNo, store_id: STORE, po_id: 'po' + poNo, t: recvT, by: 'المالك', w_total: w, value_iqd: Math.round(w * 100000), extra_iqd: 15000, unstamped: poNo % 6 === 0 ? 2 : 0, pieces: 12, closing: 1, detail: JSON.stringify({ lines: { 0: lineW, 1: lineW / 2 } }), note: '' });
    } else {
      ins('po_receipts', { id: 'rc' + poNo, store_id: STORE, po_id: 'po' + poNo, t: created + DAY, by: 'المالك', w_total: 10, value_iqd: 1000000, extra_iqd: 0, unstamped: 0, pieces: 1, closing: 0, detail: JSON.stringify({ lines: { 0: 10 } }), note: '' });
    }
    ins('supplier_payments', { id: 'sp' + poNo, store_id: STORE, supplier_id: poNo % 2 ? 's1' : 's2', t: created + 3 * DAY, amount: 500000 * (1 + (poNo % 3)), note: '', by: 'المالك' });
  }
  // Workshops and work orders (one workshop over the waste threshold).
  ins('workshops', { id: 'w1', store_id: STORE, name: 'ورشة الكرخ', phone: '', token: 'wtok1', active: 1 });
  ins('workshops', { id: 'w2', store_id: STORE, name: 'ورشة الرصافة', phone: '', token: 'wtok2', active: 1 });
  for (let i = 0; i < 8; i++) {
    const ws = i % 2 ? 'w2' : 'w1', w_in = 50 + i * 3, loss = ws === 'w2' ? w_in * 0.045 : w_in * 0.012;
    const sent = NOW - (60 - i * 6) * DAY;
    ins('work_orders', { id: 'wo' + i, store_id: STORE, no: 'WO-' + pad(i, 3), workshop_id: ws, t_sent: sent, due: new Date(sent + 14 * DAY).toISOString().slice(0, 10), w_in, k: 21, descr: 'تصليح', w_expected: w_in * 0.98, item_ids: '[]', status: i < 6 ? 'received' : 'open', gp_in: 105000, received_t: i < 6 ? sent + (i % 3 === 0 ? 16 : 10) * DAY : null, w_out: i < 6 ? w_in - loss : null, loss_g: i < 6 ? loss : null, loss_pct: i < 6 ? loss / w_in * 100 : null, fee: 5000, total_cost: 0, late_days: i % 3 === 0 ? 2 : 0, note: '', by: 'المالك', branch_id: 'main' });
  }
  // Pledges (amanat): due today counts as due (<=), tomorrow does not, a returned pledge is closed.
  const today = new Date(NOW).toISOString().slice(0, 10), tomorrow = new Date(NOW + DAY).toISOString().slice(0, 10);
  ins('amanat', { item_id: 'it00041', store_id: STORE, customer: 'أحمد', phone: '', reason: 'ضمان', due: today, signature: null, t: NOW - 30 * DAY, returned_at: null, returned_by: null, cust_id: 'c0' });
  ins('amanat', { item_id: 'it00042', store_id: STORE, customer: 'زينب', phone: '', reason: 'ضمان', due: tomorrow, signature: null, t: NOW - 10 * DAY, returned_at: null, returned_by: null, cust_id: 'c1' });
  ins('amanat', { item_id: 'it00043', store_id: STORE, customer: 'نور', phone: '', reason: 'ضمان', due: today, signature: null, t: NOW - 40 * DAY, returned_at: NOW - 2 * DAY, returned_by: 'علي', cust_id: 'c3' });
  // Customer feedback on recommendations and audit rows for fraud/anomaly rules.
  for (let i = 0; i < 20; i++) ins('rec_feedback', { store_id: STORE, cat: ORIGINS[i % 3] + '|21', accepted: i % 4 === 0 ? 0 : 1, t: NOW - i * DAY });
  let auditSeq = 0;
  const audit = (type, user, t) => { auditSeq++; ins('audit', { store_id: STORE, t, type, user, det: type + ' ' + auditSeq, prev: 'GENESIS', hash: crypto.createHash('sha256').update(type + user + t).digest('hex') }); };
  for (let i = 0; i < (spec.fraud ? 6 : 2); i++) audit('محاولة منع', 'سارة', NOW - (i + 1) * DAY);
  for (let i = 0; i < (spec.fraud ? 12 : 3); i++) audit('تغيير حالة', 'علي', NOW - (i % 6) * DAY);
  for (let i = 0; i < 3; i++) audit('تعديل مصنعية', 'محمد', NOW - i * DAY);
}

// ---- Store builder, memoized per process (read-only usage afterwards).
const memo = new Map();
const store = (name) => { if (!memo.has(name)) memo.set(name, build(name)); return memo.get(name); };

const cases = [];
const add = (id, input, exec) => cases.push({ id, input, exec });
const ds = (name) => store(name);

// ---- forecastSeries: pure (boundaries n<3, n=24 seasonal switch, zeros, negatives, large values)
const SERIES = {
  'empty': [], 'one': [5], 'two': [5, 6], 'three-linear': [10, 12, 14], 'linear-7': [10, 12, 14, 16, 18, 20, 22],
  'constant': [7, 7, 7, 7, 7], 'zeros': [0, 0, 0, 0], 'zeros-with-spike': [0, 0, 9, 0, 0, 12, 0],
  'decline': [40, 36, 30, 25, 21, 15], 'negative-values': [-5, -3, -4, -1, -6], 'mixed-sign': [5, -5, 5, -5, 5],
  'large': [1e9, 1.1e9, 1.2e9, 1.3e9], 'fractional': [0.25, 0.75, 1.125, 2.5, 3.0625],
  'spiky': [10, 10, 100, 10, 10, 10, 10, 10, 10, 10],
  'fraction-half-1.25': [1.25], 'fraction-half-1.05': [1.05], 'fraction-1.005-pair': [1.005, 1.005], 'fraction-0.15-pair': [0.15, 0.15],
  'len-23-seasonal': Array.from({ length: 23 }, (_, i) => 20 + (i % 12 === 6 ? 30 : 0)),
  'len-24-seasonal': Array.from({ length: 24 }, (_, i) => 20 + (i % 12 === 6 ? 30 : 0)),
  'len-26-pattern': [10, 12, 30, 12, 10, 8, 20, 25, 12, 10, 9, 11, 10, 12, 30, 12, 10, 8, 20, 25, 12, 10, 9, 11, 10, 12],
  'len-36-wedding': Array.from({ length: 36 }, (_, i) => 100 + 60 * (i % 12 === 6 || i % 12 === 7 ? 1 : 0) + i),
};
for (const [name, y] of Object.entries(SERIES)) add(`forecastSeries/${name}`, y, () => A.forecastSeries(y));

// ---- occasions: every Gregorian month of 2025 and 2026 (Hijri Ramadan/Eid/Muharram + fixed Iraqi seasons)
for (const yr of [2025, 2026]) for (let m = 1; m <= 12; m++) {
  const key = `${yr}-${String(m).padStart(2, '0')}`;
  add(`occasions/${key}`, key, () => A.occasions(key));
}
add('MONTHS/constant', null, () => A.MONTHS);

// ---- evaluations / customerStats / compute on each dataset
for (const name of ['empty', 'single', 'single_supplier', 'half', 'full']) {
  add(`evaluations/${name}`, { dataset: name, digest: ds(name).digest }, () => A.evaluations(ds(name).db, STORE));
  add(`customerStats/${name}`, { dataset: name, digest: ds(name).digest }, () => A.customerStats(ds(name).db, STORE));
  add(`compute/${name}`, { dataset: name, digest: ds(name).digest, now: NOW }, () => A.compute(ds(name).db, STORE, { now: NOW }));
}
add('compute/full/branch=main', { dataset: 'full', digest: ds('full').digest, now: NOW, branch: 'main' }, () => A.compute(ds('full').db, STORE, { now: NOW, branch: 'main' }));
add('compute/full/branch=unknown-empties-invoices', { dataset: 'full', digest: ds('full').digest, now: NOW, branch: 'nope' }, () => A.compute(ds('full').db, STORE, { now: NOW, branch: 'nope' }));
add('compute/unknown-store', { dataset: 'full', digest: ds('full').digest, store: 'NOPE' }, () => A.compute(ds('full').db, 'NOPE', { now: NOW }));
add('evaluations/unknown-store', { dataset: 'full', digest: ds('full').digest, store: 'NOPE' }, () => A.evaluations(ds('full').db, 'NOPE'));

// ---- answer(): Arabic question rules, on the rich dataset unless stated
const QUESTIONS = [
  'كم بعت من الإماراتي هذا الشهر؟', 'كم يكفي مخزون عيار 21؟', 'كم أمانة مفتوحة؟', 'ما هامش الربح؟', 'كم بعت اليوم',
  'كم بعت امس', 'فواتير الأسبوع الماضي', 'فواتير الشهر الماضي', 'فواتير هذه السنة', 'كم زبون عندي؟', 'ما سعر الذهب؟',
  'سعر عيار 18', 'كم اشتريت كسر الشهر', 'مخزوني من التركي عيار 22', 'كم يكفي 14 يوماً من الإماراتي', 'بعت السعودي',
  'مبيعات عيار 24 السنة', 'كم تغطية المخزون؟', 'كم امانات مستحقة', 'سعر عيار 9', 'هامش الربح للسعودي',
  'كم بعت الاسبوع', 'مرحبا', '', 'فواتير هذا الشهر', 'كم عندي من عيار 14؟',
];
for (const q of QUESTIONS) add(`answer/full/${JSON.stringify(q)}`, { dataset: 'full', digest: ds('full').digest, now: NOW, question: q }, () => A.answer(ds('full').db, STORE, q, NOW));
for (const q of ['كم بعت اليوم', 'كم يكفي مخزون عيار 21؟', 'ما سعر الذهب؟', 'كم أمانة مفتوحة؟', 'ما هامش الربح؟', 'فواتير هذا الشهر'])
  add(`answer/empty/${JSON.stringify(q)}`, { dataset: 'empty', digest: ds('empty').digest, now: NOW, question: q }, () => A.answer(ds('empty').db, STORE, q, NOW));
for (const q of ['كم بعت اليوم', 'كم يكفي مخزون عيار 21؟', 'ما سعر الذهب؟', 'ما هامش الربح؟', 'كم عندي من عيار 21؟'])
  add(`answer/single/${JSON.stringify(q)}`, { dataset: 'single', digest: ds('single').digest, now: NOW, question: q }, () => A.answer(ds('single').db, STORE, q, NOW));
add('answer/unknown-store', { dataset: 'full', digest: ds('full').digest, store: 'NOPE', question: 'ما سعر الذهب؟' }, () => A.answer(ds('full').db, 'NOPE', 'ما سعر الذهب؟', NOW));

module.exports = {
  module: 'analytics',
  source: 'analytics.js',
  cases,
  // L.12.20: قاعدة مجموعة بيانات بعد prepare، لاختبار الأسئلة الكوردية على البيانات نفسها (test-pg/assistant-ckb.test.js)؛ لا تمسّ الحالات
  dataset: (name) => store(name).db,
  prepare: async () => { for (const name of Object.keys(SPECS)) { const e = store(name); e.db = await materialize(e); } },
};
