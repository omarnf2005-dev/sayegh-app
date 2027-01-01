'use strict';
// C.1: مسارات الكوبونات. لوحة المنصة (SQLite وPostgreSQL، معالج اللوحة بطلب مزيّف): يقرأ الكل، وينشئ المالك ويعدّل وحده، وكل تغيير
// في سجل تدقيق المنصة (إنشاء، تعديل، إيقاف، تفعيل) مع سبب، ولا مسار حذف (D6). والمتجر (SQLite، الخادم كله): العرض والطلب بالكوبون
// عبر المسار، ومعرّف الكوبون لا يصل، وعشر محاولات فاشلة في الساعة ثم 429 (D10)، والنجاح لا يُعدّ. منفصل عن npm test (الـ 412 كما هي).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const os = require('node:os');
const dbjs = require('../db.js');
const { withDb } = require('./lib/ops-pg.js');

let savedEnv;
before(() => { savedEnv = process.env.JWT_SECRET; process.env.JWT_SECRET = crypto.randomBytes(24).toString('hex'); });
after(() => { if (savedEnv === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = savedEnv; });
const A = require('../admin');

async function call(handler, method, p, { token, body } = {}) {
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const req = { method, headers: token ? { authorization: 'Bearer ' + token } : {}, socket: { remoteAddress: '127.0.0.1' }, async *[Symbol.asyncIterator]() { if (payload) yield payload; } };
  let status, out;
  const res = { writeHead(s) { status = s; }, end(b) { out = b; } };
  const handled = await handler(req, res, new URL('http://local' + p));
  return { handled, status, body: out ? JSON.parse(out) : null };
}
async function both(fn) {
  const run = async (h, all) => {
    const mk = async (role) => { const a = await A.createAdmin(h, { name: role + '-' + crypto.randomUUID().slice(0, 8), password: 'admin-pass-123', role }); return A.makeToken(a, Date.now()); };
    await fn({ h, all, handler: A.handler(h, { uploadDir: os.tmpdir() }), owner: await mk('owner'), support: await mk('support'), finance: await mk('finance') });
  };
  const s = await dbjs.open(':memory:');
  await run(s, async (q) => s.prepare(q).all());
  await withDb(({ ha, sql }) => run(ha, (q) => sql.unsafe(q)), { items: [] });
}

test('console: everyone reads, the owner alone creates and edits, each change is audited, and there is no delete', async () => {
  await both(async ({ handler, owner, support, finance, all }) => {
    for (const t of [support, finance]) {
      const r = await call(handler, 'POST', '/admin/api/coupons', { token: t, body: { code: 'NOPE1', kind: 'percent', value: 10, max_uses: 1 } });
      assert.equal(r.status, 403, JSON.stringify(r.body));
    }
    const made = await call(handler, 'POST', '/admin/api/coupons', { token: owner, body: { code: 'eid2027', kind: 'fixed', value: 5000, max_uses: 10, periods: ['month'] } });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const c = made.body.coupon;
    assert.deepEqual([c.code, c.kind, c.value, c.max_uses, c.reserved, c.used, c.periods, c.active, c.locked], ['EID2027', 'fixed', 5000, 10, 0, 0, ['month'], true, false]);
    const bad = await call(handler, 'POST', '/admin/api/coupons', { token: owner, body: { code: 'EID2027', kind: 'percent', value: 95, max_uses: 1 } });
    assert.deepEqual([bad.status, bad.body.error, bad.body.key, bad.body.vars], [400, 'BAD_VALUE', 'coupons.bad_percent', { max: 90 }]);
    const taken = await call(handler, 'POST', '/admin/api/coupons', { token: owner, body: { code: 'EID2027', kind: 'percent', value: 10, max_uses: 1 } });
    assert.deepEqual([taken.status, taken.body.error], [409, 'COUPON_CODE_TAKEN']);
    for (const t of [owner, support, finance]) {
      const l = await call(handler, 'GET', '/admin/api/coupons', { token: t });
      assert.equal(l.status, 200); assert.deepEqual(l.body.coupons.map((x) => x.code), ['EID2027']); assert.equal(l.body.max_discount_pct, 90);
      const d = await call(handler, 'GET', '/admin/api/coupons/' + c.id, { token: t });
      assert.equal(d.status, 200); assert.deepEqual(d.body.coupon.uses, []);
    }
    assert.equal((await call(handler, 'GET', '/admin/api/coupons/nope', { token: owner })).status, 404);
    assert.equal((await call(handler, 'POST', '/admin/api/coupons/' + c.id, { token: support, body: { active: false } })).status, 403);
    const ed = await call(handler, 'POST', '/admin/api/coupons/' + c.id, { token: owner, body: { value: 7000 } });
    assert.equal(ed.body.coupon.value, 7000);
    const off = await call(handler, 'POST', '/admin/api/coupons/' + c.id, { token: owner, body: { active: false, reason: 'انتهى العيد' } });
    assert.equal(off.body.coupon.active, false);
    const on = await call(handler, 'POST', '/admin/api/coupons/' + c.id, { token: owner, body: { active: true } });
    assert.equal(on.body.coupon.active, true);
    const del = await call(handler, 'DELETE', '/admin/api/coupons/' + c.id, { token: owner });
    assert.ok(!del.handled || del.status === 404 || del.status === 405, JSON.stringify(del));
    const rows = await all("SELECT action, target, reason, before, after FROM platform_audit WHERE action LIKE 'coupon.%' ORDER BY id");
    assert.deepEqual(rows.map((r) => [r.action, r.target]), [['coupon.create', 'EID2027'], ['coupon.update', 'EID2027'], ['coupon.deactivate', 'EID2027'], ['coupon.activate', 'EID2027']]);
    assert.equal(rows[2].reason, 'انتهى العيد');
    assert.equal(JSON.parse(rows[1].before).value, 5000); assert.equal(JSON.parse(rows[1].after).value, 7000);
  });
});

test('store: the quote and the order take the coupon; ten failed checks in an hour are refused 429 and a success does not count', async () => {
  const db = await dbjs.open(':memory:');
  const server = http.createServer(require('../server.js').createApp(db));
  await new Promise((r) => server.listen(0, r));
  const base = 'http://localhost:' + server.address().port;
  const req = async (method, p, token, body) => {
    const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { s: r.status, ...(await r.json()) };
  };
  try {
    db.prepare("INSERT INTO plans(id,code,name,internal,features,created_at) VALUES('PP','pp','احترافية',0,'{}',1)").run();
    db.prepare("INSERT INTO plan_prices(plan_id,period,price_iqd,active,version,created_at) VALUES('PP','month',50000,1,1,1)").run();
    db.prepare("INSERT INTO payment_methods(id,kind,label,active,created_at) VALUES('M1','zaincash','زين كاش',1,1)").run();
    const K = require('../lib/domain/coupons.ts');
    const c = await K.createCoupon(db, { code: 'HELLO25', kind: 'percent', value: 25, max_uses: 3 });
    const tok = async (store) => {
      const sid = (await req('POST', '/auth/register', null, { store_name: store, name: 'مالك', password: 'password-1', password_confirm: 'password-1' })).store_id;
      return (await req('POST', '/auth/login', null, { store_id: sid, name: 'مالك', password: 'password-1' })).token;
    };
    const O = await tok('محل الكوبون'), O2 = await tok('محل آخر');
    const quote = (t, code) => req('GET', '/payments/quote?kind=subscribe&plan_id=PP&period=month' + (code === undefined ? '' : '&coupon=' + encodeURIComponent(code)), t);
    const q = await quote(O, 'hello25');
    assert.equal(q.s, 200, JSON.stringify(q));
    assert.deepEqual([q.amount_iqd, q.list_price_iqd, q.discount_iqd, q.coupon], [37500, 50000, 12500, { code: 'HELLO25', kind: 'percent', value: 25 }]);
    assert.equal(JSON.stringify(q).includes(c.id), false);
    for (let i = 0; i < 10; i++) {
      const r = await quote(O, 'WRONG' + i);
      assert.deepEqual([r.s, r.error, r.key], [400, 'COUPON_INVALID', 'coupons.invalid']);
      if (i === 4) assert.equal((await quote(O, 'HELLO25')).s, 200); // a success between failures is not counted
    }
    const blocked = await quote(O, 'HELLO25');
    assert.deepEqual([blocked.s, blocked.error, blocked.key], [429, 'COUPON_TRIES', 'coupons.tries']);
    const ord = await req('POST', '/payments/orders', O, { kind: 'subscribe', plan_id: 'PP', period: 'month', coupon: 'HELLO25' });
    assert.equal(ord.error, 'COUPON_TRIES');
    assert.equal((await quote(O)).s, 200, 'without a code the quote still works');
    // another store has its own count
    const o2 = await req('POST', '/payments/orders', O2, { kind: 'subscribe', plan_id: 'PP', period: 'month', coupon: 'hello25' });
    assert.equal(o2.s, 200, JSON.stringify(o2));
    assert.deepEqual([o2.order.amount_iqd, o2.order.list_price_iqd, o2.order.discount_iqd, o2.order.coupon_code], [37500, 50000, 12500, 'HELLO25']);
    const listed = await req('GET', '/payments/orders', O2);
    assert.equal(listed.orders[0].discount_iqd, 12500);
    const up = await req('GET', '/payments/quote?kind=upgrade&plan_id=PP&coupon=HELLO25', O2);
    assert.equal(up.error, 'COUPON_FIRST_ONLY');
  } finally { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
});
