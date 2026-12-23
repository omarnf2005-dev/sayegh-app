'use strict';
// M1.4.4: ext.js moved to lib/domain/ext.ts without a change of logic; this one-line shim keeps the 412 and test-pg/ on the old path.
// Production (lib/domain/ops.ts, M1.4.5) imports lib/domain/ext.ts directly and calls its default export (test-pg/domain-ts.test.js).
module.exports = require('./lib/domain/ext.ts');
