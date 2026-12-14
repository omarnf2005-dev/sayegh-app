'use strict';
// M1.2.1: اختبارات واجهة DbClient ومحوّل SQLite (lib/db/client.ts و lib/db/adapters/sqlite.ts).
// المحوّل مُحمَّل بامتداده .ts صراحةً: هذا الاختبار هو إثبات أن Node يُشغّل التجريد الأصلي للأنواع.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { open } = require('./db');
const { createSqliteClient } = require('./lib/db/adapters/sqlite.ts');
const { clientOf } = require('./lib/db/client-of.ts');

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// قاعدة ذاكرة صغيرة بجدول اختبار، بلا أي ترحيل من db.js.
const memDb = () => {
  const raw = new DatabaseSync(':memory:');
  raw.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT UNIQUE NOT NULL)');
  return { raw, client: createSqliteClient(raw) };
};
// node:sqlite يُرجع كائنات بلا prototype؛ نحوّلها لمقارنة deepEqual.
const plain = (rows) => rows.map((r) => ({ ...r }));
const values = (raw) => raw.prepare('SELECT v FROM t ORDER BY id').all().map((r) => r.v);

test('الأشكال: query و run و one و all تُرجع الشكل المعلن (صفوف، changes، lastInsertRowid)', async () => {
  const { raw, client } = memDb();
  const ins = await client.run('INSERT INTO t (v) VALUES (?)', ['أ']);
  assert.equal(ins.changes, 1);
  assert.equal(ins.lastInsertRowid, 1);
  const q = await client.query('INSERT INTO t (v) VALUES (?)', ['ب']);
  assert.deepEqual(q.rows, []);
  assert.equal(q.changes, 1);
  assert.equal(q.lastInsertRowid, 2);
  assert.deepEqual({ ...(await client.one('SELECT v FROM t WHERE v=?', ['ب'])) }, { v: 'ب' });
  assert.equal(await client.one('SELECT v FROM t WHERE v=?', ['غير موجود']), undefined);
  assert.deepEqual(plain(await client.all('SELECT v FROM t ORDER BY id')), [{ v: 'أ' }, { v: 'ب' }]);
  const sel = await client.query('SELECT v FROM t ORDER BY id');
  assert.deepEqual(plain(sel.rows), [{ v: 'أ' }, { v: 'ب' }]);
  raw.close();
});

// القراءة بالإعدادات الافتراضية كما يفتحها db.js: الأعداد الصحيحة أرقام JS، وما خرج عن النطاق الآمن يرمي RangeError (سلوك قائم لم يُغيَّر).
test('الحدود: القيم null و bigint و Uint8Array تمرّ كما هي وتُقرأ كما كُتبت', async () => {
  const raw = new DatabaseSync(':memory:');
  const client = createSqliteClient(raw);
  await client.run('CREATE TABLE b (n INTEGER, big INTEGER, blob BLOB)');
  const blob = new Uint8Array([0, 255, 16]);
  await client.run('INSERT INTO b (n, big, blob) VALUES (?, ?, ?)', [null, 123n, blob]);
  const row = { ...(await client.one('SELECT n, big, blob FROM b')) };
  assert.equal(row.n, null);
  assert.equal(row.big, 123);
  assert.deepEqual(Array.from(row.blob), [0, 255, 16]);
  raw.close();
});

test('commit: tx ينجح فتُعاد قيمة fn وتُرى الكتابات بعد الانتهاء', async () => {
  const { raw, client } = memDb();
  const result = await client.tx(async (tx) => {
    await tx.run('INSERT INTO t (v) VALUES (?)', ['x']);
    await tx.run('INSERT INTO t (v) VALUES (?)', ['y']);
    return 'done';
  });
  assert.equal(result, 'done');
  assert.deepEqual(values(raw), ['x', 'y']);
  raw.close();
});

test('rollback: الرمي داخل tx يتراجع عن كل الكتابات ويُعاد الخطأ نفسه (بلا تغليف)', async () => {
  const { raw, client } = memDb();
  const boom = new Error('فشل مقصود');
  await assert.rejects(
    client.tx(async (tx) => {
      await tx.run('INSERT INTO t (v) VALUES (?)', ['سيُتراجع']);
      throw boom;
    }),
    (e) => e === boom,
  );
  assert.deepEqual(values(raw), []);
  // الاتصال سليم بعد التراجع: معاملة جديدة تنجح.
  await client.tx(async (tx) => tx.run('INSERT INTO t (v) VALUES (?)', ['بعده']));
  assert.deepEqual(values(raw), ['بعده']);
  raw.close();
});

test('المتداخلة: خطأ في tx داخلية يتراجع عن نقطتها فقط، والخارجية تُكمل وتُثبَّت', async () => {
  const { raw, client } = memDb();
  await client.tx(async (tx) => {
    await tx.run('INSERT INTO t (v) VALUES (?)', ['خارج-1']);
    await assert.rejects(
      tx.tx(async (inner) => {
        await inner.run('INSERT INTO t (v) VALUES (?)', ['داخل-ملغى']);
        throw new Error('داخلي');
      }),
      /داخلي/,
    );
    await tx.tx(async (inner) => inner.run('INSERT INTO t (v) VALUES (?)', ['داخل-ناجح']));
    await tx.run('INSERT INTO t (v) VALUES (?)', ['خارج-2']);
  });
  assert.deepEqual(values(raw), ['خارج-1', 'داخل-ناجح', 'خارج-2']);
  raw.close();
});

