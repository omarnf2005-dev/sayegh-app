'use strict';
// M1.2b step 3a, PR 1: counts the raw SYNCHRONOUS handle calls of production code, per file, for the ratchet in
// test-pg/prepare-ratchet.test.js. A raw call is a call of the node:sqlite-style handle that `open()` returns (db.js):
//   prepare      `<x>.prepare(`   (the call; `x.prepare(sql).get/all/run` is one site)
//   exec         `<x>.exec(`      except RegExp.exec (see below)
//   transaction  `<x>.transaction(`, and the definition `transaction: (`/`transaction: function` (the dead wrapper of db.js)
// The source is first MASKED: comments, string literals, template-literal text and regular-expression literals become
// spaces (newlines are kept, so line numbers survive); the code inside `${...}` of a template is kept. A call written
// inside a string or a comment is therefore never counted.
//
// RegExp.exec is not a database call and is excluded by this rule (every excluded hit is returned in `excluded`, and
// the test compares that list with the documented one):
//   (1) the receiver is a regular-expression literal:  /^\/c\/(\w+)$/.exec(p)
//   (2) the receiver's last name is `re`, `regex`, `regexp` or `rx`:  r.re.exec(sub)
//   (3) the receiver is a name declared in the same file as `const|let|var NAME = /.../`:  FILE_RE.exec(file)
// Anything else named `.exec(` IS counted (a wrong guess is loud: it adds a number that must be written in the table).
// Never imported by production code; remove it together with the ratchet when db.js boot is the only raw user left.
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, productionFiles } = require('./sql-scan.js');

const REGEX_BEFORE = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);
const REGEX_KEYWORDS = /(?:^|[^\w$])(return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await)$/;

/** { masked, regexEnds }: `masked` has the same length and line structure as `src`; `regexEnds` holds the index just after each regex literal. */
function mask(src) {
  const out = src.split('');
  const n = src.length;
  const regexEnds = new Set();
  let i = 0;
  const blank = (a, b) => { for (let k = a; k < b && k < n; k++) if (out[k] !== '\n') out[k] = ' '; };

  const readString = (q) => {
    const s = i;
    i++;
    while (i < n && src[i] !== q && src[i] !== '\n') { if (src[i] === '\\') i++; i++; }
    i++;
    blank(s, i);
  };
  const readTemplate = () => {
    let seg = i;
    i++;
    while (i < n && src[i] !== '`') {
      if (src[i] === '\\') { i += 2; continue; }
      if (src[i] === '$' && src[i + 1] === '{') {
        blank(seg, i + 2);
        i += 2;
        code(true);
        seg = i; // the closing brace of ${...} is blanked with the next text segment
        i++;
      } else i++;
    }
    i++;
    blank(seg, i);
  };
  function code(inExpr) {
    let depth = 0;
    let lastSig = '';
    while (i < n) {
      const c = src[i];
      const d = src[i + 1];
      if (/\s/.test(c)) { i++; continue; }
      if (c === '/' && d === '/') { const s = i; while (i < n && src[i] !== '\n') i++; blank(s, i); continue; }
      if (c === '/' && d === '*') { const s = i; const e = src.indexOf('*/', i + 2); i = e === -1 ? n : e + 2; blank(s, i); continue; }
      if (c === "'" || c === '"') { readString(c); lastSig = c; continue; }
      if (c === '`') { readTemplate(); lastSig = '`'; continue; }
      if (c === '/') {
        const before = src.slice(Math.max(0, i - 12), i).trimEnd();
        if (lastSig === '' || REGEX_BEFORE.has(lastSig) || REGEX_KEYWORDS.test(before)) {
          const s = i;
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
          blank(s, i);
          regexEnds.add(i);
          lastSig = 'regex';
          continue;
        }
      }
      if (inExpr) {
        if (c === '{') depth++;
        else if (c === '}') { if (depth === 0) return; depth--; }
      }
      lastSig = c;
      i++;
    }
  }
  code(false);
  return { masked: out.join(''), regexEnds };
}

const lineOf = (text, pos) => text.slice(0, pos).split('\n').length;
const REGEX_NAMES = /^(re|regex|regexp|rx)$/i;

/** Counts of one source: { prepare, exec, transaction, excluded: [{ line, reason, receiver }] }. */
function scanSource(src) {
  const { masked, regexEnds } = mask(src);
  const res = { prepare: 0, exec: 0, transaction: 0, excluded: [] };
  const call = /(?:\?\.|\.)\s*(prepare|exec|transaction)\s*\(/g;
  let m;
  while ((m = call.exec(masked))) {
    const kind = m[1];
    if (kind === 'exec') {
      // walk back over whitespace in the ORIGINAL text: a masked regex literal is blanks and must not be trimmed away
      let p = m.index;
      while (p > 0 && /\s/.test(src[p - 1])) p--;
      if (regexEnds.has(p)) { res.excluded.push({ line: lineOf(masked, m.index), reason: 'regex literal', receiver: src.slice(0, p).split('\n').pop().trim().slice(-40) }); continue; }
      const name = /([A-Za-z_$][\w$]*)$/.exec(masked.slice(0, p));
      if (name && REGEX_NAMES.test(name[1])) { res.excluded.push({ line: lineOf(masked, m.index), reason: 'regex-named receiver', receiver: name[1] }); continue; }
      if (name && new RegExp('\\b(?:const|let|var)\\s+' + name[1].replace(/\$/g, '\\$') + '\\s*(?::[^=;\\n]+)?=\\s*/(?![/*])').test(src)) { res.excluded.push({ line: lineOf(masked, m.index), reason: 'receiver declared as a regex literal', receiver: name[1] }); continue; }
    }
    res[kind]++;
  }
  const def = /\btransaction\s*:\s*(?:async\s*)?(?:\(|function\b)/g;
  while (def.exec(masked)) res.transaction++;
  return res;
}

/** { '<relative path>': { prepare, exec, transaction, excluded } } for every production file (sql-scan.js productionFiles()). */
function scanProduction(root = ROOT) {
  const out = {};
  for (const f of productionFiles(root)) out[path.relative(root, f)] = scanSource(fs.readFileSync(f, 'utf8'));
  return out;
}

module.exports = { mask, scanSource, scanProduction };
