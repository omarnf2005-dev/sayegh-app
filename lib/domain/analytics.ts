// محرك التحليلات والتنبؤ — حسابات إحصائية صريحة على بيانات المتجر (بلا خدمات خارجية)
// M1.4.1 (docs/migration-plan.md, M1.4): نُقل من analytics.js بلا تغيير منطق. analytics.js غلاف من سطر للاختبارات، والإنتاج يستورد هذا
// الملف. الأنواع تصف ولا تغيّر: صفوف القاعدة وأسطر الفواتير (JSON) أشكال مفتوحة، فنوعها Rec (سجلّ بقيم any) لا واجهة مغلقة.
import { clientOf } from '../db/client-of.ts';
import { withStore } from '../db/store-context.ts';
import { latestPrices } from './latest-price.ts';
import { MONTHS_CKB, OCC_CKB, SUP_ALERT_CKB, CONC_CKB, ak } from '../i18n/analytics-ckb.ts';
import { SORANI_ONLY, AR_WORDS, foldCkb, CKB_RULES as KR, CKB_PERIOD, ck } from '../i18n/assistant-ckb.ts';
import type { SqliteHandle } from '../db/adapters/sqlite.ts';

type Rec = Record<string, any>;
type Db = SqliteHandle;
const DAY = 864e5;
const jp = (s: any, d: any): any => { try { return JSON.parse(s); } catch { return d; } };
const r1 = (x: number): number => Math.round(x * 10) / 10, r2 = (x: number): number => Math.round(x * 100) / 100;
const sum = (a: any[], f: (x: any) => any = (x) => x): any => a.reduce((s, x) => s + f(x), 0);
const mean = (a: any[]): number => (a.length ? sum(a) / a.length : 0);
const std = (a: any[]): number => { if (a.length < 2) return 0; const m = mean(a); return Math.sqrt(sum(a, (x) => (x - m) ** 2) / (a.length - 1)); };
const ym = (t: number): string => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
const MONTHS = ['كانون الثاني', 'شباط', 'آذار', 'نيسان', 'أيار', 'حزيران', 'تموز', 'آب', 'أيلول', 'تشرين الأول', 'تشرين الثاني', 'كانون الأول'];
const catKey = (o: unknown, k: unknown): string => `${o}|${k}`;

// ---- المناسبات العراقية لكل شهر ميلادي (الهجري عبر Intl)
function occasions(key: string): string[] {
  const [y, mo] = key.split('-').map(Number) as [number, number], set = new Set<string>();
  const f = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', { month: 'numeric', day: 'numeric' });
  const dim = new Date(y, mo, 0).getDate();
  for (let d = 1; d <= dim; d++) {
    const parts = f.formatToParts(new Date(y, mo - 1, d)), hm = +parts.find((p) => p.type === 'month')!.value, hd = +parts.find((p) => p.type === 'day')!.value;
    if (hm === 9) set.add('رمضان'); if (hm === 10 && hd <= 4) set.add('عيد الفطر'); if (hm === 12 && hd >= 8 && hd <= 13) set.add('عيد الأضحى'); if (hm === 1) set.add('محرّم');
  }
  if (mo === 7 || mo === 8) set.add('موسم الأعراس'); if (mo === 12 || mo === 1) set.add('رأس السنة'); if (mo === 3) set.add('عيد الأم');
  return [...set];
}

// ---- التنبؤ: هولت (مستوى + اتجاه) مع معاملات موسمية عند توفر 24 شهراً فأكثر
function forecastSeries(y: number[]): Rec {
  const n = y.length;
  if (n < 3) { const m = mean(y); return { f: r1(m), lo: 0, hi: r1(m * 1.5), method: 'mean', n, acc: null }; }
  let idx: number[] | null = null, z = y.slice();
  if (n >= 24) { // معاملات موسمية: متوسط كل موضع شهري ÷ المتوسط العام
    const tot = mean(y) || 1; idx = Array.from({ length: 12 }, (_, m) => { const v = y.filter((_, i) => i % 12 === m % 12); return v.length ? mean(v) / tot : 1; });
    z = y.map((v, i) => v / (idx![i % 12] || 1));
  }
  const a = 0.5, b = 0.3; let l = z[0]!, t = z[1]! - z[0]!; const err: number[] = [], rel: number[] = [];
  for (let i = 1; i < n; i++) {
    const pred = l + t, e = z[i]! - pred; err.push(e); if (z[i]! > 0) rel.push(Math.abs(e) / z[i]!);
    const nl = a * z[i]! + (1 - a) * (l + t); t = b * (nl - l) + (1 - b) * t; l = nl;
  }
  let f = Math.max(0, l + t); if (idx) f *= idx[n % 12]!;
  const sg = std(err) * (idx ? idx[n % 12]! : 1), last = rel.slice(-6);
  return { f: r1(f), lo: r1(Math.max(0, f - 1.28 * sg)), hi: r1(f + 1.28 * sg), method: idx ? 'holt-seasonal' : 'holt', n, acc: last.length >= 3 ? Math.max(0, Math.round((1 - mean(last)) * 100)) : null };
}

async function load(db: Db, store: string, now: number, branch?: string | null): Promise<Rec> {
  const st = await clientOf(db).one('SELECT * FROM stores WHERE id=?', [store]) as Rec;
  const q = async (sql: string, ...a: any[]): Promise<Rec[]> => clientOf(db).all(sql, a);
  const invoices = (await q(`SELECT no,type,t,by,lines,total,pay,cust_id,branch_id,ex_ref FROM invoices WHERE store_id=? AND t>=?${branch ? ' AND branch_id=?' : ''} ORDER BY t`, ...[store, now - 800 * DAY, ...(branch ? [branch] : [])])).map((r: any) => ({ ...r, lines: jp(r.lines, []).filter((l: any) => l && l.item) }));
  const items = await q(`SELECT * FROM items WHERE store_id=? AND status IN('جديد','كسر')${branch ? ' AND branch_id=?' : ''}`, ...[store, ...(branch ? [branch] : [])]);
  const prices: Rec = {}, latest = await latestPrices(clientOf(db), store); for (const k of [9, 14, 18, 21, 22, 24]) { const r = latest[k]; if (r) prices[k] = r.price; } // PERF-3 (M1.4.10)
  const pos = (await q('SELECT * FROM purchase_orders WHERE store_id=? ORDER BY created_t, id', store)).map((r: any) => ({ ...r, lines: jp(r.lines, []) }));
  const receipts = (await q('SELECT * FROM po_receipts WHERE store_id=? ORDER BY t, id', store)).map((r: any) => ({ ...r, detail: jp(r.detail, {}) }));
  const orders = await q('SELECT * FROM work_orders WHERE store_id=? ORDER BY t_sent, id', store);
  const suppliers = await q('SELECT * FROM suppliers WHERE store_id=? ORDER BY name, id', store), workshops = await q('SELECT * FROM workshops WHERE store_id=? ORDER BY name, id', store);
  const customers = await q('SELECT id,name FROM customers WHERE store_id=? AND active=1 ORDER BY name, id', store);
  const pays = await q('SELECT * FROM supplier_payments WHERE store_id=? ORDER BY t, id', store);
  return { st, invoices, items, prices, pos, receipts, orders, suppliers, workshops, customers, pays, now };
}

