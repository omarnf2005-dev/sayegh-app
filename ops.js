'use strict';
// M1.4.5 (docs/migration-plan.md, M1.4): ops.js moved to lib/domain/ops.ts. This one-line shim keeps require('./ops') working for the 412 tests
// and test-pg/ unchanged; production code imports lib/domain/ops.ts directly.
module.exports = require('./lib/domain/ops.ts');
