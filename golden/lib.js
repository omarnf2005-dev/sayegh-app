'use strict';
// Golden-test harness: records outputs of pure/deterministic functions into JSON fixtures.
// Determinism: local time zone is pinned here; inputs come from fixed values or seeded PRNGs.
process.env.TZ = 'Asia/Baghdad';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const FIXTURE_DIR = path.join(__dirname, 'fixtures');
const UPDATE = process.env.UPDATE_GOLDEN === '1'; // explicit opt-in only; anything else = compare

// Lossless JSON encoding: undefined, NaN, ±Infinity, -0 and Errors are tagged so they are not silently lost.
function encode(v) {
  if (v === undefined) return { $undefined: true };
  if (typeof v === 'number') {
    if (Number.isNaN(v)) return { $number: 'NaN' };
    if (v === Infinity) return { $number: 'Infinity' };
    if (v === -Infinity) return { $number: '-Infinity' };
    if (Object.is(v, -0)) return { $number: '-0' };
    return v;
  }
  if (v instanceof Error) return { $error: { name: v.name, code: v.code ?? null, message: v.message } };
  if (Array.isArray(v)) return v.map(encode);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v).sort()) o[k] = encode(v[k]);
    return o;
  }
  return v;
}

const hash = (x) => crypto.createHash('sha256').update(JSON.stringify(encode(x))).digest('hex');

// Run one case: returns {ok, value} or {ok:false, error}; async-safe.
async function execute(fn) {
  try { return { ok: true, value: encode(await fn()) }; } catch (e) { return { ok: false, error: encode(e) }; }
}

// Temporarily set env vars for a case (restored afterwards). A value of undefined removes the variable.
async function withEnv(vars, fn) {
  const saved = {};
  for (const k of Object.keys(vars)) { saved[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
  try { return await fn(); } finally {
    for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}

// spec: {module, source, cases: [{id, input, exec}]}
async function collect(spec) {
  const seen = new Set(), cases = [];
  for (const c of spec.cases) {
    if (seen.has(c.id)) throw new Error(`duplicate golden case id: ${c.id}`);
    seen.add(c.id);
    const input = encode(c.input);
    const output = c.env ? await withEnv(c.env, () => execute(c.exec)) : await execute(c.exec);
    cases.push({ id: c.id, inputHash: hash(c.input), input, output });
  }
  return { schema: 1, module: spec.module, source: spec.source, tz: 'Asia/Baghdad', caseCount: cases.length, cases };
}

const fixturePath = (name) => path.join(FIXTURE_DIR, name + '.json');

function writeFixture(name, data) {
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
  fs.writeFileSync(fixturePath(name), JSON.stringify(data, null, 2) + '\n');
}

function readFixture(name) {
  return JSON.parse(fs.readFileSync(fixturePath(name), 'utf8'));
}

// Returns a list of human-readable mismatch descriptions (empty = pass).
function compare(actual, expected) {
  const problems = [];
  if (expected.caseCount !== actual.caseCount) problems.push(`case count changed: fixture ${expected.caseCount} vs code ${actual.caseCount}`);
  const ids = new Set(expected.cases.map((c) => c.id));
  for (const a of actual.cases) if (!ids.has(a.id)) problems.push(`new case not in fixture: ${a.id}`);
  const byId = new Map(actual.cases.map((a) => [a.id, a]));
  for (const e of expected.cases) {
    const a = byId.get(e.id);
    if (!a) { problems.push(`case removed from code: ${e.id}`); continue; }
    if (a.inputHash !== e.inputHash) { problems.push(`INPUT DRIFT ${e.id}: inputs changed, outputs not compared`); continue; }
    if (JSON.stringify(a.output) !== JSON.stringify(e.output)) {
      problems.push(`OUTPUT CHANGED ${e.id}\n    expected: ${JSON.stringify(e.output)}\n    actual:   ${JSON.stringify(a.output)}`);
    }
  }
  return problems;
}

module.exports = { UPDATE, encode, hash, execute, withEnv, collect, writeFixture, readFixture, compare, fixturePath };
