'use strict';
// M1.4.2: billing.js moved to lib/domain/billing.ts without a change of logic; this one-line shim keeps the 412, e2e/ and test-pg/ on
// the old path. Production requires lib/domain/billing.ts directly (test-pg/domain-ts.test.js).
module.exports = require('./lib/domain/billing.ts');
