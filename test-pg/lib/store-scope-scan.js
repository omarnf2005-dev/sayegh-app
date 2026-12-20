'use strict';
// M1.2b-H3: static scan for production SQL that reads or writes a composite-PK table without a store_id predicate.
// Builds on test-pg/lib/sql-scan.js (statement enumeration) and adds:
//  - `assembled()`: each DML string literal joined with the string pieces that `+` concatenation appends to it
//    (`'SELECT ... WHERE id=?' + (x ? ' AND store_id=?' : '')`), so a statement written in pieces is read whole;
//  - `unconstrained(sql, composite)`: the table references (FROM, JOIN, comma lists, UPDATE, DELETE FROM) of composite-PK tables
//    whose own SELECT scope (a parenthesised subquery is its own scope) has no `store_id` comparison for that reference.
// Never imported by production code.
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, productionFiles, literals, statementsOf } = require('./sql-scan.js');

const DML = /^\s*(SELECT|INSERT|UPDATE|DELETE|WITH|REPLACE)\b/;

/** End index (exclusive) of the string or template literal that starts at `i` in `src`. */
function literalEnd(src, i) {
  const q = src[i];
  let j = i + 1;
  if (q !== '`') {
    while (j < src.length && src[j] !== q) j += src[j] === '\\' ? 2 : 1;
    return j + 1;
  }
  let depth = 0;
  while (j < src.length) {
    const c = src[j];
    if (c === '\\') { j += 2; continue; }
    if (depth === 0 && c === '`') return j + 1;
    if (c === '$' && src[j + 1] === '{') { depth++; j += 2; continue; }
    if (depth > 0 && c === '{') depth++;
    if (depth > 0 && c === '}') depth--;
    j++;
  }
  return j;
}

/** Index of the `)` that closes the `(` at `i`, skipping string literals. */
function parenEnd(src, i) {
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    const c = src[j];
    if (c === "'" || c === '"' || c === '`') { j = literalEnd(src, j) - 1; continue; }
    if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return j;
  }
  return src.length;
}

/** The text of the string pieces inside an expression's source (nested template pieces included, in order). */
const piecesOf = (code) => literals(code).map((l) => l.text.replace(/\u0001\d+\u0001/g, ' ')).join(' ');

/**
 * Every DML string of one source: { file, line, sql, unresolved }. `sql` is the rebuilt literal (sql-scan.js) followed by every
 * string piece that `+` appends to it, directly or inside a parenthesised ternary. `unresolved` is true when a `+` operand is
 * an identifier or call that is not a string literal (its text is unknown to the scan).
 */
function assembledOf(file, src = fs.readFileSync(file, 'utf8')) {
  const stmts = statementsOf(file, src);
  const out = [];
  let k = 0;
  for (const lit of literals(src)) {
    if (!lit || !DML.test(lit.text)) continue;
    const st = stmts[k++];
    let sql = st.sql;
    let unresolved = false;
    let pos = literalEnd(src, lit.start);
    for (;;) {
      const m = /^\s*\+\s*/.exec(src.slice(pos));
      if (!m) break;
      pos += m[0].length;
      const c = src[pos];
      if (c === "'" || c === '"' || c === '`') {
        const e = literalEnd(src, pos);
        sql += ' ' + piecesOf(src.slice(pos, e));
        pos = e;
      } else if (c === '(') {
        const e = parenEnd(src, pos);
        sql += ' ' + piecesOf(src.slice(pos, e + 1));
        pos = e + 1;
      } else {
        unresolved = true;
        const id = /^[\w$.]+(?:\([^)]*\))?/.exec(src.slice(pos));
        pos += id ? id[0].length : 1;
      }
    }
    out.push({ file: path.relative(ROOT, file), line: lit.line, sql, unresolved });
  }
  return out;
}

const assembled = (root = ROOT) => productionFiles(root).flatMap((f) => assembledOf(f));

// ------------------------------------------------------------------ SQL analysis

