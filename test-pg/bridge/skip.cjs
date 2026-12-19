'use strict';
// TEST-ONLY (M1.2b batch 2, PR E): the skip list of the PostgreSQL run. Tests named in test-pg/skip-list.json are
// reported as SKIPPED (with their reason), not filtered out, so `npm run test:on-pg` still counts every test of
// `npm test`. A listed name that does not match exactly one test of its file fails the run.
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_LIST = path.join(__dirname, '..', 'skip-list.json');

/** Reads and validates the list: { tests: [{ file, name, group, reason }] }, no duplicate (file, name). */
function loadSkipList(file = DEFAULT_LIST) {
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!doc || !Array.isArray(doc.tests)) throw new Error(`${file}: expected { "tests": [...] }`);
  const seen = new Set();
  for (const t of doc.tests) {
    for (const k of ['file', 'name', 'group', 'reason']) {
      if (typeof t[k] !== 'string' || !t[k].trim()) throw new Error(`${file}: every entry needs a non-empty "${k}" (${JSON.stringify(t)})`);
    }
    const key = `${t.file}\u0000${t.name}`;
    if (seen.has(key)) throw new Error(`${file}: duplicate entry ${t.file}: ${t.name}`);
    seen.add(key);
  }
  return doc.tests;
}

/**
 * The skipper of one test process (`file` = the basename of the test file it runs). wrap(test) returns a node:test
 * function whose listed tests get { skip: reason }; problems() lists the entries of this file that did not match
 * exactly once.
 */
function createSkipper(entries, file) {
  const mine = new Map(entries.filter((e) => e.file === file).map((e) => [e.name, e]));
  const counts = new Map();
  let used = false;

  const wrapOne = (fn) =>
    function (name, options, body) {
      used = true;
      if (typeof name === 'string' && mine.has(name)) {
        counts.set(name, (counts.get(name) || 0) + 1);
        if (typeof options === 'function') {
          body = options;
          options = {};
        }
        return fn.call(this, name, { ...(options || {}), skip: `PostgreSQL run: ${mine.get(name).reason}` }, body);
      }
      return fn.apply(this, arguments);
    };

  function wrap(realTest) {
    const wrapped = wrapOne(realTest);
    for (const k of Object.keys(realTest)) wrapped[k] = realTest[k];
    wrapped.test = wrapped;
    if (typeof realTest.it === 'function') wrapped.it = wrapOne(realTest.it);
    return wrapped;
  }

  function problems() {
    if (!used) return []; // this process never defined a test (a child such as `node server.js`)
    const out = [];
    for (const name of mine.keys()) {
      const n = counts.get(name) || 0;
      if (n !== 1) out.push(`skip list entry ${file}: "${name}" matched ${n} tests (expected exactly 1)`);
    }
    return out;
  }

  return { wrap, problems, counts, entries: [...mine.values()] };
}

module.exports = { loadSkipList, createSkipper, DEFAULT_LIST };