// تقييم الموردين والورش (مستقل عن التحليلات الكاملة حتى لا يتعطل عرض القوائم بسبب بيانات تاريخية)
async function evaluate(D: Rec, db: Db, store: string): Promise<Rec> {
  const { st } = D;
  const supEval: Rec[] = [];
  for (const s of D.suppliers) {
    const pos = D.pos.filter((p: any) => p.supplier_id === s.id), closed = pos.filter((p: any) => p.status === 'received'), rc = D.receipts.filter((r: any) => pos.some((p: any) => p.id === r.po_id));
    const ordered = sum(closed, (p: any) => sum(p.lines, (l: any) => l.w)), recv = sum(closed, (p: any) => sum(rc.filter((r: any) => r.po_id === p.id), (r: any) => r.w_total));
    const short = ordered ? Math.max(0, (ordered - recv) / ordered * 100) : 0, pieces = sum(rc, (r: any) => r.pieces), uns = pieces ? sum(rc, (r: any) => r.unstamped) / pieces * 100 : 0;
    const days = closed.map((p: any) => (p.received_t - p.created_t) / DAY), late = closed.length ? closed.filter((p: any) => p.received_t > Date.parse(p.due + 'T23:59:59')).length / closed.length * 100 : 0;
    const prem: any[] = []; for (const p of pos) for (const L of p.lines) { const g = await clientOf(db).one('SELECT price FROM price_history WHERE store_id=? AND k=? AND t<=? ORDER BY t DESC LIMIT 1', [store, L.k, p.created_t]) as Rec | undefined; if (g) prem.push((L.price * p.fx_rate - g.price) / g.price * 100); }
    const value = sum(rc, (r: any) => r.value_iqd), extra = sum(rc, (r: any) => r.extra_iqd), rg = sum(rc, (r: any) => r.w_total);
    const eff = rg ? Math.round((value + extra) / rg * (1 + short / 100)) : null, paid = sum(D.pays.filter((p: any) => p.supplier_id === s.id), (p: any) => p.amount);
    const alerts: string[] = []; if (short > st.po_tol_pct * 2) alerts.push('نقص في الوزن'); if (uns > 10) alerts.push('قطع بلا وسم'); if (late > 30) alerts.push('تأخر في التوريد');
    supEval.push({ id: s.id, name: s.name, orders: pos.length, ordered_g: r1(ordered), received_g: r1(recv), shortage_pct: r2(short), unstamped_pct: r1(uns), avg_days: days.length ? r1(mean(days)) : null, late_pct: r1(late), premium_pct: prem.length ? r1(mean(prem)) : null, eff_cost_g: eff, payable: value, paid, balance: value - paid, alerts  });
  }
  supEval.sort((a: any, b: any) => (a.eff_cost_g ?? Infinity) - (b.eff_cost_g ?? Infinity));
  const wsEval = D.workshops.map((w: any) => {
    const os = D.orders.filter((o: any) => o.workshop_id === w.id), done = os.filter((o: any) => o.status === 'received');
    const loss = done.length ? sum(done, (o: any) => o.loss_g) / sum(done, (o: any) => o.w_in) * 100 : null, late = done.length ? done.filter((o: any) => o.late_days > 0).length / done.length * 100 : null;
    return { id: w.id, name: w.name, orders: os.length, done: done.length, avg_loss_pct: loss === null ? null : r2(loss), loss_g: r1(sum(done, (o: any) => o.loss_g)), late_pct: late === null ? null : r1(late), alert: loss !== null && loss > st.waste_max_pct };
  }).sort((a: any, b: any) => (a.avg_loss_pct ?? 99) - (b.avg_loss_pct ?? 99));

  return { supEval, wsEval };
}
async function loadOps(db: Db, store: string): Promise<Rec> {
  const q = async (sql: string): Promise<Rec[]> => clientOf(db).all(sql, [store]);
  return { st: await clientOf(db).one('SELECT * FROM stores WHERE id=?', [store]), pos: (await q('SELECT * FROM purchase_orders WHERE store_id=? ORDER BY created_t, id')).map((r: any) => ({ ...r, lines: jp(r.lines, []) })),
    receipts: (await q('SELECT * FROM po_receipts WHERE store_id=? ORDER BY t, id')).map((r: any) => ({ ...r, detail: jp(r.detail, {}) })), orders: await q('SELECT * FROM work_orders WHERE store_id=? ORDER BY t_sent, id'),
    suppliers: await q('SELECT * FROM suppliers WHERE store_id=? ORDER BY name, id'), workshops: await q('SELECT * FROM workshops WHERE store_id=? ORDER BY name, id'), pays: await q('SELECT * FROM supplier_payments WHERE store_id=? ORDER BY t, id') };
}
async function evaluations(db: Db, store: string): Promise<Rec> { const { supEval, wsEval } = await evaluate(await loadOps(db, store), db, store); return { suppliers: supEval, workshops: wsEval }; }

