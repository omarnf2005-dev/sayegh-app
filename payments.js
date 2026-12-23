'use strict';
// M1.4.7 (docs/migration-plan.md, M1.4): payments.js moved to lib/domain/payments.ts. This one-line shim keeps require('./payments') working
// for the 412 tests and test-pg/ unchanged; production code imports lib/domain/payments.ts directly.
module.exports = require('./lib/domain/payments.ts');