/** Replace string literals and comments by blanks of the same shape, so keywords inside them are never read. */
function bare(sql) {
  return sql
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Split into scopes: the top level and every parenthesised SELECT/WITH subquery. Each scope keeps its own text only. */
function scopesOf(text) {
  const scopes = [];
  const walk = (s, from, open) => {
    let own = '';
    let depth = 0;
    let i = from;
    while (i < s.length) {
      const c = s[i];
      if (c === '(' && /^\(\s*(SELECT|WITH)\b/i.test(s.slice(i, i + 12))) {
        walk(s, i + 1, true);
        own += ' ( #sub ) ';
        i = parenEnd(s, i) + 1;
        continue;
      }
      if (c === '(') depth++;
      if (c === ')') { if (depth === 0 && open) break; depth--; }
      own += c;
      i++;
    }
    scopes.push(own);
  };
  walk(text, 0, false);
  return scopes;
}

const NOT_ALIAS = new Set(['WHERE', 'SET', 'ON', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'OUTER', 'CROSS', 'FULL', 'GROUP', 'ORDER', 'LIMIT', 'HAVING', 'UNION', 'USING', 'AND', 'OR', 'VALUES', 'SELECT', 'RETURNING', 'OFFSET', 'NATURAL', 'EXCEPT', 'INTERSECT']);

/** Table references of one scope's own text: { table, alias, op }. */
function refsOf(own) {
  const refs = [];
  const re = /\b(FROM|JOIN|UPDATE|INTO)\s+([A-Za-z_]\w*)(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?/gi;
  let m;
  while ((m = re.exec(own))) {
    const kw = m[1].toUpperCase();
    const before = own.slice(0, m.index).trim();
    if (kw === 'INTO' && !/\bINSERT$/i.test(before)) continue;
    if (kw === 'INTO') continue; // INSERT target: a new row carries its store_id; only its SELECT part is read
    const alias = m[3] && !NOT_ALIAS.has(m[3].toUpperCase()) ? m[3] : null;
    const op = kw === 'UPDATE' ? 'UPDATE' : /\bDELETE$/i.test(before) ? 'DELETE' : 'SELECT';
    refs.push({ table: m[2].toLowerCase(), alias, op });
    if (kw === 'FROM') {
      // comma list: FROM a x, b y
      let rest = own.slice(m.index + m[0].length);
      const cm = /^\s*,\s*([A-Za-z_]\w*)(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?/i.exec(rest);
      let off = 0;
      let c = cm;
      while (c) {
        const a2 = c[2] && !NOT_ALIAS.has(c[2].toUpperCase()) ? c[2] : null;
        refs.push({ table: c[1].toLowerCase(), alias: a2, op: 'SELECT' });
        off += c[0].length;
        c = /^\s*,\s*([A-Za-z_]\w*)(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?/i.exec(rest.slice(off));
      }
    }
  }
  return refs;
}

const cmp = (q) => new RegExp(`(?:\\b${q}\\bstore_id\\s*(?:=|!=|<>|\\bIN\\b|\\bIS\\b)|(?:=|!=|<>)\\s*${q}\\bstore_id\\b)`, 'i');

/**
 * Composite-PK table references with no store_id comparison in their own scope.
 * A reference `T x` is constrained by `x.store_id <cmp>` / `<cmp> x.store_id`; with exactly one table in the scope the bare
 * `store_id <cmp>` also counts (it can only mean that table).
 * Returns [{ table, alias, op, why }].
 */
function unconstrained(sql, composite) {
  const text = bare(sql);
  const out = [];
  let body = text;
  const ins = /^INSERT\b[\s\S]*?\b(SELECT|WITH)\b/i.exec(text);
  if (/^(INSERT|REPLACE)\b/i.test(text)) body = ins ? text.slice(ins.index + ins[0].length - ins[1].length) : '';
  for (const own of scopesOf(body)) {
    const refs = refsOf(own);
    for (const r of refs) {
      if (!composite.has(r.table)) continue;
      const names = [r.alias, r.table].filter(Boolean);
      const qualified = names.some((n) => cmp(`${n}\\.`).test(own));
      const bareOk = refs.length === 1 && cmp('(?<![\\w.])').test(own);
      if (!qualified && !bareOk) out.push({ ...r, why: refs.length > 1 ? 'join/multi-table scope without qualified store_id' : 'no store_id comparison' });
    }
  }
  return out;
}

module.exports = { assembledOf, assembled, unconstrained, bare, scopesOf, refsOf };
