'use strict';
// M1.4.9 (docs/migration-plan.md, M1.4): admin.js moved to lib/domain/admin.ts. This one-line shim keeps require('./admin') working for the
// 412 tests, test-pg/ and e2e/ unchanged; production code (server.js, bin/admin-create.js) imports lib/domain/admin.ts directly.
module.exports = require('./lib/domain/admin.ts');
