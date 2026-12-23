'use strict';
// M1.4.9 (docs/migration-plan.md, M1.4): admin.js moved to lib/domain/admin.ts. This shim keeps require('./admin') working for the
// 412 tests, test-pg/ and e2e/ unchanged; production code (server.js, bin/admin-create.js) imports lib/domain/admin.ts directly.
// M1.6.8: the /admin/api handler moved to lib/api/admin.ts, which imports lib/domain/admin.ts and not the reverse (no import cycle). The
// shim keeps its export surface exactly as before: the same five names, handler taken from lib/api/admin.ts.
const D = require('./lib/domain/admin.ts');
module.exports = { AdminError: D.AdminError, createAdmin: D.createAdmin, handler: require('./lib/api/admin.ts').handler, makeToken: D.makeToken, readToken: D.readToken };