async function compute(db: Db, store: string, opts: Rec = {}): Promise<Rec> {
  const now = opts.now || Date.now(), D = await load(db, store, now, opts.branch), { st, prices } = D;
  // L.12.21: lang 'ckb' من الشاشة الكوردية يبني الجمل بالكوردية (lib/i18n/analytics-ckb.ts)؛ وإلا فالعربية كما كانت حرفاً بحرف
  const K = opts.lang === 'ckb', X = (ar: string, key: string, vars: Rec = {}): string => (K ? ak(key, vars) : ar);
  const sales = D.invoices.filter((i: any) => i.type === 'sale'), scraps = D.invoices.filter((i: any) => i.type === 'scrap');
  const W = 30, cut = now - W * DAY, cut7 = now - 7 * DAY;
  const lines = (list: any[], from = 0): any[] => list.filter((i: any) => i.t >= from).flatMap((i: any) => i.lines.map((l: any) => ({ ...l, t: i.t, cust: i.cust_id, by: i.by, inv: i })));

  // ---- الدوران والتغطية
  const soldBy: Rec = {}, stockBy: Rec = {};
  for (const l of lines(sales, cut)) { const k = catKey(l.item.origin, l.item.k), a = (soldBy[k] ||= { g: 0, rev: 0 }); a.g += l.item.w; a.rev += l.total; }
  for (const it of D.items) if (it.status === 'جديد') { const k = catKey(it.origin, it.k), a = (stockBy[k] ||= { g: 0, value: 0, n: 0 }); a.g += it.w; a.value += it.w * (prices[it.k] || 0); a.n++; }
  const cats = [...new Set([...Object.keys(soldBy), ...Object.keys(stockBy)])];
  const turnover = cats.map((c: any) => {
    const [origin, k] = c.split('|') as [string, string], s = soldBy[c] || { g: 0, rev: 0 }, t = stockBy[c] || { g: 0, value: 0, n: 0 }, daily = s.g / W;
    const cover = daily > 0 ? t.g / daily : null, rate = t.g > 0 ? s.g / t.g : null;
    let level = 'ok'; if (daily > 0 && cover! < 7) level = 'red'; else if (cover !== null && cover > 90) level = 'yellow'; else if (t.g > 0 && s.g === 0) level = 'yellow';
    return { cat: c, origin, k: +k, sold_g: r1(s.g), stock_g: r1(t.g), stock_value: Math.round(t.value), pieces: t.n, daily_g: r2(daily), turnover: rate === null ? null : r2(rate), days_to_turn: cover === null ? null : Math.round(cover), cover_days: cover === null ? null : Math.round(cover), level };
  }).sort((a: any, b: any) => (a.turnover ?? -1) - (b.turnover ?? -1));

  // ---- الأعمار والمخزون الميت
  const B: [number, string][] = [[30, '0–30'], [60, '31–60'], [90, '61–90'], [180, '91–180'], [Infinity, '+180']], aging = B.map(([, l]: any) => ({ label: l, count: 0, grams: 0, value: 0 })), dead: any[] = [];
  for (const it of D.items) {
    const age = Math.floor((now - (it.added_at || it.updated_at)) / DAY), bi = B.findIndex(([m]) => age <= m), val = Math.round(it.w * (prices[it.k] || 0));
    aging[bi]!.count++; aging[bi]!.grams = r1(aging[bi]!.grams + it.w); aging[bi]!.value += val;
    if (age > 180) dead.push({ id: it.id, name: it.name, w: it.w, k: it.k, origin: it.origin, age, value: val });
  }
  dead.sort((a: any, b: any) => b.value - a.value);
  const deadValue = sum(dead, (d: any) => d.value);

  // ---- الهوامش الحقيقية لكل غرام حسب المنشأ
  const marg: Rec = Object.create(null), cutPrev = now - 2 * W * DAY;
  for (const l of lines(sales, cutPrev)) {
    const o = l.item.origin, m = (marg[o] ||= { w: 0, total: 0, cost: 0, est: false, cur: { w: 0, net: 0 }, prev: { w: 0, net: 0 } });
    const cost = l.cost != null ? l.cost : (l.est = true, l.metal), net = l.total - cost;
    if (l.cost == null) m.est = true;
    const part = l.t >= cut ? m.cur : m.prev; part.w += l.item.w; part.net += net;
    if (l.t >= cut) { m.w += l.item.w; m.total += l.total; m.cost += cost; }
  }
  const margins = Object.entries(marg).filter(([, m]: any) => m.w > 0).map(([o, m]: any) => ({ origin: o, grams: r1(m.w), avg_price_g: Math.round(m.total / m.w), avg_cost_g: Math.round(m.cost / m.w), net_g: Math.round((m.total - m.cost) / m.w), margin_pct: r1((m.total - m.cost) / m.total * 100), est: m.est, prev_net_g: m.prev.w ? Math.round(m.prev.net / m.prev.w) : null }));

  // ---- الموسمية والمقارنة السنوية
  const mon: Rec = {}; for (const l of lines(sales)) { const k = ym(l.t), m = (mon[k] ||= { m: k, grams: 0, total: 0, cats: {} }); m.grams += l.item.w; m.total += l.total; m.cats[catKey(l.item.origin, l.item.k)] = (m.cats[catKey(l.item.origin, l.item.k)] || 0) + l.item.w; }
  const monthly = Object.values(mon).sort((a: any, b: any) => (a.m < b.m ? -1 : 1)).map((m: any) => ({ ...m, grams: r1(m.grams), occ: K ? occasions(m.m).map((o) => OCC_CKB[o] || o) : occasions(m.m) }));
  const yoy = monthly.map((m: any) => { const [y, mo] = m.m.split('-'), p = mon[`${y - 1}-${mo}`]; return { m: m.m, total: m.total, prev_total: p ? p.total : null }; }).filter((x: any) => x.prev_total !== null);
  const byMo: any[][] = Array.from({ length: 12 }, () => []); monthly.forEach((m: any) => byMo[+m.m.slice(5) - 1]!.push(m.total));
  const avgMo = byMo.map((v: any) => (v.length ? mean(v) : 0)), peakIdx = avgMo.indexOf(Math.max(...avgMo));
  const seasonTip = monthly.length >= 3 && avgMo[peakIdx]! > 0 ? X(`مبيعاتك تبلغ ذروتها في ${MONTHS[peakIdx]}. اشترِ المخزون قبل الموسم بشهرين.`, 'season_peak', { month: MONTHS_CKB[peakIdx] }) : X('تحتاج 3 أشهر من المبيعات على الأقل لتحديد الموسم.', 'season_need');

  // ---- سلوك الاستبدال
  const scrapBy = Object.fromEntries(scraps.map((s: any) => [s.no, s])), exch: any[] = [];
  for (const s of sales.filter((x: any) => x.ex_ref && scrapBy[x.ex_ref])) exch.push({ scrap_no: s.ex_ref, t: s.t, brought: scrapBy[s.ex_ref].lines.map((l: any) => ({ k: l.item.k, w: l.item.w })), bought: s.lines.map((l: any) => ({ origin: l.item.origin, k: l.item.k, w: l.item.w })) });
  const scrapStock = sum(D.items.filter((i: any) => i.status === 'كسر'), (i: any) => i.w);
  const exchange = { rows: exch.slice(-30).reverse(), share_pct: sales.length ? r1(exch.length / sales.length * 100) : 0, scrap_stock_g: r1(scrapStock),
    tip: scrapStock >= 50 ? X(`تراكم لديك ${r1(scrapStock)} غرام كسر. فكّر بإرساله للورشة لإعادة تصنيعه بدل تركه خاماً.`, 'scrap_tip', { g: r1(scrapStock) }) : null };

  // ---- التنبؤ ونقطة إعادة الطلب
  const months12: any[] = []; { const d = new Date(now); d.setDate(1); for (let i = 24; i >= 1; i--) { const x = new Date(d.getFullYear(), d.getMonth() - i, 1); months12.push(ym(x.getTime())); } }
  const forecast: any[] = [], reorder: any[] = [], pendBy: Rec = {};
  for (const po of D.pos.filter((p: any) => p.status !== 'received')) { const got: Rec = {}; for (const r of D.receipts.filter((r: any) => r.po_id === po.id)) for (const [i, w] of Object.entries(r.detail.lines || {})) got[i] = (got[i] || 0) + w; po.lines.forEach((L: any, i: any) => { const k = catKey(L.origin, L.k); pendBy[k] = (pendBy[k] || 0) + Math.max(0, L.w - (got[i] || 0)); }); }
  const leadBy: Rec = {}; for (const po of D.pos.filter((p: any) => p.received_t)) for (const L of po.lines) { const k = catKey(L.origin, L.k); (leadBy[k] ||= []).push((po.received_t - po.created_t) / DAY); }
  for (const c of cats) {
    const [origin, k] = c.split('|') as [string, string], series = months12.map((m: any) => (mon[m] ? mon[m].cats[c] || 0 : 0)); const firstNz = series.findIndex((v: any) => v > 0);
    const ser = firstNz < 0 ? [] : series.slice(firstNz), fc = forecastSeries(ser);
    const row = turnover.find((t: any) => t.cat === c)!, daily = row.daily_g;
    const dseries = Array.from({ length: 30 }, (_: any, i: any) => { const a = cut + i * DAY; return sum(lines(sales, a).filter((l: any) => l.t < a + DAY && catKey(l.item.origin, l.item.k) === c), (l: any) => l.item.w); });
    const lead = leadBy[c] ? Math.max(1, Math.round(mean(leadBy[c]))) : st.lead_days, safety = r1(1.65 * std(dseries) * Math.sqrt(lead)), rop = r1(daily * lead + safety), pend = r1(pendBy[c] || 0);
    forecast.push({ cat: c, origin, k: +k, ...fc, history: ser.slice(-12) });
    if (daily > 0 || row.stock_g > 0) {
      const need = rop > 0 && row.stock_g + pend <= rop, qty = need ? Math.max(0, r1(fc.f + safety + daily * lead - row.stock_g - pend)) : 0;
      reorder.push({ cat: c, origin, k: +k, stock_g: row.stock_g, pending_g: pend, daily_g: daily, lead_days: lead, safety_g: safety, rop_g: rop, days_left: row.cover_days, trigger: need, suggest_qty_g: qty, critical: row.cover_days !== null && row.cover_days < 7 });
    }
  }

  const { supEval, wsEval } = await evaluate(D, db, store);

  // ---- التركّز
  const share = (m: any) => { const t = sum(Object.values(m)); return Object.entries(m).map(([k, v]: any) => ({ name: k, value: Math.round(v), pct: t ? r1(v / t * 100) : 0 })).sort((a: any, b: any) => b.pct - a.pct); };
  const stockO: Rec = {}; for (const it of D.items.filter((i: any) => i.status === 'جديد')) stockO[it.origin] = (stockO[it.origin] || 0) + it.w * (prices[it.k] || 0);
  const salesO: Rec = {}, salesC: Rec = {}, nameC = Object.fromEntries(D.customers.map((c: any) => [c.id, c.name])); const c90 = now - 90 * DAY, c180 = now - 180 * DAY;
  for (const l of lines(sales, c90)) salesO[l.item.origin] = (salesO[l.item.origin] || 0) + l.total;
  for (const i of sales.filter((x: any) => x.t >= c180 && x.cust_id)) salesC[nameC[i.cust_id] || i.cust_id] = (salesC[nameC[i.cust_id] || i.cust_id] || 0) + i.total;
  const supP: Rec = {}; for (const r of D.receipts.filter((r: any) => r.t >= c180)) { const po = D.pos.find((p: any) => p.id === r.po_id), sp = po && D.suppliers.find((s: any) => s.id === po.supplier_id); if (sp) supP[sp.name] = (supP[sp.name] || 0) + r.value_iqd; }
  const concentration = { stock: share(stockO), sales: share(salesO), suppliers: share(supP), customers: share(salesC).slice(0, 5), threshold: st.conc_pct, alerts: [] as string[] };
  for (const [lab, arr] of [['المخزون', concentration.stock], ['المبيعات', concentration.sales], ['الموردين', concentration.suppliers], ['الزبائن', concentration.customers]] as [string, Rec[]][]) if (arr[0] && arr[0].pct > st.conc_pct && (arr.length > 1 || lab === 'المخزون' || lab === 'المبيعات')) concentration.alerts.push(X(`تركّز ${lab}: ${arr[0].name} = ${arr[0].pct}% (الحد ${st.conc_pct}%) — نوّع نحو مصادر/أصناف أخرى.`, 'conc', { lab: CONC_CKB[lab], name: arr[0].name, pct: arr[0].pct, limit: st.conc_pct }));

  // ---- تفضيلات الزبائن والتوصيات
  const prefs: Rec = Object.create(null); for (const i of sales.filter((x: any) => x.cust_id)) { const p = (prefs[i.cust_id] ||= { n: 0, spent: 0, o: {}, k: {}, last: 0 }); p.n++; p.spent += i.total; p.last = Math.max(p.last, i.t); for (const l of i.lines) { p.o[l.item.origin] = (p.o[l.item.origin] || 0) + l.item.w; p.k[l.item.k] = (p.k[l.item.k] || 0) + l.item.w; } }
  const top = (m: any): any => Object.entries(m).sort((a: any, b: any) => b[1] - a[1])[0]?.[0] ?? null;
  const custStats: Rec = Object.create(null); for (const [id, p] of Object.entries(prefs)) custStats[id] = { n: p.n, spent: p.spent, last_t: p.last, pref_origin: top(p.o), pref_k: top(p.k) ? +top(p.k) : null };
  const interested: Rec = {}; for (const s of Object.values(custStats)) if (s.pref_origin && s.pref_k) { const c = catKey(s.pref_origin, s.pref_k); interested[c] = (interested[c] || 0) + 1; }
  const fb = await clientOf(db).all('SELECT cat,AVG(accepted) a,COUNT(*) n FROM rec_feedback WHERE store_id=? GROUP BY cat', [store]), fbm = Object.fromEntries(fb.map((f: any) => [f.cat, f.a]));
  const recs = cats.map((c: any) => { const t = turnover.find((x: any) => x.cat === c)!, f = forecast.find((x: any) => x.cat === c), n = interested[c] || 0; let sc = n * 2 + (t.cover_days !== null && t.cover_days < 14 ? 3 : 0) + (f ? f.f / 10 : 0); sc *= 0.5 + (fbm[c] ?? 0.5); return { cat: c, origin: t.origin, k: t.k, interested: n, cover_days: t.cover_days, forecast_g: f ? f.f : 0, score: r1(sc), reason: X(`${n} زبوناً يفضّلون هذا الصنف${t.cover_days !== null ? ` · يكفي المخزون ${t.cover_days} يوماً` : ''}`, 'rec', { n, cover: t.cover_days !== null ? ak('rec_cover', { d: t.cover_days }) : '' }) }; }).filter((r: any) => r.score > 0).sort((a: any, b: any) => b.score - a.score).slice(0, 8);

  // ---- الشذوذ (خطأ / احتيال محتمل / فرصة)
  const anomalies: any[] = [], daily: Rec = {};
  for (const i of sales.filter((x: any) => x.t >= now - 60 * DAY)) { const d = new Date(i.t).toISOString().slice(0, 10); daily[d] = (daily[d] || 0) + i.total; }
  const dv = Object.values(daily); if (dv.length >= 14) { const m = mean(dv), s = std(dv); for (const [d, v] of Object.entries(daily)) { const z = s ? (v - m) / s : 0; if (z > 2.5) anomalies.push({ type: 'opportunity', title: X('يوم مبيعات مرتفع جداً', 'high_day'), detail: X(`${d}: ${Math.round(v).toLocaleString('en-US')} (المتوسط ${Math.round(m).toLocaleString('en-US')})`, 'high_day_d', { d, v: Math.round(v).toLocaleString('en-US'), m: Math.round(m).toLocaleString('en-US') }), t: Date.parse(d) }); else if (z < -2.5) anomalies.push({ type: 'error', title: X('يوم مبيعات منخفض بشكل غير معتاد', 'low_day'), detail: X(`${d}: ${Math.round(v).toLocaleString('en-US')} — تحقق من تعطل النظام أو غياب الفواتير`, 'low_day_d', { d, v: Math.round(v).toLocaleString('en-US') }), t: Date.parse(d) }); } }
  const bySeller: Rec = Object.create(null); for (const i of sales.filter((x: any) => x.t >= now - 30 * DAY)) { const s = (bySeller[i.by] ||= { n: 0, ov: 0, odd: 0 }); s.n++; if (i.lines.some((l: any) => l.wage_override)) s.ov++; const h = new Date(i.t).getHours(); if (h < 6 || h >= 23) s.odd++; for (const l of i.lines) if (l.wage_override && l.fee < 0.5 * ((await clientOf(db).one('SELECT fee FROM wages WHERE store_id=? AND origin=? AND k=?', [store, l.item.origin, l.item.k]) as Rec | undefined)?.fee || 0)) anomalies.push({ type: 'fraud', title: X('أجرة مصنعية معدّلة بشكل كبير', 'wage_cut'), detail: X(`${i.no} · ${i.by} · ${l.item.name}: الأجرة ${l.fee} (أقل من نصف الجدول)`, 'wage_cut_d', { no: i.no, by: i.by, name: l.item.name, fee: l.fee }), t: i.t }); }
  for (const [u, s] of Object.entries(bySeller)) { if (s.n >= 5 && s.ov / s.n > 0.3) anomalies.push({ type: 'fraud', title: X('كثرة تعديل الأجرة عند بائع', 'wage_often'), detail: X(`${u}: ${s.ov} من ${s.n} فاتورة معدّلة الأجرة`, 'wage_often_d', { u, ov: s.ov, n: s.n }), t: now }); if (s.odd >= 3) anomalies.push({ type: 'fraud', title: X('بيع في ساعات غير معتادة', 'odd_hours'), detail: X(`${u}: ${s.odd} فواتير بين 11م و6ص`, 'odd_hours_d', { u, n: s.odd }), t: now }); }
  const att: Rec[] = await clientOf(db).all("SELECT user,COUNT(*) n FROM audit WHERE store_id=? AND type='محاولة منع' AND t>=? GROUP BY user ORDER BY user", [store, now - 30 * DAY]); for (const a of att) if (a.n >= 5) anomalies.push({ type: 'fraud', title: X('محاولات منع متكررة', 'blocked'), detail: X(`${a.user}: ${a.n} محاولة ممنوعة آخر 30 يوماً`, 'blocked_d', { u: a.user, n: a.n }), t: now });
  const mv: Rec[] = await clientOf(db).all("SELECT user,COUNT(*) n FROM audit WHERE store_id=? AND type IN('تغيير حالة','نقل مخزون') AND t>=? GROUP BY user ORDER BY user", [store, now - 7 * DAY]); for (const a of mv) if (a.n >= 10) anomalies.push({ type: 'error', title: X('حركات مخزون كثيرة', 'moves'), detail: X(`${a.user}: ${a.n} تغيير حالة/نقل خلال 7 أيام`, 'moves_d', { u: a.user, n: a.n }), t: now });
  anomalies.sort((a: any, b: any) => b.t - a.t);

  // ---- خط الأساس لسيناريوهات «ماذا لو»
  const baseline = turnover.map((t: any) => { const ls = lines(sales, cut).filter((l: any) => catKey(l.item.origin, l.item.k) === t.cat), g = sum(ls, (l: any) => l.item.w) || 0; return { cat: t.cat, origin: t.origin, k: t.k, daily_g: t.daily_g, avg_price_g: g ? Math.round(sum(ls, (l: any) => l.total) / g) : prices[t.k] || 0, avg_cost_g: g ? Math.round(sum(ls, (l: any) => (l.cost != null ? l.cost : l.metal)) / g) : prices[t.k] || 0, avg_wage_g: g ? Math.round(sum(ls, (l: any) => l.wage) / g) : 0, stock_g: t.stock_g, cover_days: t.cover_days }; });
  const scrapBought = lines(scraps, cut), scrapG = sum(scrapBought, (l: any) => l.item.w), scrapBase = { grams_30: r1(scrapG), avg_price_g: scrapG ? Math.round(sum(scrapBought, (l: any) => l.total) / scrapG) : 0 };

  // ---- التقرير الأسبوعي
  const buy = reorder.filter((r: any) => r.trigger).map((r: any) => X(`${r.origin} عيار ${r.k}: اطلب ${r.suggest_qty_g} غ (يكفي ${r.days_left ?? '—'} يوم)`, 'buy', { origin: r.origin, k: r.k, q: r.suggest_qty_g, d: r.days_left ?? '—' }));
  const dont = [...turnover.filter((t: any) => t.cover_days !== null && t.cover_days > 90).map((t: any) => X(`${t.origin} عيار ${t.k}: مخزون زائد (${t.cover_days} يوم)`, 'dont', { origin: t.origin, k: t.k, d: t.cover_days })), ...(dead.length ? [X(`مخزون ميت: ${dead.length} قطعة بقيمة ${deadValue.toLocaleString('en-US')}`, 'dead', { n: dead.length, v: deadValue.toLocaleString('en-US') })] : [])];
  const wageTips = margins.map((m: any) => { const t = turnover.filter((x: any) => x.origin === m.origin); const fast = t.some((x: any) => x.cover_days !== null && x.cover_days < 10), slow = t.length && t.every((x: any) => x.cover_days === null || x.cover_days > 60); return fast ? X(`${m.origin}: طلب مرتفع — جرّب رفع المصنعية 5%`, 'wage_up', { origin: m.origin }) : slow ? X(`${m.origin}: دوران بطيء — فكّر بخفض المصنعية أو عرض خاص`, 'wage_down', { origin: m.origin }) : null; }).filter(Boolean);
  const supWarn = [...supEval.filter((s: any) => s.alerts.length).map((s: any) => X(`${s.name}: ${s.alerts.join('، ')}`, 'sup', { name: s.name, alerts: s.alerts.map((a: string) => SUP_ALERT_CKB[a] || a).join('\u060c ') })), ...wsEval.filter((w: any) => w.alert).map((w: any) => X(`ورشة ${w.name}: هدر ${w.avg_loss_pct}%`, 'ws', { name: w.name, pct: w.avg_loss_pct }))];
  const w7 = sales.filter((s: any) => s.t >= cut7), cashIn = sum(w7, (s: any) => s.total), cashOut = sum(scraps.filter((s: any) => s.t >= cut7), (s: any) => s.total) + sum(D.pays.filter((p: any) => p.t >= cut7), (p: any) => p.amount);
  const sections = { buy, dont, wage: wageTips, supplier: supWarn, diversify: concentration.alerts, liquidity: X(`صافي حركة النقد آخر 7 أيام: ${(cashIn - cashOut).toLocaleString('en-US')} ${st.currency} (مقبوضات ${cashIn.toLocaleString('en-US')} − مدفوعات ${cashOut.toLocaleString('en-US')})`, 'liquidity', { net: (cashIn - cashOut).toLocaleString('en-US'), cur: st.currency, in: cashIn.toLocaleString('en-US'), out: cashOut.toLocaleString('en-US') }) };
  const L = (t: any, a: any) => (a.length ? `\n*${t}*\n` + a.map((x: any) => '• ' + x).join('\n') : `\n*${t}*\n• ${X('لا شيء', 'wk_none')}`);
  const text = X(`📊 تقرير الشراء الأسبوعي — ${st.name}\n${new Date(now).toLocaleDateString('en-GB')}`, 'wk_title', { name: st.name, date: new Date(now).toLocaleDateString('en-GB') }) + L(X('اشترِ الآن', 'wk_buy'), buy) + L(X('لا تشترِ', 'wk_dont'), dont) + L(X('عدّل المصنعية', 'wk_wage'), wageTips) + L(X('راجع المورد/الورشة', 'wk_sup'), supWarn) + L(X('نوّع', 'wk_div'), concentration.alerts) + `\n*${X('السيولة', 'wk_liq')}*\n• ${sections.liquidity}`;

  return { generated: now, currency: st.currency, turnover, aging, dead: dead.slice(0, 30), dead_value: deadValue, margins, monthly, yoy, season_tip: seasonTip, exchange, forecast, reorder, suppliers: K ? supEval.map((s: any) => ({ ...s, alerts: s.alerts.map((a: string) => SUP_ALERT_CKB[a] || a) })) : supEval, workshops: wsEval, concentration, cust_stats: custStats, recs, anomalies, baseline, scrap_base: scrapBase, weekly: { sections, text } };
}

