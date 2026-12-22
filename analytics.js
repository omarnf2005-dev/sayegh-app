'use strict';
// M1.4.1: analytics.js moved to lib/domain/analytics.ts without a change of logic; this one-line shim keeps the 412, golden/ and test-pg/
// on the old path. Production requires lib/domain/analytics.ts directly (test-pg/domain-ts.test.js).
module.exports = require('./lib/domain/analytics.ts');
