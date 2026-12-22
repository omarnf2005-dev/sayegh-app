'use strict';
// TEST-ONLY (M1.2b batch 4, PR 4.3): records which production call sites send a statement that touches store data while no store
// context is set ((س6) in docs/migration-plan.md «الدفعة 4: PR plan»). Used by test-pg/context-audit/preload.cjs over the 412 of
// `npm test` on SQLite. A DbClient wrapper over the real SQLite client: it changes nothing in the statements, their order or their
// results; it only looks. A statement is reported when storeTablesOf(sql) is not empty, currentStore() is undefined at the call,
// and the caller (callerSite, this file's own frames left out) is a production file. Never imported by production code.
const { currentStore, storeTablesOf } = require('../../lib/db/store-context.ts');
const { callerSite } = require('../lib/caller-site.cjs');
const { crossSite } = require('../../lib/db/cross-store.ts');

const OWN = '/test-pg/context-audit/';
const siteNow = () => callerSite(new Error().stack.split('\n').filter((l) => !l.includes(OWN)).join('\n'));

function createRecorder({ onContextFree, siteOf = siteNow }) {
  const look = (sql) => {
    // PR 4.8: a statement inside cross() (lib/db/cross-store.ts) is a registered cross-store path, not a site without context
    if (currentStore() !== undefined || crossSite() !== undefined || storeTablesOf(sql).length === 0) return;
    const site = siteOf();
    if (site.kind === 'production') onContextFree(site.file, site.line, sql);
    else if (site.kind === 'unknown') onContextFree('?', 0, sql);
  };
  const wrapScope = (t) => Object.assign(Object.create(t), {
    query: (s, p) => { look(s); return t.query(s, p); },
    one: (s, p) => { look(s); return t.one(s, p); },
    all: (s, p) => { look(s); return t.all(s, p); },
    run: (s, p) => { look(s); return t.run(s, p); },
    tx: (fn) => t.tx((inner) => fn(wrapScope(inner))),
  });
  return (client) => Object.assign(Object.create(client), {
    query: (s, p) => { look(s); return client.query(s, p); },
    one: (s, p) => { look(s); return client.one(s, p); },
    all: (s, p) => { look(s); return client.all(s, p); },
    run: (s, p) => { look(s); return client.run(s, p); },
    tx: (fn) => client.tx((t) => fn(wrapScope(t))),
  });
}

module.exports = { createRecorder };
