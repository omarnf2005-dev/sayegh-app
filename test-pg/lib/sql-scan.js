'use strict';
// Static scan of the SQL text in production code (M1.2b batch 2, PR D, decision 36 item 2).
// It finds every JavaScript/TypeScript string or template literal in a production file that starts with a DML keyword
// (SELECT, INSERT, UPDATE, DELETE, WITH, REPLACE) and rebuilds template literals: `${w.join(' AND ')}` becomes the
// fragments pushed into `w` above it, and any other `${expr}` becomes the string literals inside expr (or ` 0 `).
// SQLite DDL (CREATE/ALTER/DROP/PRAGMA in db.js) is left out on purpose: PostgreSQL gets its schema from
// lib/db/migrations, which test-pg/pg.test.js checks for the `user` word on its own.
// Remove this file, and the scan test that uses it, together with the adapter's `user` -> `actor` translation once
// SQLite is gone and the code says `actor` itself.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'test-pg', 'e2e', 'golden', 'docs', 'deploy', 'public']);

/** Production source files: *.js at the root (not test*.js), bin/**, lib/** (*.js, *.ts). public/ is browser code with no SQL. */
function productionFiles(root = ROOT) {
  const out = [];
  for (const f of fs.readdirSync(root)) {
    const p = path.join(root, f);
    if (fs.statSync(p).isFile() && f.endsWith('.js') && !/^test\d*\.js$/.test(f)) out.push(p);
  }
  const walk = (dir) => {
    for (const f of fs.readdirSync(dir)) {
      if (SKIP_DIRS.has(f)) continue;
      const p = path.join(dir, f);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (/\.(js|ts)$/.test(f)) out.push(p);
    }
  };
  for (const d of ['bin', 'lib']) if (fs.existsSync(path.join(root, d))) walk(path.join(root, d));
  return out.sort();
}

const REGEX_BEFORE = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);
const REGEX_KEYWORDS = /(?:^|[^\w$])(return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await)$/;

const ESC = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };

/**
 * Every string and template literal of a JS/TS source, in order: { line, text, exprs } where text has each `${...}`
 * replaced by \u0001<k>\u0001 and exprs[k] is the source of that expression. Comments and regex literals are skipped.
 */
function literals(src) {
  const out = [];
  const starts = [0];
  for (let k = 0; k < src.length; k++) if (src[k] === '\n') starts.push(k + 1);
  const lineOf = (pos) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= pos) lo = mid; else hi = mid - 1;
    }
    return lo + 1;
  };
  let i = 0;
  const n = src.length;

  const readString = (q) => {
    let text = '';
    i++;
    while (i < n && src[i] !== q) {
      if (src[i] === '\\') {
        const e = src[i + 1];
        text += e in ESC ? ESC[e] : e === '\n' ? '' : e;
        i += 2;
      } else text += src[i++];
    }
    i++;
    return text;
  };

  // Reads a template literal starting at src[i] === '`'; returns { text, exprs }. The code of each ${...} is lexed
  // like any other code (strings, templates, comments, regex literals), so its literals are recorded as well.
  const readTemplate = () => {
    let text = '';
    const exprs = [];
    i++;
    while (i < n && src[i] !== '`') {
      if (src[i] === '\\') {
        const e = src[i + 1];
        text += e in ESC ? ESC[e] : e;
        i += 2;
      } else if (src[i] === '$' && src[i + 1] === '{') {
        i += 2;
        const start = i;
        code(true);
        exprs.push(src.slice(start, i));
        text += '\u0001' + (exprs.length - 1) + '\u0001';
        i++;
      } else text += src[i++];
    }
    i++;
    return { text, exprs };
  };

  // Lexes code; with inExpr, stops at the brace that closes the current ${...}.
  function code(inExpr) {
    let depth = 0;
    let lastSig = '';
    while (i < n) {
      const c = src[i];
      const d = src[i + 1];
      if (/\s/.test(c)) { i++; continue; }
      if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue; }
      if (c === '/' && d === '*') {
        const end = src.indexOf('*/', i + 2);
        i = end === -1 ? n : end + 2;
        continue;
      }
      if (c === "'" || c === '"') {
        const start = i;
        out.push({ line: lineOf(start), text: readString(c), exprs: [], start });
        lastSig = c;
        continue;
      }
      if (c === '`') {
        const start = i;
        const slot = out.length;
        out.push(null);
        out[slot] = { line: lineOf(start), ...readTemplate(), start };
        lastSig = '`';
        continue;
      }
      if (c === '/') {
        const before = src.slice(Math.max(0, i - 12), i).trimEnd();
        if (lastSig === '' || REGEX_BEFORE.has(lastSig) || REGEX_KEYWORDS.test(before)) {
          i++;
          let inClass = false;
          while (i < n && src[i] !== '\n') {
            if (src[i] === '\\') { i += 2; continue; }
            if (src[i] === '[') inClass = true;
            else if (src[i] === ']') inClass = false;
            else if (src[i] === '/' && !inClass) break;
            i++;
          }
          i++;
          while (i < n && /[a-z]/i.test(src[i])) i++;
          lastSig = 'regex';
          continue;
        }
      }
      if (inExpr) {
        if (c === '{') depth++;
        else if (c === '}') {
          if (depth === 0) return;
          depth--;
        }
      }
      lastSig = c;
      i++;
    }
  }

  code(false);
  return out;
}

const DML = /^\s*(SELECT|INSERT|UPDATE|DELETE|WITH|REPLACE)\b/;

/** Fragments pushed into array `name` (or listed in `name = [...]`) in the 60 lines before `pos` of src. */
function arrayFragments(src, name, pos) {
  const lines = src.slice(0, pos).split('\n');
  const window = lines.slice(-60).join('\n');
  const frags = [];
  const re = new RegExp(`\\b${name}\\.push\\(|\\b${name}\\s*=\\s*\\[`, 'g');
  let m;
  while ((m = re.exec(window))) {
    let j = m.index + m[0].length;
    while (j < window.length && /\s/.test(window[j])) j++;
    const q = window[j];
    if (q === "'" || q === '"' || q === '`') {
      const lits = literals(window.slice(j));
      if (lits[0]) frags.push(lits[0].text);
    }
  }
  return frags;
}

/** The SQL statements of one file: { file, line, sql }. */
function statementsOf(file, src = fs.readFileSync(file, 'utf8')) {
  const out = [];
  for (const lit of literals(src)) {
    if (!DML.test(lit.text)) continue;
    const sql = lit.text.replace(/\u0001(\d+)\u0001/g, (_, k) => {
      const expr = lit.exprs[Number(k)];
      const join = /^\s*([A-Za-z_$][\w$]*)\.join\(/.exec(expr);
      if (join) {
        const frags = arrayFragments(src, join[1], lit.start);
        if (frags.length) return ' ' + frags.join(' AND ') + ' ';
      }
      const inner = literals(expr).map((l) => l.text);
      return inner.length ? ' ' + inner.join(' ') + ' ' : ' 0 ';
    });
    out.push({ file: path.relative(ROOT, file), line: lit.line, sql });
  }
  return out;
}

function productionStatements(root = ROOT) {
  return productionFiles(root).flatMap((f) => statementsOf(f));
}

/** Bare (unquoted, uncommented) identifier `word` in SQL text, checked independently of the adapter's lexer. */
function hasBareWord(sql, word) {
  const stripped = sql
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""')
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ');
  return new RegExp(`(^|[^A-Za-z0-9_$])${word}(?![A-Za-z0-9_$])`, 'i').test(stripped);
}

module.exports = { ROOT, productionFiles, literals, statementsOf, productionStatements, hasBareWord };
