'use strict';
// M1.2b batch 2 PR A: dbErrorKind on real PostgreSQL errors and real node:sqlite errors. Separate from `npm test`.
// Needs DATABASE_URL (a role that may CREATE DATABASE). Each PostgreSQL test works in its own scratch database.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const postgres = require('postgres').default;
const { migrate } = require('../lib/db/migrate.ts');
const { dbErrorKind } = require('../lib/db/errors.ts');

const URL = process.env.DATABASE_URL;
const admin = postgres(URL, { max: 1, onnotice: () => {} });
let seqNo = 0;
after(async () => { await admin.end({ timeout: 5 }); });

async function withDb(fn) {
  const name = `t_err_${process.pid}_${++seqNo}`;
  await admin.unsafe(`CREATE DATABASE ${name}`);
  const sql = postgres(URL, { database: name, max: 2, onnotice: () => {} });
  try { await migrate(sql); return await fn(sql); } finally {
    await sql.end({ timeout: 5 });
    await admin.unsafe(`DROP DATABASE ${name} WITH (FORCE)`);
  }
}
const caught = async (p) => { try { await p; } catch (e) { return e; } assert.fail('expected an error'); };

test('dbErrorKind: PostgreSQL unique (23505), by SQLSTATE and not by text', async () => {
  await withDb(async (sql) => {
    await sql.unsafe("INSERT INTO stores(id,name,created_at) VALUES('s1','a',1)");
    const e = await caught(sql.unsafe("INSERT INTO stores(id,name,created_at) VALUES('s1','a',1)"));
    assert.equal(e.code, '23505');
    assert.equal(dbErrorKind(e), 'unique');
    const noText = Object.assign(new Error('opaque'), { code: '23505' });
    assert.equal(dbErrorKind(noText), 'unique');
  });
});

test('dbErrorKind: PostgreSQL foreign_key, not_null, check and trigger SQLSTATEs', async () => {
  await withDb(async (sql) => {
    await sql.unsafe("INSERT INTO stores(id,name,created_at) VALUES('s1','a',1)");
    const fk = await caught(sql.unsafe("INSERT INTO users(id,store_id,name,role,salt,hash) VALUES('u1','nope','n','owner','x','y')"));
    assert.deepEqual([fk.code, dbErrorKind(fk)], ['23503', 'foreign_key']);
    const nn = await caught(sql.unsafe("INSERT INTO stores(id,name,created_at) VALUES('s2',NULL,1)"));
    assert.deepEqual([nn.code, dbErrorKind(nn)], ['23502', 'not_null']);
    const ck = await caught(sql.unsafe("INSERT INTO users(id,store_id,name,role,salt,hash) VALUES('u2','s1','n','bad','x','y')"));
    assert.deepEqual([ck.code, dbErrorKind(ck)], ['23514', 'check']);
    await sql.unsafe("INSERT INTO audit(store_id,t,type,actor,det,prev,hash) VALUES('s1',1,'x','a','d','p','h')");
    const tr = await caught(sql.unsafe('DELETE FROM audit'));
    assert.deepEqual([tr.code, dbErrorKind(tr)], ['P0001', 'trigger']);
    const syn = await caught(sql.unsafe('SELEC 1'));
    assert.equal(dbErrorKind(syn), 'other');
  });
});

function lite() {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON; CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT UNIQUE NOT NULL CHECK(length(v) < 5), p INTEGER REFERENCES p(id));'
    + 'CREATE TRIGGER tr BEFORE DELETE ON t BEGIN SELECT RAISE(ABORT, \'nope\'); END; INSERT INTO t(id,v) VALUES(1,\'a\');');
  return raw;
}
const sqliteErr = (raw, text) => { try { raw.exec(text); } catch (e) { return e; } assert.fail('expected an error'); };

test('dbErrorKind: node:sqlite errcodes (unique, primary key, foreign key, not null, check, trigger)', () => {
  const raw = lite();
  const cases = [
    ["INSERT INTO t(v) VALUES('a')", 2067, 'unique'],
    ["INSERT INTO t(id,v) VALUES(1,'z')", 1555, 'unique'],
    ["INSERT INTO t(v,p) VALUES('b',99)", 787, 'foreign_key'],
    ['INSERT INTO t(v) VALUES(NULL)', 1299, 'not_null'],
    ["INSERT INTO t(v) VALUES('toolong')", 275, 'check'],
    ['DELETE FROM t', 1811, 'trigger'],
  ];
  for (const [text, errcode, kind] of cases) {
    const e = sqliteErr(raw, text);
    assert.equal(e.code, 'ERR_SQLITE_ERROR');
    assert.equal(e.errcode, errcode, text);
    assert.equal(dbErrorKind(e), kind, text);
  }
  assert.equal(dbErrorKind(sqliteErr(raw, 'SELEC 1')), 'other');
});

test('dbErrorKind: sqlite unique and primary-key errcodes classify without the message text', () => {
  for (const errcode of [2067, 1555]) assert.equal(dbErrorKind(Object.assign(new Error('opaque'), { code: 'ERR_SQLITE_ERROR', errcode })), 'unique', String(errcode));
});

test('dbErrorKind: errcode wins over message, code wins over text, and the code of one family is not read as the other', () => {
  const trickyMessage = Object.assign(new Error('UNIQUE constraint failed: x'), { errcode: 787 });
  assert.equal(dbErrorKind(trickyMessage), 'foreign_key');
  const pgOverText = Object.assign(new Error('UNIQUE constraint failed: x'), { code: '23503' });
  assert.equal(dbErrorKind(pgOverText), 'foreign_key');
  assert.equal(dbErrorKind(Object.assign(new Error('x'), { code: 2067 })), 'other', 'numeric code is not an SQLSTATE');
  assert.equal(dbErrorKind(Object.assign(new Error('x'), { errcode: '2067' })), 'other', 'errcode must be a number');
  assert.equal(dbErrorKind(Object.assign(new Error('x'), { code: 'toString' })), 'other', 'prototype keys are not codes');
});

test('dbErrorKind: message fallback for unique only, and non-Error input is other', () => {
  assert.equal(dbErrorKind(new Error('UNIQUE constraint failed: users.name')), 'unique');
  assert.equal(dbErrorKind(new Error('unique constraint failed')), 'unique');
  assert.equal(dbErrorKind(new Error('duplicate key value violates unique constraint "k"')), 'unique');
  assert.equal(dbErrorKind(new Error('FOREIGN KEY constraint failed')), 'other');
  assert.equal(dbErrorKind(new Error('boom')), 'other');
  for (const v of [null, undefined, 'UNIQUE constraint failed', 5, {}, { message: 'UNIQUE constraint failed', code: '23505' }]) assert.equal(dbErrorKind(v), 'other');
});
