'use strict';
// M1.6.9 (docs/migration-plan.md «M1.6: PR plan»): routes.js غلاف. register() في lib/api/router.ts، وpublicHandler في lib/api/public.ts
// (M1.6.7)، والأرشفة في lib/domain/archive.ts (M1.4.8)، فيبقى require('./routes') كما كان لـ server.js والاختبارات. وlib/api/router.ts
// يستورد الوحدات بالترتيب الذي كان هذا الملف يحمّلها به، فترتيب التحميل كما كان.
const { register } = require('./lib/api/router.ts');
const { publicHandler } = require('./lib/api/public.ts');
const { archiveMonths, listArchives, readArchive } = require('./lib/domain/archive.ts');

module.exports = { register, publicHandler, archiveMonths, listArchives, readArchive };