test('المتداخلة: تراجع الخارجية يلغي كتابات الداخلية التي نجحت', async () => {
  const { raw, client } = memDb();
  await assert.rejects(
    client.tx(async (tx) => {
      await tx.tx(async (inner) => inner.run('INSERT INTO t (v) VALUES (?)', ['داخل-نجح-ثم-تراجع-الأب']));
      throw new Error('الأب فشل');
    }),
    /الأب فشل/,
  );
  assert.deepEqual(values(raw), []);
  raw.close();
});

test('التزامن: معاملتان متزامنتان لا تتداخلان، والثانية لا تبدأ قبل انتهاء الأولى', async () => {
  const { raw, client } = memDb();
  const log = [];
  const body = (name) => async (tx) => {
    log.push(name + ':بداية');
    await tx.run('INSERT INTO t (v) VALUES (?)', [name + '1']);
    await delay(20); // نقطة انتظار: لو تداخلت المعاملتان لظهر ذلك هنا
    await tx.run('INSERT INTO t (v) VALUES (?)', [name + '2']);
    log.push(name + ':نهاية');
  };
  await Promise.all([client.tx(body('A')), client.tx(body('B'))]);
  // كل معاملة تكتمل قبل أن تبدأ الأخرى: الترتيب الكامل مُثبت.
  assert.deepEqual(log, ['A:بداية', 'A:نهاية', 'B:بداية', 'B:نهاية']);
  assert.deepEqual(values(raw), ['A1', 'A2', 'B1', 'B2']);
  raw.close();
});

test('الجذري داخل tx() يُرفض فوراً بدل انتظار الطابور (لا deadlock)', { timeout: 5000 }, async () => {
  const { raw, client } = memDb();
  await assert.rejects(
    client.tx(async () => client.query('SELECT 1')),
    /داخل tx\(\)/,
  );
  await assert.rejects(client.tx(async () => client.tx(async () => 1)), /داخل tx\(\)/);
  raw.close();
});

test('العميل المُمرَّر يُرفض بعد انتهاء المعاملة (لا استعمال خارج نطاقه)', async () => {
  const { raw, client } = memDb();
  let leaked;
  await client.tx(async (tx) => {
    leaked = tx;
  });
  await assert.rejects(leaked.run('INSERT INTO t (v) VALUES (?)', ['متأخر']), /المعاملة انتهت/);
  assert.deepEqual(values(raw), []);
  raw.close();
});

test('الخطأ الأصلي يصل كما هو: UNIQUE تبقى رسالته وكائنه نفسه', async () => {
  const { raw, client } = memDb();
  await client.run('INSERT INTO t (v) VALUES (?)', ['فريد']);
  let inner;
  await assert.rejects(
    client.tx(async (tx) => {
      try {
        await tx.run('INSERT INTO t (v) VALUES (?)', ['فريد']);
      } catch (e) {
        inner = e;
        throw e;
      }
    }),
    (outer) => {
      assert.strictEqual(outer, inner, 'الخطأ الخارج هو نفس كائن الخطأ الداخلي');
      assert.match(outer.message, /UNIQUE constraint failed/);
      return true;
    },
  );
  raw.close();
});

test('قاعدة db.js الحقيقية: المحوّل يعمل فوق المقبض الذي يُرجعه open() بلا تعديل', async () => {
  // db.js لا يملك close(): المقبض يبقى حتى نهاية العملية، وهذا مقصود في قاعدة الذاكرة.
  const db = await open(':memory:');
  const client = createSqliteClient(db);
  const tables = await client.all("SELECT name FROM sqlite_master WHERE type='table' AND name='users'");
  assert.equal(tables.length, 1);
  const count = await client.tx(async (tx) => (await tx.one('SELECT COUNT(*) AS c FROM users')).c);
  assert.equal(typeof count, 'number');
});

test('ملف على القرص: الكتابة عبر المحوّل تبقى بعد إغلاق الاتصال وإعادة فتحه', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm121-'));
  const file = path.join(dir, 'app.db');
  let raw = new DatabaseSync(file);
  try {
    const client = createSqliteClient(raw);
    await client.run('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT UNIQUE NOT NULL)');
    await client.tx(async (tx) => tx.run('INSERT INTO t (v) VALUES (?)', ['محفوظ']));
    raw.close();
    raw = new DatabaseSync(file);
    assert.deepEqual(values(raw), ['محفوظ']);
  } finally {
    raw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('clientOf: عميل واحد لكل مقبض، ومقبض آخر عميل آخر، ومعاملة تعمل عبره', async () => {
  const a = memDb().raw, b = memDb().raw;
  assert.equal(clientOf(a), clientOf(a)); assert.notEqual(clientOf(a), clientOf(b));
  await clientOf(a).tx(async (tx) => { await tx.run('INSERT INTO t (v) VALUES (?)', ['x']); });
  assert.equal((await clientOf(a).one('SELECT v FROM t')).v, 'x');
});
