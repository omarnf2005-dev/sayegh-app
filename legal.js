'use strict';
// M1.4.3: legal.js moved to lib/domain/legal.ts without a change of logic; this one-line shim keeps the 412 and test-pg/ on the old
// path. Production requires lib/domain/legal.ts directly (test-pg/domain-ts.test.js).
module.exports = require('./lib/domain/legal.ts');
