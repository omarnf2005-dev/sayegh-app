'use strict';
// M1.4.6 (docs/migration-plan.md, M1.4): prices.js moved to lib/domain/prices.ts. This one-line shim keeps require('./prices') working for
// the 412 tests, golden/ and test-pg/ unchanged; production code imports lib/domain/prices.ts directly.
module.exports = require('./lib/domain/prices.ts');
