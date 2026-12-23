// PERF-3 (M1.4.10, docs/migration-plan.md «PERF-3 في M1.4.10»): آخر سعر لكل عيار بعبارة واحدة بدل عبارة لكل عيار.
// العبارة الداخلية لكل عيار هي العبارة السابقة نفسها (ORDER BY t DESC,id DESC LIMIT 1)، تختار معرّف الصف، ثم تُقرأ الصفوف بمعرّفاتها،
// فقاعدة الاختيار عند تساوي t هي القاعدة السابقة بالبناء. اختيرت بدل ROW_NUMBER() (المدير الفني بتفويض المالك 2026-12-23، وموافقة
// المنسّق): دالة النافذة تقرأ كل صفوف أسعار المتجر، وهذه تقرأ مدخلاً واحداً من الفهرس ix_price(store_id,k,t) لكل عيار.
// قائمة العيارات مكتوبة نصاً ليقرأها ماسحو العبارات في test-pg، ويثبت test-pg/perf3-queries.test.js أنها CARATS في engine.ts.
// لا تستورد أي وحدة نطاق، فتستوردها ops.ts وprices.ts بلا حلقة. SQL يختار الصفوف ولا يحسب مالاً (PERF-2).
type Rec = Record<string, any>;

// آخر سعر لكل عيار: { [k]: { price, t } } للعيارات التي لها سعر في المتجر
const LATEST_SQL = 'SELECT p.k,p.price,p.t FROM price_history p WHERE p.store_id=? AND p.id IN (SELECT (SELECT h.id FROM price_history h WHERE h.store_id=? AND h.k=c.k ORDER BY h.t DESC,h.id DESC LIMIT 1) FROM (SELECT column1 AS k FROM (VALUES (9),(14),(18),(21),(22),(24)) v) c) ORDER BY p.k';
// السعر لكل عيار في وقت t أو قبله، وإلا آخر سعر (رجوع priceRow في ops.ts نفسه، داخل العبارة بـ COALESCE)
const AT_SQL = 'SELECT p.k,p.price,p.t FROM price_history p WHERE p.store_id=? AND p.id IN (SELECT COALESCE((SELECT h.id FROM price_history h WHERE h.store_id=? AND h.k=c.k AND h.t<=? ORDER BY h.t DESC,h.id DESC LIMIT 1),(SELECT h.id FROM price_history h WHERE h.store_id=? AND h.k=c.k ORDER BY h.t DESC,h.id DESC LIMIT 1)) FROM (SELECT column1 AS k FROM (VALUES (9),(14),(18),(21),(22),(24)) v) c) ORDER BY p.k';

const byCarat = (rows: any[]): Rec => { const out: Rec = {}; for (const r of rows) out[r.k] = { price: r.price, t: r.t }; return out; };

/** آخر سعر لكل عيار في المتجر. `x` عميل أو معاملة (DbClient). */
async function latestPrices(x: any, store: any): Promise<Rec> {
  return byCarat(await x.all(LATEST_SQL, [store, store]));
}
/** السعر لكل عيار في وقت `t` أو قبله، وإلا آخر سعر، كما في priceRow. */
async function pricesAt(x: any, store: any, t: any): Promise<Rec> {
  return byCarat(await x.all(AT_SQL, [store, store, t, store]));
}

export { latestPrices, pricesAt, LATEST_SQL, AT_SQL };