// ---- المساعد الذكي: فهم أسئلة عربية بسيطة (قواعد لغوية صريحة، بلا نموذج لغوي خارجي)
const norm = (s: unknown): string => String(s || '').replace(/[\u064B-\u0652\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').toLowerCase();
function period(q: string, now: number): Rec {
  const d0 = new Date(now); d0.setHours(0, 0, 0, 0); const day = d0.getTime();
  if (/امس/.test(q)) return { from: day - DAY, to: day, label: 'أمس' };
  if (/اليوم/.test(q)) return { from: day, to: day + DAY, label: 'اليوم' };
  if (/الاسبوع الماضي|الاسبوع السابق/.test(q)) return { from: day - 14 * DAY, to: day - 7 * DAY, label: 'الأسبوع الماضي' };
  if (/هذا الاسبوع|الاسبوع/.test(q)) return { from: day - 6 * DAY, to: day + DAY, label: 'آخر 7 أيام' };
  if (/الشهر الماضي|الشهر السابق/.test(q)) return { from: new Date(d0.getFullYear(), d0.getMonth() - 1, 1).getTime(), to: new Date(d0.getFullYear(), d0.getMonth(), 1).getTime(), label: 'الشهر الماضي' };
  if (/السنه|العام/.test(q)) return { from: new Date(d0.getFullYear(), 0, 1).getTime(), to: day + DAY, label: 'هذه السنة' };
  return { from: new Date(d0.getFullYear(), d0.getMonth(), 1).getTime(), to: day + DAY, label: 'هذا الشهر' };
}
// L.12.20: ما يقرؤه المساعد بلغتيه: أسماء المنشأ بترتيبها، والقطع التي في المخزون (للمحاسب في فرعه). الحالات المخزّنة (IN_STOCK) مكتوبة
// بالرموز لعدّاد النص العربي وتُمرَّر وسائط: 'جديد' و'كسر' و'محجوزة' و'عند الورشة' كما تُخزَّن (engine.ts وext.ts)؛ وكانت
// 'عند الورشه' فلا تُعَدّ القطع عند الورشة في جواب المخزون (إصلاح بعد L.12.20، قرار المراجعة 2026-12-31).
const originNames = async (db: Db, store: string): Promise<string[]> => (await clientOf(db).all('SELECT name FROM origins WHERE store_id=? ORDER BY rowid', [store])).map((o: any) => o.name);
const IN_STOCK = ['\u062C\u062F\u064A\u062F', '\u0643\u0633\u0631', '\u0645\u062D\u062C\u0648\u0632\u0629', '\u0639\u0646\u062F \u0627\u0644\u0648\u0631\u0634\u0629'];
// L.12.20: المدة من سؤال كوردي (بعد foldCkb)، بحدود period() العربية نفسها وأسمائها الكوردية
function periodCkb(q: string, now: number): Rec {
  const d0 = new Date(now); d0.setHours(0, 0, 0, 0); const day = d0.getTime(), P = (from: number, to: number, key: string) => ({ from, to, label: CKB_PERIOD[key] });
  if (KR.yesterday.test(q)) return P(day - DAY, day, 'yesterday');
  if (KR.today.test(q)) return P(day, day + DAY, 'today');
  if (KR.last_week.test(q)) return P(day - 14 * DAY, day - 7 * DAY, 'last_week');
  if (KR.week.test(q)) return P(day - 6 * DAY, day + DAY, 'week');
  if (KR.last_month.test(q)) return P(new Date(d0.getFullYear(), d0.getMonth() - 1, 1).getTime(), new Date(d0.getFullYear(), d0.getMonth(), 1).getTime(), 'last_month');
  if (KR.year.test(q)) return P(new Date(d0.getFullYear(), 0, 1).getTime(), day + DAY, 'year');
  return P(new Date(d0.getFullYear(), d0.getMonth(), 1).getTime(), day + DAY, 'month');
}
/** L.12.20: لغة الجواب: كوردي إن كان في السؤال حرف سوراني خاص، أو جاءت الشاشة بـ 'ckb' ولا كلمة عربية فيه؛ وإلا فالعربية. */
const askLang = (question: unknown, lang: unknown): 'ar' | 'ckb' => (SORANI_ONLY.test(String(question || '')) || (lang === 'ckb' && !AR_WORDS.test(norm(question))) ? 'ckb' : 'ar');
// BM.4: branch (للمحاسب في فرعه، جواب المالك ب1) يقصر الفواتير والقطع والأمانات على الفرع، وبلا فرع كما كان
async function answer(db: Db, store: string, question: unknown, now = Date.now(), branch: string | null = null, lang: unknown = null): Promise<Rec> {
  if (askLang(question, lang) === 'ckb') return answerCkb(db, store, question, now, branch);
  const bp = branch ? [branch] : [], ap = branch ? [store, branch] : [];
  const q = norm(question), P = period(q, now), f = (n: any) => Math.round(n).toLocaleString('en-US');
  const origins = await originNames(db, store), org = origins.find((o: any) => q.includes(norm(o).split(' ')[0]!) && norm(o).split(' ')[0]!.length > 2);
  const km = q.match(/عيار\s*(\d+)/) || q.match(/\b(9|14|18|21|22|24)\b/), k = km ? +km[1]! : null;
  const filt = (item: any) => (!org || item.origin === org) && (!k || item.k === k), tag = `${org ? ' ' + org : ''}${k ? ' عيار ' + k : ''}`;
  const st = (await clientOf(db).one('SELECT currency FROM stores WHERE id=?', [store]) as Rec).currency;
  const inv = async (type: any) => (await clientOf(db).all(`SELECT * FROM invoices WHERE store_id=? AND type=? AND t>=? AND t<?${branch ? ' AND branch_id=?' : ''} ORDER BY t, no`, [store, type, P.from, P.to, ...bp])).map((r: any) => ({ ...r, lines: jp(r.lines, []) }));
  {
    if (/تغطيه|يكفي|ينفد|نفاد/.test(q)) { const a = (await compute(db, store, { now, branch })).turnover.filter((t: any) => (!org || t.origin === org) && (!k || t.k === k)); return { text: a.length ? a.slice(0, 6).map((t: any) => `${t.origin} عيار ${t.k}: ${t.cover_days === null ? 'بلا مبيعات حديثة' : 'يكفي ' + t.cover_days + ' يوماً'} (${t.stock_g} غ)`).join('\n') : 'لا توجد أصناف مطابقة.' }; }
    if (/ربح|هامش/.test(q)) { const a = (await compute(db, store, { now, branch })).margins.filter((m: any) => !org || m.origin === org); return { text: a.length ? a.map((m: any) => `${m.origin}: صافي ${f(m.net_g)} ${st}/غرام (هامش ${m.margin_pct}%)${m.est ? ' — تقديري' : ''}`).join('\n') : 'لا مبيعات كافية لحساب الهامش.' }; }
    if (/امانات|امانه/.test(q)) { const n = (await clientOf(db).one(`SELECT COUNT(*) c FROM amanat WHERE store_id=? AND returned_at IS NULL${branch ? ' AND item_id IN (SELECT id FROM items WHERE store_id=? AND branch_id=?)' : ''}`, [store, ...ap]) as Rec).c, due = (await clientOf(db).one(`SELECT COUNT(*) c FROM amanat WHERE store_id=? AND returned_at IS NULL AND due<=?${branch ? ' AND item_id IN (SELECT id FROM items WHERE store_id=? AND branch_id=?)' : ''}`, [store, new Date(now).toISOString().slice(0, 10), ...ap]) as Rec).c; return { text: `لديك ${n} أمانة مفتوحة، منها ${due} مستحقة أو متأخرة.` }; }
    if (/سعر/.test(q)) { const kk: any[] = [], latest = await latestPrices(clientOf(db), store); for (const c of [24, 21, 18, 22, 14, 9]) { if (k && c !== k) continue; const r = latest[c]; if (r) kk.push([c, { price: r.price }]); } return { text: kk.length ? kk.map(([c, r]: any) => `عيار ${c}: ${f(r.price)} ${st}`).join('\n') : 'لم تُدخَل أسعار.' }; }
    if (/زبائن|عملاء|زبون/.test(q)) { const n = (await clientOf(db).one('SELECT COUNT(*) c FROM customers WHERE store_id=? AND active=1', [store]) as Rec).c; return { text: `لديك ${n} زبوناً مسجَّلاً.` }; }
    if (/فواتير|فاتوره/.test(q)) { const s = await inv('sale'); return { text: `${P.label}: ${s.length} فاتورة بيع بإجمالي ${f(sum(s, (x: any) => x.total))} ${st}.` }; }
    if (/اشتريت|شراء|كسر/.test(q) && !/مخزون/.test(q)) { const s = await inv('scrap'); const g = sum(s, (x: any) => sum(x.lines.filter((l: any) => filt(l.item) || true), (l: any) => l.item.w)); return { text: `${P.label}: اشتريت كسراً ${r1(g)} غرام في ${s.length} عملية بمبلغ ${f(sum(s, (x: any) => x.total))} ${st}.` }; }
    if (/مخزون|عندي|لدي|متوفر|متبقي/.test(q)) { const items = (await clientOf(db).all(`SELECT * FROM items WHERE store_id=? AND status IN(?,?,?,?)${branch ? ' AND branch_id=?' : ''} ORDER BY added_at NULLS FIRST, id`, [store, ...IN_STOCK, ...bp])).filter(filt); return { text: `المخزون${tag}: ${items.length} قطعة بوزن ${r1(sum(items, (i: any) => i.w))} غرام.` }; }
    if (/بعت|مبيعات|بيع|بعنا|مبيع/.test(q) || org || k) { const ls = (await inv('sale')).flatMap((i: any) => i.lines).filter((l: any) => filt(l.item)); return { text: `${P.label}${tag ? ' —' + tag : ''}: بعت ${r1(sum(ls, (l: any) => l.item.w))} غرام (${ls.length} قطعة) بقيمة ${f(sum(ls, (l: any) => l.total))} ${st}.` }; }
  }
  return { text: 'لم أفهم السؤال. جرّب مثلاً: «كم بعت من الإماراتي هذا الشهر؟» أو «كم يكفي مخزون عيار 21؟» أو «كم أمانة مفتوحة؟» أو «ما هامش الربح؟».' };
}

// L.12.20: السؤال الكوردي: القواعد نفسها بترتيبها والأرقام نفسها، والكلمات والأجوبة من lib/i18n/assistant-ckb.ts. واسم المنشأ يُطابَق
// بهيكله بعد foldCkb: بلا «ال» في أوله وبلا حروف العلة (ا و ي ه)، وكلمة من السؤال تبدأ به، فيُكتب كما يُلفظ («ئیماراتی» و«تورکی»
// لـ «الإماراتي» و«التركي»، و«ئیماراتییەکە» أيضاً)، ويُكتب في الجواب كما سجّله المتجر.
async function answerCkb(db: Db, store: string, question: unknown, now: number, branch: string | null): Promise<Rec> {
  const bp = branch ? [branch] : [], ap = branch ? [store, branch] : [];
  const q = foldCkb(question), P = periodCkb(q, now), f = (n: any) => Math.round(n).toLocaleString('en-US');
  const skel = (w: string) => (w.startsWith('\u0627\u0644') && w.length > 4 ? w.slice(2) : w).replace(/[\u0627\u0648\u064A\u0647]/g, ''), qs = q.split(/[\s\u061F?\u060C,.!\u00AB\u00BB]+/).map(skel);
  const origins = await originNames(db, store), org = origins.find((o: any) => { const w = skel(foldCkb(o).split(' ')[0]!); return w.length > 2 && qs.some((x) => x.startsWith(w)); });
  const km = q.match(KR.karat) || q.match(/\b(9|14|18|21|22|24)\b/), k = km ? +(km[1] || km[2])! : null;
  const filt = (item: any) => (!org || item.origin === org) && (!k || item.k === k), tag = `${org ? ' ' + org : ''}${k ? ' ' + ck('karat', { k }) : ''}`;
  const st = (await clientOf(db).one('SELECT currency FROM stores WHERE id=?', [store]) as Rec | undefined)?.currency;
  const inv = async (type: any) => (await clientOf(db).all(`SELECT * FROM invoices WHERE store_id=? AND type=? AND t>=? AND t<?${branch ? ' AND branch_id=?' : ''} ORDER BY t, no`, [store, type, P.from, P.to, ...bp])).map((r: any) => ({ ...r, lines: jp(r.lines, []) }));
  if (KR.cover.test(q)) { const a = (await compute(db, store, { now, branch })).turnover.filter((t: any) => (!org || t.origin === org) && (!k || t.k === k)); return { text: a.length ? a.slice(0, 6).map((t: any) => ck('cover_line', { origin: t.origin, k: t.k, cover: t.cover_days === null ? ck('cover_none_sold') : ck('cover_days', { n: t.cover_days }), g: t.stock_g })).join('\n') : ck('cover_none') }; }
  if (KR.margin.test(q)) { const a = (await compute(db, store, { now, branch })).margins.filter((m: any) => !org || m.origin === org); return { text: a.length ? a.map((m: any) => ck('margin_line', { origin: m.origin, net: f(m.net_g), cur: st, pct: m.margin_pct, est: m.est ? ck('margin_est') : '' })).join('\n') : ck('margin_none') }; }
  if (KR.amanat.test(q)) { const n = (await clientOf(db).one(`SELECT COUNT(*) c FROM amanat WHERE store_id=? AND returned_at IS NULL${branch ? ' AND item_id IN (SELECT id FROM items WHERE store_id=? AND branch_id=?)' : ''}`, [store, ...ap]) as Rec).c, due = (await clientOf(db).one(`SELECT COUNT(*) c FROM amanat WHERE store_id=? AND returned_at IS NULL AND due<=?${branch ? ' AND item_id IN (SELECT id FROM items WHERE store_id=? AND branch_id=?)' : ''}`, [store, new Date(now).toISOString().slice(0, 10), ...ap]) as Rec).c; return { text: ck('amanat', { n, due }) }; }
  if (KR.price.test(q)) { const kk: any[] = [], latest = await latestPrices(clientOf(db), store); for (const c of [24, 21, 18, 22, 14, 9]) { if (k && c !== k) continue; const r = latest[c]; if (r) kk.push([c, r.price]); } return { text: kk.length ? kk.map(([c, p]: any) => ck('price_line', { k: c, p: f(p), cur: st })).join('\n') : ck('price_none') }; }
  if (KR.customers.test(q)) { const n = (await clientOf(db).one('SELECT COUNT(*) c FROM customers WHERE store_id=? AND active=1', [store]) as Rec).c; return { text: ck('customers', { n }) }; }
  if (KR.invoices.test(q)) { const s = await inv('sale'); return { text: ck('invoices', { label: P.label, n: s.length, total: f(sum(s, (x: any) => x.total)), cur: st }) }; }
  if (KR.scrap.test(q) && !KR.stock.test(q)) { const s = await inv('scrap'); const g = sum(s, (x: any) => sum(x.lines, (l: any) => l.item.w)); return { text: ck('scrap', { label: P.label, g: r1(g), n: s.length, total: f(sum(s, (x: any) => x.total)), cur: st }) }; }
  if (KR.stock.test(q)) { const items = (await clientOf(db).all(`SELECT * FROM items WHERE store_id=? AND status IN(?,?,?,?)${branch ? ' AND branch_id=?' : ''} ORDER BY added_at NULLS FIRST, id`, [store, ...IN_STOCK, ...bp])).filter(filt); return { text: ck('stock', { tag, n: items.length, g: r1(sum(items, (i: any) => i.w)) }) }; }
  if (KR.sales.test(q) || org || k) { const ls = (await inv('sale')).flatMap((i: any) => i.lines).filter((l: any) => filt(l.item)); return { text: ck('sales', { label: P.label, tag: tag ? ' —' + tag : '', g: r1(sum(ls, (l: any) => l.item.w)), n: ls.length, total: f(sum(ls, (l: any) => l.total)), cur: st }) }; }
  return { text: ck('unknown') };
}

// إحصاءات الزبائن (تفضيل المنشأ والعيار وإجمالي الإنفاق) من كل الفواتير
async function customerStats(db: Db, store: string): Promise<Rec> {
  const prefs: Rec = Object.create(null);
  for (const r of await clientOf(db).all("SELECT t,total,lines,cust_id FROM invoices WHERE store_id=? AND type='sale' AND cust_id IS NOT NULL ORDER BY t, no", [store]) as Rec[]) {
    const p = (prefs[r.cust_id] ||= { n: 0, spent: 0, o: {}, k: {}, w: 0, last: 0 }); p.n++; p.spent += r.total; p.last = Math.max(p.last, r.t);
    for (const l of jp(r.lines, [])) { p.o[l.item.origin] = (p.o[l.item.origin] || 0) + l.item.w; p.k[l.item.k] = (p.k[l.item.k] || 0) + l.item.w; p.w += l.item.w; }
  }
  const top = (m: any): any => Object.entries(m).sort((a: any, b: any) => b[1] - a[1])[0]?.[0] ?? null, out: Rec = Object.create(null);
  for (const [id, p] of Object.entries(prefs)) out[id] = { n: p.n, spent: p.spent, last_t: p.last, pref_origin: top(p.o), pref_k: top(p.k) ? +top(p.k) : null, avg_w: r1(p.w / p.n) };
  return out;
}

// الدفعة 4 PR 4.5 ((س1)): الدوال التي تقرأ متجراً (الوسيط الثاني) تعمل في سياقه، أياً كان المستدعي
const inStore = <A extends any[], R>(fn: (db: Db, store: string, ...rest: A) => R) => (db: Db, store: string, ...rest: A) => withStore(store, () => fn(db, store, ...rest));
// الأسماء المصدَّرة كما في analytics.js: الدوال الأربع التي تقرأ متجراً مغلّفة بـ inStore، والنداءات الداخلية (answer إلى compute) إلى الدوال نفسها
const evaluationsX = inStore(evaluations), customerStatsX = inStore(customerStats), computeX = inStore(compute), answerX = inStore(answer);
export { evaluationsX as evaluations, customerStatsX as customerStats, computeX as compute, forecastSeries, answerX as answer, occasions, MONTHS };
