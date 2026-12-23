# CLAUDE.md

## وصف المشروع
"ذَهَب" — نظام SaaS عربي (RTL) يدير محلات الصياغة والمجوهرات في العراق (مخزون بالوزن والعيار والمنشأ، تسعير طبقي، POS، محرك امتثال شرعي، ورشة، موردون، تحليلات).
الهدف: إضافة طبقة اشتراكات وفوترة يشغّلها مالك المنصة الذي يبيع الخدمة لمحلات الصياغة.

## التقنيات وهيكل المشروع
- **الخادم:** Node 22.23.5 (مثبّت في `.nvmrc` وفي `engines` بالمدى `>=22.23.5 <23`) مع `node:sqlite`. لا اعتماديات وقت تشغيل جديدة، باستثناء تحويل Next.js/React/Tailwind المحدد في `docs/migration-plan.md`، و`postgres` (Postgres.js) المعتمد بقرار المالك (انظر القاعدة 7 أدناه).
- **الواجهة:** JavaScript عادي (بدون إطار عمل) حتى يكتمل التحويل، عربية RTL، تُجمَّع في صفحة واحدة، وتعمل Offline-first عبر outbox محلي. تُعاد كتابتها تدريجياً صفحة بصفحة وفق `docs/migration-plan.md`.
- **الاختبارات:** `node --test` لملفات `test*.js` في الجذر (18 ملفاً)، و`golden/` للقطات الذهبية، و jsdom لاختبارات الواجهة في `e2e/`.
- **التبعيات للتطوير (devDependencies):** الموجود الآن `jsdom` و`typescript@6.0.3` و`@types/node@22.20.7` (إصدارات مثبّتة بالضبط). `@types/react` غير مُضاف بعد (مؤجّل إلى M2.3/M3). المسموح إضافته: أدوات Next.js المحددة في `docs/migration-plan.md` بعد بدء التحويل. لا تُضف أي devDependency خارج هذه القائمة.
- **ملفات `.ts`:** في `lib/` فقط: `lib/db/*` (واجهة DbClient والمحوّلان وسياق المتجر والقفل والمسارات العابرة والترحيلات) و`lib/domain/engine.ts` (M1.3.1) و`lib/domain/analytics.ts` (M1.4.1) و`lib/domain/billing.ts` (M1.4.2) و`lib/domain/legal.ts` (M1.4.3) و`lib/domain/ext.ts` (M1.4.4) و`lib/domain/ops.ts` (M1.4.5) و`lib/domain/prices.ts` (M1.4.6) و`lib/domain/payments.ts` (M1.4.7). `lib/package.json` يضبط `"type": "module"`. يستوردها الإنتاج (CommonJS) بـ `require` لوحدة ESM، وهذا يحتاج Node 22.12 أو أحدث بلا علم تجريبي (`.nvmrc` و`engines` و`deploy/Dockerfile` على 22.23.5، وCI على أحدث 22). تُشغَّل بالتجريد الأصلي للأنواع في Node، وتُستورد بامتداد `.ts` صراحةً؛ التفاصيل في البند 13 من `docs/migration-plan.md`.

### الملفات الرئيسية
- `server.js` — الموجّه، المصادقة، JWT/scrypt، TOTP، الملفات الثابتة.
- `routes.js` — مسارات HTTP.
- `lib/domain/ops.ts` و `lib/domain/ext.ts` — معالجات عمليات idempotent تُطبَّق من outbox غير متصل. `ext.ts` يحوي `settings.set` (إعدادات المتجر، بما فيها `aml_enforce`)؛ نُقل من `ext.js` في M1.4.4 بلا تغيير منطق، و`ext.js` غلاف من سطر، و`ops.ts` يستدعي صادره الافتراضي. و`ops.ts` نُقل من `ops.js` في M1.4.5 بلا تغيير منطق، و`ops.js` غلاف من سطر للاختبارات، والإنتاج يستورد `.ts`؛ واستيراد `billing` داخل `applyOp` يبقى كسولاً عبر `createRequire`.
- `db.js` — SCHEMA وترحيلات إضافية عبر `addCols`، ومشغّلات (triggers) للسجلات append-only.
- `lib/domain/engine.ts` — محرك الامتثال الشرعي والتسعير، و`checkAml` (M1.3.1: نُقل من `engine.js` بلا تغيير منطق، بلا `import` ولا وقت ولا قاعدة بيانات؛ يستورده الإنتاج مباشرة). و`engine.js` غلاف من سطر يعيد تصديره للاختبارات الـ 412 و`golden/` بلا تعديل، ويثبت الشكل حارس `test-pg/engine-ts.test.js`.
- `lib/domain/analytics.ts` — التحليلات (M1.4.1: نُقل من `analytics.js` بلا تغيير منطق؛ و`analytics.js` غلاف من سطر للاختبارات و`golden/`، والإنتاج يستورد `.ts`). ويثبت الشكل حارس `test-pg/domain-ts.test.js` وجدوله `test-pg/fixtures/domain-exports.json`.
- `lib/domain/legal.ts` — المستندات القانونية وموافقة المتاجر (M1.4.3: نُقل من `legal.js` بلا تغيير منطق ولا حذف سطر؛ و`legal.js` غلاف من سطر للاختبارات).
- `lib/domain/prices.ts`، `google.js` — الأسعار (مصدر IQWealth التلقائي؛ نُقل من `prices.js` في M1.4.6 بلا تغيير منطق، و`prices.js` غلاف من سطر للاختبارات و`golden/`، والإنتاج يستورد `.ts`)، التكامل مع Google.
- `users.js` — منطق المستخدمين والمتاجر بلا HTTP (M0.4): التسجيل والدخول والقفل والجلسات والأدوار وTOTP (اختباراته `test12.js`).
- `lib/domain/billing.ts` — الفوترة والاشتراكات (M1.4.2: نُقل من `billing.js` بلا تغيير منطق ولا حذف سطر؛ و`billing.js` غلاف من سطر للاختبارات، والإنتاج يستورد `.ts`).
- `lib/domain/payments.ts`، `admin.js` — المدفوعات ولوحة الإدارة (طبقة الاشتراكات). `payments.ts` نُقل من `payments.js` في M1.4.7 بلا تغيير منطق، و`payments.js` غلاف من سطر للاختبارات، والإنتاج يستورد `.ts`؛ واستيراد `ops` الكسول يبقى كسولاً عبر `createRequire`.
- `validate.js` — دوال التحقق من المدخلات (M1.2b-H1، القاعدة R): `isAbsent` و`optInt` و`strictNum`. المدخل الغائب (`undefined` أو `null` أو `''`) يُبقي الافتراضي، والحاضر وغير `Number.isSafeInteger` يُرفض (القرار 36: لا تقريب أبداً). تستورده `server.js` و`routes.js` و`lib/domain/ops.ts` و`lib/domain/payments.ts` و`admin.js`.
- `public/` — `shell.html`، `core.js`، `mods1-4.js`، `boot.js`، `admin.html`، `sw.js`، `manifest.webmanifest`.
- `test.js` … `test18.js` (ومنها `test14.js` و`test15.js` و`test16.js` و`test17.js` و`test18.js`) — اختبارات الخادم (التفصيل في قسم «ملفات الاختبار»).
- `golden/` — اللقطات الذهبية لـ `engine` و`analytics` و`prices` (M0.3).
- `test-pg/` — اختبارات PostgreSQL (`pg.test.js` و`errors.test.js` و`migrate-hardening.test.js` و`pg-adapter-translate.test.js` و`pg-adapter-scan.test.js` و`pg-adapter.test.js` و`bridge-rewrite.test.js` و`bridge-scan.test.js` و`bridge-preload.test.js` و`bridge.test.js` و`parity.test.js` و`collation.test.js` و`run-on-pg-verdict.test.js` و`order-by-guard.test.js` و`store-scope-guard.test.js` و`store-scope-sqlite.test.js` و`prepare-ratchet.test.js` و`admin-audit-await.test.js` و`users-atomicity.test.js` و`prices-atomicity.test.js` و`store-lock.test.js` و`store-lock-ratchet.test.js` و`ops-lock.test.js` و`ext-lock.test.js` و`billing-lock.test.js` و`payments-lock.test.js` و`receipts.test.js` و`users-lock.test.js` و`prices-lock.test.js` و`routes-lock.test.js` و`server-lock.test.js` و`admin-lock.test.js` و`lock-close.test.js` و`invoice-lines.test.js` و`op-id.test.js` و`store-context.test.js` و`store-context-ratchet.test.js` و`context-server.test.js` و`context-routes.test.js` و`context-cross-sqlite.test.js` و`context-cross-pg.test.js` و`context-billing-admin.test.js` و`roles-rls.test.js` و`definer.test.js` و`bridge-roles.test.js` و`cross-store-matrix.test.js` و`engine-ts.test.js` و`domain-ts.test.js` و`hold-status.test.js` و`legal-acceptance.test.js` و`ext-rules.test.js` و`ops-rules.test.js` و`prices-stale.test.js` و`payments-rules.test.js`، مع المساعدين `lib/sql-scan.js` و`lib/ops-pg.js` و`lib/store-scope-scan.js` و`lib/raw-call-scan.js` و`lib/caller-site.cjs` (ويعدّ `lib/domain/` إنتاجاً و`lib/db/` بنية، M1.4.0) و`lib/domain-exports.cjs` مع `fixtures/domain-exports.json` (جدول صادرات الوحدات التسع قبل نقلها، M1.4.0) و`lock-audit/` (مسجِّل حارس قفل المتجر) و`context-audit/` (مسجِّل حارس سياق المتجر)؛ 454 اختباراً): **منفصلة عن الـ 412 في `npm test`**، وتحتاج `DATABASE_URL` لقاعدة PostgreSQL 16، وتُشغَّل بـ `npm run test:pg`.
- `test-pg/bridge/` و`test-pg/preload.cjs` و`test-pg/run-on-pg.mjs` و`test-pg/skip-list.json` — **الجسر المتزامن للاختبارات فقط** (M1.2b الدفعة 2، PR E، القرار 36): يشغّل الـ 412 **بلا تعديل** على PostgreSQL عبر `npm run test:on-pg`؛ خطّاف `--require` يستبدل `node:sqlite` (خيط عامل + `Atomics.wait` فوق محوّل PostgreSQL، اتصال لكل مقبض بحد 12 لكل عملية، و`lock_timeout`/`statement_timeout`) ويعلّم 23 اختباراً في `skip-list.json` كمتخطّاة. **منذ PR 4.9** تجري عبارات الإنتاج بدور `dhahab_app` تحت RLS بسياق متجرها (`app.store_id`)، والمسارات العابرة بدور `dhahab_definer`، وعبارات الاختبارات نفسها وأعمال إقلاع `db.js` بدور المالك (`test-pg/bridge/who.cjs`)، ويرفض الحكم تشغيلاً لم تجرِ فيه أي عبارة بدور `dhahab_app` أو أي عبارة بدور `dhahab_definer`. النتيجة المتوقعة: 412 = 389 ناجح + 23 متخطّى + 0 فاشل. الحكم على التشغيل (ملخّص TAP، وقائمة التخطّي، والمقابض، ورمز الخروج) في `test-pg/bridge/verdict.cjs` النقي، ومختبَر بـ `test-pg/run-on-pg-verdict.test.js` (PR G). لا يعمل إلا مع `DHAHAB_TEST_ON_PG=1`، ولا يستورده الإنتاج أبداً.
- `test-pg/parity.test.js` — **تكافؤ SQLite/PostgreSQL** (M1.2b الدفعة 2، PR F): أعمدة نتيجة كل عبارة إنتاج على القاعدتين (لا `seq` زائد؛ الفرق المقبول الوحيد `SELECT 1` بلا اسم)، وحارس `NULLS FIRST/LAST` لكل `ORDER BY` على عمود قابل لـ NULL، وتثبيت رفض الكسر في عمود BIGINT بـ 22P02 (بلا تقريب، القرار 36(8)). جداول التدقيق في `docs/migration-plan.md` («تدقيق PR F»).
- `lib/db/migrate.ts` و`lib/db/migrations/` — مشغّل الترحيلات (ملفات مرقّمة، `schema_migrations` بـ checksum، معاملة لكل ترحيل، ويرفض منذ PR 4.9 دوراً لا يملك الجداول ولا ينتمي إلى `dhahab_migrator` بـ `assertRunner`) و`0001_baseline.sql` (M1.2b الدفعة 1) و`0002_roles_rls.sql` (الدفعة 4 PR 4.7: الأدوار `dhahab_app` و`dhahab_migrator` و`dhahab_definer` بلا دخول ولا `BYPASSRLS`، والصلاحيات وسحبها من `anon` و`authenticated`، وRLS بـ ENABLE وFORCE على الجداول الـ 35 لمتجر بسياسة `app.store_id`، وخمسة فهارس تبدأ بـ `store_id`، ومشغّلا append-only على `invoice_lines`، ويضيف `db.js` الفهارس والمشغّلين إلى SQLite) و`0003_definer.sql` (PR 4.8a: دوال `SECURITY DEFINER` لمسارات الدخول والبوابات والمهام، يملكها `dhahab_definer` وينفّذها `dhahab_app` وحده) و`0004_definer_platform.sql` (PR 4.8b: 22 دالة للوحة المنصة والمدفوعات والفوترة منها `dhahab_bootstrap_partners` الوحيدة التي تكتب، وينفّذها `dhahab_migrator` وحده للمتاجر الأقدم من لحظة الترحيل، وحذف `dhahab_session_user`، وأقل صلاحية لجداول المنصة وجداول append-only). لا يستوردها الإنتاج بعد.
- `lib/db/cross-store.ts` — المسارات العابرة للمتاجر (PR 4.8): `cross()` تستدعي دالة DEFINER على PostgreSQL والعبارة نفسها على SQLite، وترفض داخل سياق متجر أو معاملته المقفلة (إلا `IN_STORE_OK`) أو لاسم خارج السجلّ `CROSS_FUNCTIONS`؛ و`scopedOrCross()` للقراءات التي يشترك فيها طلب متجر ولوحة المنصة، و`crossDo()` لـ `bootstrap`، و`sqliteOnlyCross()` لعقد `resolveSession` بلا `st` على SQLite وحدها.
- `lib/db/adapters/postgres.ts` — محوّل PostgreSQL لواجهة `DbClient` (M1.2b الدفعة 2، PR D، القرار 36): ترجمة `?` و`rowid` و`user`→`actor` للتدقيق، ومحلّلات الأعداد بحارس 2^53. **غير موصول بالإنتاج**؛ تستورده اختبارات `test-pg/` فقط.
- `lib/db/store-context.ts` — سياق المتجر (الدفعة 4، PR 4.3): `withStore` و`currentStore` فوق `AsyncLocalStorage` (يضبطه `server.js` لكل طلب مصادَق منذ PR 4.4)؛ محوّل PostgreSQL يضبط `app.store_id` محلياً للمعاملة، ويرمي «سياق المتجر مفقود» (`STORE_CONTEXT_MISSING`) قبل إرسال عبارة على جدول متجر بلا سياق، **بلا استثناء** منذ PR 4.10 (حُذفت القائمة المغلقة `store-context-allow.json` والتقاط المكدّس؛ الاختبار الذي يرسل بيانات متجر بلا سياق يفتح عميله بخيار المحوّل `{ allowContextFree: true }`، ولا يمرّره الإنتاج أبداً، ويفحص ذلك `test-pg/store-context.test.js`)؛ و`withStoreTx` و`lockStore` يضبطان السياق. وحارس `test-pg/store-context-ratchet.test.js` يشغّل الـ 412 على SQLite ويرفض أي موضع إنتاج بلا سياق (`callerSite` الخاص بالاختبارات في `test-pg/lib/caller-site.cjs`).
- `lib/db/store-lock.ts` — قفل الكتابة لكل متجر (القرار 23، M1.2b-3b PR 2): `lockStore(tx, store)` (أول عبارة في المعاملة: `SELECT id FROM stores WHERE id=? FOR NO KEY UPDATE` على PostgreSQL، وبلا `FOR` على SQLite) و`withStoreTx(db, store, parent, fn)` (يقفل بلا `parent`، ومع `parent` نقطة حفظ بشرط أن يكون قد قفل المتجر نفسه، وإلا يرمي)، و`lockRows(tx, sql, params)` لقفل صفوف المنصة (` FOR UPDATE` على PostgreSQL وحده، 3b PR 11). ولكل عميل خاصية `dialect`. ومنفذا اختبار في `lib/db/client-of.ts` لا يستدعيهما الإنتاج: `bindClient` و`wrapNewClients`. حارس `test-pg/store-lock-ratchet.test.js` يشغّل الـ 412 ويرفض أي موضع كتابة غير مقفل خارج القائمة المغلقة للقاعدة L8 (ختم `keyAuth`، و`createStore`، و`bootstrap`؛ موضع واحد لكلٍّ، منذ 3b PR 12). ودوال كتابة `billing.js` ترفض `tx` لم تقفل متجرها.
- `e2e/` — اختبارات الواجهة (`smoke*.js`، `keep.js`، `run.sh`): **عشرة ملفات** يطبع كل منها سطر `OK` (`smoke` و`keep` و`smoke2` إلى `smoke9`)؛ `smoke9.js` (M1.2b-H1b) يثبت أن الواجهة تحذف `from`/`to` من طلب `/invoices` و`/reports/large` عند تاريخ فارغ بدل إرسال `NaN`.
- `bench/rls-cost.mjs` — قياس PERF-5 لكلفة RLS ولفّ العبارة الجذرية (الدفعة 4 PR 4.10)، خارج `npm test` و`test:pg`، يُشغَّل يدوياً بـ `DATABASE_URL`؛ نتائجه المحلية في `docs/migration-plan.md` («PR 4.10 كما نُفّذ»).
- `deploy/` — `Dockerfile`، `docker-compose.yml`، `Caddyfile`.
- `docs/prompts/` — وثائق المراحل (`_shared-context.md` وملفات `phase-N.md`).
- `docs/migration-plan.md` — خطة تحويل المشروع إلى Next.js.
- `docs/user-guide.md`، `README.md`، `.env.example`.

## أوامر التشغيل والاختبار
```bash
npm start        # تشغيل الخادم
npm test         # الاختبارات كاملة: 412 اختباراً (يجب أن تنجح جميعها)
npm run e2e      # اختبارات الواجهة (jsdom) عبر e2e/run.sh (عشرة أسطر OK)
npm run test:pg   # اختبارات PostgreSQL في test-pg/ (تحتاج DATABASE_URL؛ منفصلة عن الـ 412 ولا تغيّر عددها)
npm run test:on-pg  # الـ 412 بلا تعديل على PostgreSQL عبر الجسر بدور التطبيق تحت RLS (تحتاج DATABASE_URL؛ 389 ناجح + 23 متخطّى؛ وظيفة CI test-on-pg بوابة تفشل عند فشل التشغيل، PR G، وبدور التطبيق منذ PR 4.9)
npm run typecheck  # tsc -p tsconfig.json: يفحص فقط الملفات المعلَّمة بـ // @ts-check (checkJs معطّل عموماً)
```
- `npm test` = **412 اختباراً** (375 + 37 في `test18.js`). أي تغيير في هذا العدد يجب أن يُفسَّر في **رسالة الـ commit**: العدد قبل وبعد، والملف المتأثر، وسبب الإضافة أو الحذف. نقل ملف لا يحذف اختباراً، وحذف اختبار يحتاج قراراً صريحاً من المالك.
- قاعدة من الوثيقة المرجعية: يجب تشغيل الاختبارات **كاملةً** (الخادم والواجهة) قبل إعلان الاكتمال.

### ملفات الاختبار
| الملف | عدد | ما يغطيه |
|---|---|---|
| `test.js` | 37 | الاختبارات الأساسية: التسعير، البيع والفواتير، الكسر والاستبدال، الـ idempotency والمزامنة، الصلاحيات، AML، الأمانات والورشة، التدقيق، الإعدادات، النسخ الاحتياطي. (زاد من 30 بإصلاحات AML). **تعديل واحد معتمد من المالك (PR #89):** اختبار «الأسعار بوقت العملية: بيع أوفلاين يُسعَّر بسعر لحظة البيع لا بسعر اليوم» كان يعتمد على الزمن المنقضي منذ خطّاف `before` (يفشل إن بدأ بعد 1.0 إلى 1.5 ثانية منه)؛ صارت أوقاته كلها فروقاً ثابتة من طابع زمني واحد داخله، بالاسم نفسه والعدد نفسه (375) وقائمة التخطّي نفسها (23). |
| `test2.js` | 30 | بيانات تاريخية اصطناعية للتحليلات (14)، + **12 اختبار توصيف لمعالجات `ops.js` قبل M1.2.11-H1** (`item.stamp`، اختيار الفرع، ربط `cust_id`، حارس `origin.set`، نص تدقيق `wage.set`، لقطة `scrap.buy`، لقطات القطع في تغذية التغييرات (ops.js وext.js)، ثلاثة اختبارات لسلسلة التدقيق، وإعادة تشغيل العملية). زيادة معتمدة من المالك (2026-12-11): 348 ← 360. ثم **4 اختبارات توصيف لحراس `ext.js` قبل M1.2.11-H2** (منشأ `workorder.receive` و`po.create`، فرع `item.transfer`، ربط `cust_id` في `wa.queue`)، زيادة معتمدة من المالك (2026-12-11): 360 ← 364 |
| `test3.js` | 10 | مصدر الأسعار التلقائي IQWealth بخادم وهمي |
| `test4.js` | 6 | تسجيل الحسابات والدخول وGoogle |
| `test5.js` | 18 | المرحلة 0: محرك الاشتراكات والباقات والفرض في الخادم (15)، + **3 اختبارات توصيف لمسارات النتيجة المستعملة في `billing.js` قبل M1.2.11-H3** (لقطات before/after لكل انتقال اشتراك، وسعر `price_snapshot` في `applyUpgrade`، وحارس `NO_PRICE` في `scheduleChange`). زيادة معتمدة من المالك (2026-12-11): 364 ← 373 (مع 6 في `test6.js`) |
| `test6.js` | 21 | المرحلة 1: لوحة مالك المنصة والمصادقة والأدوار والمستندات القانونية (15)، + **6 اختبارات توصيف لمسارات النتيجة المستعملة في `admin.js` قبل M1.2.11-H3** (حالة «منتهٍ» في قائمة المشتركين، وعدم تكرار إصدار السعر، وتفاصيل المشترك، وتمديد المشترك وحد الدعم، و`before` في تدقيق المنصة، و`store.usage` في تفاصيل الدفعة). جزء من الزيادة المعتمدة 364 ← 373 |
| `test7.js` | 14 | المرحلة 2: المدفوعات اليدوية والإيصالات والاسترداد. (زاد من 13 باختبار توصيف `store_name` في لقطة الإيصال، قبل M1.2.11-H). **تعديل واحد (قرار المدير الفني بتفويض المالك 2026-12-22):** فحص «audit stores a masked hint only» في «طرق الاستلام» يقرأ `target` و`before` و`after` و`reason` من `platform_audit` بدل الصف كاملاً، لأن «4111» كان يظهر صدفةً في `admin_id` أو `t`؛ الاسم والعدد كما هما. **وتعديل ثانٍ (قرار المنسّق بعد M1.4.7، PR #152):** كل خادم اختبار يُسجَّل في قائمة يغلقها خطّاف `after` في نهاية الملف، فيفشل الملف بوضوح حين يفشل تأكيد قبل `h.close()` بدل أن تبقى العملية معلّقة بخادم مفتوح؛ لا تغيير في أي اختبار ولا في العدد |
| `test8.js` | 94 | **M0.2 — اختبارات العقود** لمسارات `server.js` و`routes.js`: الطريقة، من يُسمح له ومن يُرفض (403)، شكل الاستجابة، وأخطاء مختارة |
| `test9.js` | 81 | **M0.2 — اختبارات العقود** لواجهة `/admin/api`، و`/api/v1`، وإشعار POS، وبوابتي الزبون والورشة، والوثيقة القانونية العامة |
| `test10.js` | 3 | **M0.3 — الاختبارات الذهبية**: نقطة الدخول لـ `golden/` (انظر القسم التالي) |
| `test11.js` | 18 | **قاعدة AML عند الحد (`aml_enforce`)**: الافتراضي معطّل، التفعيل للمالك فقط، التدقيق، الوسم بـ `aml_flag` |
| `test12.js` | 13 | **M0.4 — وحدة `users.js` بلا HTTP**: التسجيل والدخول والقفل والجلسات والأدوار وTOTP، مع الحدود |
| `test13.js` | 13 | **M1.2.1 — واجهة DbClient ومحوّل SQLite**: الأشكال، commit/rollback، المتداخلة عبر SAVEPOINT، التزامن (معاملتان لا تتداخلان)، رفض الاستدعاء الجذري داخل tx، الخطأ الأصلي، قاعدة `db.js` الحقيقية، وملف على القرص |
| `test14.js` | 5 | **`bin/admin-create.js`**: إنشاء مدير بدور owner من الطرفية، رفض كلمتين غير متطابقتين، رفض اسم مكرر، حدّ كلمة المرور (9 مرفوضة، 10 مقبولة)، والفشل بلا TTY دون لمس القاعدة |
| `test15.js` | 4 | **دخول مدير المنصة**: اسم غير موجود وكلمة مرور خاطئة ورمز خاطئ بالحالة والرمز والجسم نفسها، وصف `admin.login_failed` واحد لكل محاولة فاشلة بالاسم فقط، بلا كلمة مرور ولا رمز ولا سر في الصف، والدخول الناجح لا يكتبه |
| `test16.js` | 6 | **M1.2.4 — سباق التزامن في `prices.js`**: جلبان متوازيان، تعديل يدوي أثناء الجلب، اعتماد المعلّق، `testConnection` مع `syncStore`، تحويل المصدر، تغيير المفتاح. **تعديل واحد معتمد (موافقة المالك الصريحة 2026-12-21، PR #97):** الاختبارات 1 و2 و4 و5 و6 تنتظر حتى يُرسَل الجلب فعلاً (`until`) بدل افتراض أن `syncStore` يحجز الحصة ويُرسل الطلب بشكل متزامن؛ الـ assertions والأسماء كما هي، والعدد 6 |
| `test17.js` | 2 | **M1.2.11e — توصيف التشغيل**: `node server.js` يُقلع بقاعدة مؤقتة ويقرأ عبر HTTP، و`open()` ترفض عند فشل `bootstrap` |
| `test18.js` | 37 | **M1.2b الدفعة 3a — التحقق من المدخلات (M1.2b-H1 ثم M1.2b-H1b)**: (27 من M1.2b-H1) لكل صف من N1 إلى N27 (عدا N4 وN7) اختبار رفض بالحالة والرسالة الحرفية واختبار أن القيمة العادية ما زالت تعمل: `since` و`from`/`to`/`limit` في `/audit` و`days` و`date` وعملية `op.t` (رفض كنتيجة عادية بلا عملية سامّة وبوقت خادم في سجل الرفض) و`seq` و`wage_overrides` والأرقام المالية غير الآمنة (2^53) و`po.receive` الضخم و`sort` و`until` و`paid_at` و`interval`/`override_h`. (10 من M1.2b-H1b) N4 وN7 (`from`/`to` في `/invoices` و`/reports/large`، مع الغائب والفارغ يُبقيان الافتراضي)، وسقف `Number.isSafeInteger` على الإجماليات المحسوبة: إجمالي فاتورة `sale` (مع الحد بالضبط 2^53−1)، و`workorder.receive` (`total_cost`)، و`po.receive` بقطعتين الأولى سليمة والثانية ضخمة (لا تُدرج أي منهما: تراجع المعاملة المتداخلة)، و`billing.extend` للتجربة وللمدفوع (`until + أيام السماح`)، و`billing.activate` المبكر (`NaN` خارج مدى `Date`)، وعرض سعر الترقية/طلب الدفع (فرق السعر × الأيام المتبقية)، وترتيب `applyOp` (`FORBIDDEN` قبل «وقت العملية غير صالح»، وهو قبل `guardOp`). زيادة معتمدة من المالك: 375 ← 402 (M1.2b-H1، حتى 40) ثم 402 ← 412 (M1.2b-H1b، حتى 12 اختباراً جديداً) |

### الاختبارات الذهبية (`golden/`) — M0.3
- تسجّل مخرجات `engine.js` و`analytics.js` و`prices.js` على مدخلات ثابتة (وحدود وقيم شاذة)، وتقارنها بـ `golden/fixtures/*.json`.
- `npm test` يشغّلها **بالمقارنة فقط**. لا تكتب أي ملف افتراضياً.
- كل حالة تحمل `inputHash`؛ إن تغيّرت المدخلات يظهر `INPUT DRIFT` بدل مقارنة المخرجات.
- **إجراء تحديث اللقطات (صريح فقط):**
```bash
UPDATE_GOLDEN=1 node --disable-warning=ExperimentalWarning --test test10.js
git diff golden/fixtures/   # راجع كل فرق قبل الـ commit
```
- أي فرق في `golden/fixtures/` يعني أن سلوكاً تغيّر. لا تحدّث اللقطة لإخفاء فشل قبل فهم سببه.
- تفاصيل الملفات: `golden/README.md`.

## مفتاح AML لكل متجر (`aml_enforce`)
- **الافتراضي: معطّل** (عمود `stores.aml_enforce` بقيمة `DEFAULT 0` في `db.js`).
- **التفعيل والتعطيل للمالك فقط**، وكل تغيير يُسجَّل في سجل التدقيق.
- **`checkAml` تبقى دالة نقيّة** (`engine.js`): لا تقرأ قاعدة البيانات، والمستدعي يمرّر `enforce` صراحةً.
- **عند التعطيل** لا تُرفض أي عملية بسبب الحد أو هوية الزبون؛ تُوسَم الفاتورة بـ `aml_flag` ويُسجَّل تنبيه في التدقيق.
- **عند التفعيل** تُرفض العملية فوق الحد دون هوية الزبون.
- **فشل مغلق:** حد أو سعر صرف غير صالح، أو مجموع بيع غير منتهٍ (NaN/Infinity)، يُرفض عند التفعيل. وعند التعطيل لا يُرفض شيء ويبقى الوسم.

## القرارات المعمارية (من `docs/prompts/_shared-context.md`)
1. **لا إعادة كتابة**: توسيع النظام القائم فقط. **استثناء واحد:** تحويل المشروع إلى Next.js (App Router) + React + TypeScript (strict) + Tailwind وفق `docs/migration-plan.md`، بشرط بقاء الاختبارات كاملةً (412 حالياً) ناجحة وشاهدة على ثبات السلوك.
2. **الأسعار وحدود الفروع والمستخدمين والميزات** تُدار من لوحة إدارة داخل التطبيق يملكها مالك المنصة، ولا تُكتب في الشيفرة. تغيير السعر يسري على الاشتراكات الجديدة فقط.
3. **التجربة المجانية:** 14 يوماً بكامل الميزات (قابلة للضبط عالمياً ولكل محل).
4. **فترة السماح:** 7 أيام بعد انتهاء فترة مدفوعة، ثم وضع **القراءة فقط**. البيانات لا تُحذف أبداً، والتصدير متاح دائماً.
5. **الدفع:** حتى إثبات المنتج، تُستلم المدفوعات على بطاقة المالك الشخصية (Mastercard/Visa) مع تأكيد يدوي. يجب أن يبقى ممكناً إضافة بوابة دفع لاحقاً دون إعادة تصميم (adapter).
6. **الشروط والخصوصية** نصوص قابلة للتعديل لاحقاً من لوحة الإدارة، مع إصدارات وقبول لكل محل. نص سياسة الاسترداد محدّد في وثيقة المشروع، وقيمه الرقمية إعدادات.
7. **قيود صارمة:**
   - لا اعتماديات وقت تشغيل جديدة. **استثناء:** Next.js وReact وTailwind فقط لتحويل المشروع وفق `docs/migration-plan.md`، بشرط أن تبقى الاختبارات كاملةً (412 حالياً) ناجحة. **استثناء ثانٍ (قرار المالك، 2026-12-02):** `postgres` (Postgres.js) فقط، ولا يشمل `pg` ولا `@types/pg`. أي اعتماد آخر يحتاج قراراً صريحاً من المالك.
   - ترحيلات قاعدة بيانات متوافقة مع الخلف فقط، تحافظ على البيانات.
   - سجلات التدقيق append-only عبر triggers.
   - لا تُخزَّن أرقام البطاقات أو CVV للعملاء أبداً. الأسرار مشفّرة في الراحة ولا تُرسل إلى المتصفح أبداً.
   - كل النصوص الموجهة للمستخدم بالعربية، RTL، متجاوبة مع الجوال، وقابلة للوصول.
   - لا تُضعَف قواعد الامتثال الشرعي ولا سلوك العمل دون اتصال.
   - **وقت الخادم (UTC) هو المرجع الوحيد للوقت.**
   - كل التحقق من الصلاحيات يتم على الخادم؛ الواجهة تعكسه فقط.
   - **المال بالدينار العراقي كأعداد صحيحة (integer IQD)** مع تقريب صريح ومختبَر.
8. كل قاعدة عمل لها اختبارات تشمل الحدود (boundaries).
9. **الاستضافة:** Docker + Caddy على Node 22، ولا serverless. تعمل الـ spike داخل حاوية Docker أيضاً.
   - **الفترة الانتقالية (معتمد 2026-12-02):** خادم VPS أوروبي بـ Docker خلف Cloudflare (DNS وproxy وWAF، وCloudflare Tunnel اختياري). خيار Cloudflare Workers مؤجَّل إلى ما بعد الانتقال ومفتوح، ولا تُكتب شيفرة تمنعه. الدومين يُشترى بعد اكتمال التطبيق، ومزوّد VPS لم يُحسم بعد.
   - **الإنتاج (القرار 34، معتمد 2026-12-16، يعدّل الفترة الانتقالية أعلاه):** الاستضافة على Cloudflare وقاعدة البيانات PostgreSQL مُدارة على Supabase. تفاصيل البنود المفتوحة في `docs/migration-plan.md`. بيئة التشغيل على Cloudflare لم تُحسم بعد، وإن اختير Workers فيلزم قرار صريح من المالك يعدّل قاعدة «لا serverless».

### Performance and security rules (owner-approved 2026-12-11)
المعرّفات تُفصَّل في `docs/migration-plan.md` القسم 4.12 (لم تبدأ، كل بند عند دفعته):
- **PERF-2:** لا حساب مال أو تسعير في SQL. يبقى في `engine`، ويجوز لـ SQL تجميع أعمدة صحيحة مخزّنة فقط (`COUNT`/`SUM`/`MAX`).
- **من M1.2b (PERF-1، SEC-2):** كل جدول جديد فيه `store_id` يحتاج فهرسه مبرَّراً بـ `EXPLAIN` وسياسة RLS الخاصة به.
- **لا سر ولا مفتاح ولا بذرة TOTP ولا مرجع دفع** يُسجَّل في السجلات أو يُعاد إلى العميل أبداً (SEC-1، SEC-6، SEC-7).

## حالة المراحل
### المراحل (وثائق `docs/prompts/`)
توجد في `docs/prompts/` ملفات المراحل `phase-0.md` إلى `phase-8.md` (مع `.body.md` للمراحل 0 إلى 2 فقط). الحالة التالية مطابقة لها ولشيفرة المشروع:
- **المرحلة 0 (محرك الاشتراكات):** منجزة. الدليل: `computeStatus` في `billing.js`.
- **المرحلة 1 (لوحة الإدارة والخطط والإعدادات والشروط):** منجزة. الدليل: `admin.js` و`legal.js`.
- **المرحلة 2 (الدفع والطلبات والاعتماد والاسترداد):** منجزة. الدليل: `lib/domain/payments.ts` (كان `payments.js`)، بما فيه `registerProvider` للمزوّد `manual`.
- **المرحلة 3 (تجربة الاشتراك في المتجر وفرض الاستحقاقات):** شيفرتها ضاعت وستُعاد بناؤها؛ وملف وصفها `docs/prompts/phase-3.md` موجود (أُضيف في `258251f`).
- **المراحل 4–8:** متبقية (لم تُنفَّذ)، وملفات وصفها موجودة: `phase-4.md` (الرسائل والإشعارات)، `phase-5.md` (تحليلات المشتركين للمالك)، `phase-6.md` (الكوبونات والإحالات وطابور المتابعة)، `phase-7.md` (بوابة الدفع ZainCash/FIB)، `phase-8.md` (التقوية وجاهزية الإطلاق).

> ملاحظة: `docs/prompts/phase-N.md` هي وثائق المراحل. راجعها قبل بدء أي مرحلة.
> **خطة المراحل 3–8 (مقترحة، طُبّقت عليها قرارات المالك، وما زالت بانتظار الاعتماد النهائي، لا تنفيذ):** انظر `docs/migration-plan.md` القسم 10، وفيه الجرد والتعارضات والجدول والقرارات المفتوحة.

### تحويل المشروع (وفق `docs/migration-plan.md`)
- **M0.0** spike لـ `node:sqlite` داخل Next.js: **منجز** (PR #3، وإغلاقه PR #4).
- **M0.1** الخطة وتحديث CLAUDE.md: **منجز** (PR #2).
- **M0.2** اختبارات العقود: **منجز** (PR #5، `test8.js` و`test9.js`).
- **M0.3** الاختبارات الذهبية: **منجز** (PR #8، `test10.js` و`golden/`).
- **إصلاحات مدمجة قبل M0.4:**
  - PR #6: إعادة المصادقة بـ TOTP الحالي عند إعداد 2FA نشط (`/auth/totp/setup`).
  - PR #7: تصدير GoAML لبيع نقدي بلا زبون يُرجع 200 بدل 500.
  - PR #9: `checkAml` يرفض مجموع البيع غير المنتهي (NaN).
  - PR #10: فشل مغلق عند حد AML غير صالح أو سعر صرف غير صالح.
  - PR #11: مفتاح `aml_enforce` لكل متجر (افتراضياً معطّل).
- **M0.4** فصل منطق المستخدم عن HTTP: **منجز** (`users.js` و`test12.js`).
- **التالي:** **M1** (الخادم إلى TypeScript، من M1.1 إلى M1.6)؛ M1.2.11-H3 منجز (PR #59)، وM1.2.11e منجز (PR #62)؛ وM1.2b الدفعة 1 منجزة (PR #78: خط الأساس `0001_baseline.sql` + `lib/db/migrate.ts` + `npm run test:pg` + وظيفة CI باسم `test-pg` بخدمة PostgreSQL 16 مثبّتة ببصمة digest)، والمتبقي من M1.2b: الدفعة 2 مقسّمة إلى سبعة PR (A إلى G) واكتملت بتنفيذ G وفق `docs/migration-plan.md` (A وB منجزان، PR #81 وPR #82، وPR تقوية مشغّل الترحيلات منجز، PR #84؛ وD منجز، PR #85؛ وE منجز، PR #86، commit الدمج `c711bce`؛ وF منجز، PR #87، commit الدمج `0b600ce`؛ وF2 منجز، PR #88، commit الدمج `e147218`: `COLLATE "C"` على كل عمود نصي في `0001_baseline.sql` وفق القرار 36(5)، مع `test-pg/collation.test.js`؛ وG منجز، PR #89، commit الدمج `5164dd6`: وظيفة `test-on-pg` صارت بوابة بلا `continue-on-error`، ومنطق الحكم في `test-pg/bridge/verdict.cjs` مع `test-pg/run-on-pg-verdict.test.js`)، والدفعة 3 هي التالية وقد قُسّمت إلى **M1.2b-H1** (التحقق من المدخلات، `test18.js`؛ **مدموج** PR #90، commit الدمج `08d929a`) ثم **M1.2b-H1b** (إكمال التحقق: N4 وN7 مع إصلاح الواجهة، وسقف الإجماليات المحسوبة، وترتيب `applyOp`؛ **مدموج** PR #91، commit الدمج `596ab29`) ثم **M1.2b-H2** (`ORDER BY` حتمي على 42 عبارة متعددة الصفوف مع حارس `test-pg/order-by-guard.test.js`؛ **مدموج** PR #92، commit الدمج `8e850ef`، وبقيت عبارتان بلا ترتيب موثَّقتان في قسم «M1.2b-H2» بالخطة: `tick` و`analytics.js:50`) ثم **M1.2b-H3** (شروط `store_id` على كل استعلام وتحديث بالمعرّف وحده في الجداول المركّبة، بجرد شامل: 32 عبارة معدَّلة و6 مستثناة بسبب، مع حارس `test-pg/store-scope-guard.test.js`؛ **مدموج** PR #93، commit الدمج `e42b93e`، الأساس `8e850ef`؛ تصادم معرّف بين متجرين على SQLite يُرفض الآن رفضاً نظيفاً بـ `insertScoped` في `ops.js` (خاص بـ SQLite، مع `test-pg/store-scope-sqlite.test.js`)، لا بـ 500) ثم **3a** (**مكتملة**؛ تحويل نحو 203 موضع متزامن خام إلى `DbClient` ملفاً بعد ملف، في 12 PR وفق «3a: PR plan» في `docs/migration-plan.md`؛ PR 1 = `legal.js` + حارس `test-pg/prepare-ratchet.test.js` (مدموج: PR #94، `cd787a2`)، PR 2 = `analytics.js` (مدموج: PR #95، `4b71a49`)، PR 3 = `users.js` (مدموج: PR #96، `b5c015a`)، PR 3.5 = `test16.js` (مدموج: PR #97، `addb972`)، PR 4 = `prices.js` (مدموج: PR #98، `97a87f9`)، PR 5 = `payments.js` (مدموج: PR #99، `8223172`)، PR 6a = `admin.js` الجزء الأول (مدموج: PR #100، `d591ea2`)، PR 6b = بقية `admin.js` (مدموج: PR #103، `1c61686`)، PR 7a = `register()` في `routes.js` (مدموج: PR #104، `4dcfb96`)، PR 7b = `publicHandler` و`archiveMonths` في `routes.js` (مدموج: PR #105، `913534c`)، PR 8 = `server.js` (21 موضعاً) والنسخ الاحتياطي غير المتزامن (مدموج: PR #106، `a380673`)، PR 9 = الإغلاق: حذف غلاف `db.transaction` الميت (0 مستدعين)، وشدّ حارس `prepare-ratchet` إلى إقلاع `db.js` ومحوّل SQLite فقط، وإصلاح حدّ العبارة في ماسح `test-pg/order-by-guard.test.js`، والوثائق؛ **بهذا تكتمل 3a**) ثم **3b** (مكتملة بـ PR 12؛ السباقات التي وُجدت أثناء 3a مسجَّلة لها في البند (ح2) من القسم 4.8، وخطتها في «3b: PR plan» بالقسم نفسه: 13 PR؛ PR 1 مدموج (PR #109، `2cce034`)، وPR 2 مدموج (PR #110، `adc918a`)، وPR 3 مدموج (PR #111، `59f2895`: القفل أولاً في `applyOp` و`audit` بلا `tx`، وحراس `ops.js` الأربعة)، وPR 4 مدموج (PR #112، `5b59001`: حراس `ext.js` الخمسة)، وPR 5 مدموج (PR #113، `1931206`: `billing.js` تحت قفل المتجر)، وPR 6 مدموج (PR #114، `e5bfc64`: `payments.js` تحت قفل المتجر وحراسه)، وPR 6r مدموج (PR #115، `7edf9d5`: ترقيم الإيصالات بلا فجوات)، وPR 7 مدموج (PR #116، `44b38d5`: `users.js` تحت قفل المتجر)، وPR 8 مدموج (PR #117، `d00597b`: `prices.js` تحت قفل المتجر بلا `withStoreLock`، مع إصلاح `applyPending` من PR #101)، وPR 9 مدموج (PR #118، `1d86b79`: `routes.js` تحت قفل المتجر، وتأخير الأرشفة 7 أيام بعد نهاية الشهر بقرار المالك «أخّر الأرشفة»)، وPR 10 مدموج (PR #119، `a812eef`: `server.js` و`legal.record` تحت قفل المتجر، ونسخة احتياطية واحدة في الوقت نفسه)، وPR 11 مدموج (PR #120، `79fbf75`: `admin.js`: مسارات المتجر مقفلة، وكتابات المنصة بأقفال صفوف وحراس)، وPR 12 مدموج (PR #121، `97f525d`: الإغلاق: الحارس على قائمة L8 وحدها، ورفض `tx` غير المقفلة في `billing.js`، وسنة الإيصال بتوقيت بغداد)، **وبه اكتملت 3b**؛ وترقيم الإيصالات حُسم تسلسلاً سنوياً بلا فجوات بقرار المدير الفني بتفويض صريح من المالك 2026-12-22، ونُفّذ في PR 6r)، والدفعة 4 (RLS والأدوار، ودوال `SECURITY DEFINER`، وكتابات `invoice_lines`، و`op_id`) خطتها في «الدفعة 4: PR plan» بالقسم 4.8: عشرة PR من 4.1 إلى 4.10 (الخطة مدموجة: PR #123، `429db1d`)؛ وPR 4.1 (`invoice_lines`: الجدول في `db.js`، وصف لكل بند في معاملة `sale` و`scrap.buy` إلى جانب `invoices.lines` الذي يبقى مصدر القراءة، مع `test-pg/invoice-lines.test.js`) مدموج (PR #124، `f21aeb4`)؛ وPR 4.2 (`op_id`: اختبارات فقط في `test-pg/op-id.test.js`) مدموج (PR #125، `6096e94`)؛ وPR 4.3 (سياق المتجر: `lib/db/store-context.ts` والقائمة المغلقة `lib/db/store-context-allow.json` (134 مدخلاً)، ومحوّل PostgreSQL يضبط `app.store_id` ويرمي «سياق المتجر مفقود» قبل الإرسال، وحارس `store-context-ratchet`) مدموج (PR #126، `e959a77`)؛ وPR 4.4 (السياق في الطلب المصادَق في `server.js` وفي `users.js`؛ القائمة 134 ← 84) مدموج (PR #127، `31cd57d`)؛ وPR 4.5 (طلب مفتاح API والبوابتان والأرشفة في `routes.js`، و`analytics.js`؛ القائمة 84 ← 49) مدموج (PR #128، `30948f4`)؛ وإصلاح مسارَي `/payments/orders` و`/archive/run` بمتجرين (تراجع من 4.4) مع فحص عام لكل المسارات المصادَقة مدموج (PR #129، `6caf51e`)؛ وPR 4.6 (`payments.js` و`billing.js` و`admin.js` والمهام الخلفية وإقلاع `bootstrap`؛ القائمة 49 ← 34، كلها عابرة لـ 4.8) مدموج (PR #130، `d130bba`)؛ وPR 4.7 (الترحيل `0002_roles_rls.sql`: الأدوار والصلاحيات وRLS) مدموج (PR #131، `3fe29e2`)؛ وPR 4.8 قُسّم: 4.8a (`lib/db/cross-store.ts` والترحيل `0003_definer.sql` لمسارات `users.js` و`routes.js` و`prices.js`؛ القائمة 34 ← 24) مدموج (PR #132، `8d0b14d`)، و4.8b (`payments.js` و`billing.js` و`admin.js` والترحيل `0004_definer_platform.sql`؛ القائمة 24 ← 0) مدموج (PR #133، `ccdab03`)؛ وPR 4.9 (بوابة الإنتاج على PostgreSQL: `test:on-pg` بدور `dhahab_app` تحت RLS، ومصفوفة SEC-2 عبر المتاجر `test-pg/cross-store-matrix.test.js`، ومشغّل الترحيلات يرفض دوراً لا يملك الجداول ولا ينتمي إلى `dhahab_migrator`) مدموج (PR #134، `6e7b20e`)؛ وPR 4.10 (الإغلاق: حذف القائمة المغلقة والتقاط المكدّس من المحوّل، وقياس كلفة RLS في `bench/rls-cost.mjs`، وبنود SEC-9 والخطوات المتبقية قبل الإنتاج على PostgreSQL في الخطة) مدموج (PR #135، `f10e278`)، **وبه اكتملت الدفعة 4**. والتالي **M1.3** (`engine.js` إلى `lib/domain/engine.ts` بلا تغيير منطق): الخطة مدموجة (PR #136، `2d75338`)، وM1.3.1 مدموج (PR #137، `bf03075`)، **وبه اكتمل M1.3**. والتالي **M1.4** (بقية `lib/domain` مع PERF-3): خطته في «M1.4: PR plan» بالخطة (مدموجة: PR #138، `28fbc97`)، وM1.4.0 (تهيئة الحراس لـ `lib/domain` قبل أي نقل) مدموج (PR #139، `d191357`)، وM1.4.1 (`analytics`) مدموج (PR #140، `3cf757c`)، وM1.4.2 (`billing`) مدموج (PR #141، `b7555a4`)، وM1.4.3 (`legal`) مدموج (PR #142، `c876566`)، واختبار الموافقة القانونية `test-pg/legal-acceptance.test.js` مدموج (PR #143، `b0c7a1d`)، وM1.4.4 (`ext`) مدموج (PR #146، `3ca1201`)، واختبار قواعد الورشة والمشتريات والزبائن `test-pg/ext-rules.test.js` مدموج (PR #147، `e38e282`)، وM1.4.5 (`ops`) مدموج (PR #148، `783e794`)، واختبار قواعد `ops` في `test-pg/ops-rules.test.js` مدموج (PR #149، `488d6e0`)، وM1.4.6 (`prices`) مدموج (PR #150، `830b4b6`)، واختبار حدّ «السعر قديم» في `test-pg/prices-stale.test.js` مدموج (PR #151، `20ad071`)، وM1.4.7 (`payments`) مدموج (PR #152، `f7b2faf`)، واختبار قواعد المدفوعات `test-pg/payments-rules.test.js` مدموج (PR #153، `1b72068`)، وإغلاق خوادم `test7.js` عند الفشل قيد المراجعة. وفي 2026-12-19 أنشأ المالك قاعدة الحماية `protect-main` (مفعَّلة، بلا قائمة تجاوز، تتطلب `test` و`test-pg` و`test-on-pg` و`secrets`، وتمنع الحذف والدفع بالقوة)، وتحقّقنا منها عبر rules API. الاعتماد `postgres` بالإصدار `4.3.0` (مثبّت بالضبط) هو أول اعتماد وقت تشغيل، بقرار المالك (القاعدة 7).
- **قاعدة البيانات:** PostgreSQL على Supabase (معتمد)، انظر القسم أدناه. التنفيذ في M1.2b.

## القواعد
1. **لا ميزات خارج المرحلة الحالية.** إن طُلب شيء خارجها، اذكر التعارض ولا تنفّذه بصمت.
2. **commit بعد كل خطوة مكتملة** (خطوة = وحدة عمل مستقلة وقابلة للتحقق).
3. **شغّل `npm test` قبل كل commit.** لا commit مع فشل أي اختبار، ولا تُعطّل اختباراً لتمرير البناء. وأي تغيير في عدد الاختبارات يُفسَّر في رسالة الـ commit (انظر «أوامر التشغيل والاختبار»).
4. **لا تلمس الملفات الحساسة أو الملفات الناتجة عن التشغيل:**
   - `dhahab.db*` (قاعدة البيانات وملفات WAL/SHM)
   - `.dhahab-secret`
   - `.env`
5. **لا عمل مباشر على `main`.** لكل مهمة فرع جديد من `main` باسم وصفي (مثل `feat/...` أو `docs/...`).
6. **Pull Request لكل مهمة** بعد اكتمالها، ويدمجه المالك وحده. لا تدمج PR بنفسك.
7. **خطوة واحدة من `docs/migration-plan.md` لكل PR.**

## ملاحظات معروفة
- `package.json` يعرّف السكربت `admin:create` الذي يشير إلى `bin/admin-create.js`، والملف **موجود الآن** (ينشئ مديراً بدور owner من الطرفية). يستدعي `createAdmin` متزامنةً؛ تحويلها مؤجَّل (انظر `docs/migration-plan.md` القسم 4.10).

## قاعدة البيانات: PostgreSQL على Supabase (معتمد)
- **القرار:** تنتقل قاعدة البيانات فقط إلى PostgreSQL على Supabase، منطقة Frankfurt (eu-central)، والمشروع موجود. المصادقة والمنطق يبقيان في الخادم.
- **الإنتاج (القرار 34):** Supabase قاعدة بيانات فقط (لا Auth ولا عميل في المتصفح)، والاستضافة على Cloudflare. الاختبارات وCI على PostgreSQL محلي أو خدمة CI، لا على Supabase.
- **الموعد:** بعد M1.2، كخطوة **M1.2b**، مع **جلسة تخطيط** قبل تنفيذها.
- **البيانات:** بيانات الاختبار فقط، ولا ترحيل بيانات مطلوب.
- **الاعتماد:** `postgres` (Postgres.js) معتمد بقرار المالك في 2026-12-02. أي driver آخر يحتاج قراراً صريحاً من المالك (القاعدة 7).
- **السر:** لا تُكتب سلسلة الاتصال ولا كلمة المرور ولا المفاتيح في أي ملف من المستودع.
- **قرارات التحويل المُفوَّضة (2026-12-03):** انظر `docs/migration-plan.md` قسم «قرارات مفتوحة حُسمت بتفويض المالك». القرار 15 ما زال مفتوحاً بقاعدة تقييم، والمبدأ: عند الشك يُختار الخيار الأقل مخاطرة، ويُتوقَّف ويُبلَّغ بدل الارتجال.

## Post-migration backlog
مشكلات معروفة مسجّلة **للمعالجة بعد التحويل**، ولم تُعالج في هذا التحديث:
- `/auth/totp/disable` (`server.js:302`) يقبل كلمة المرور وحدها، دون رمز TOTP.
- `checkNoNetting` (`engine.js:36`) يقبل `Diff` و`net_pay`. **قرار عمل معلّق.**
- `syncStore` (`prices.js:75`) يضيف صفوف سعر مكررة عند وجود 9k أو 14k.
- تناقض بين 400 و404 في حالات «غير موجود».
- تعبير دائم الصحة في `admin.js:81`.
- `/reports/large` (`routes.js:75`): قيمة `limit` غير مُتحقَّق منها.
- علامة AML لا تظهر في واجهة تقرير المعاملات الكبيرة.
- تصدير GoAML لبيع نقدي يُخرج حقول الطرف فارغة. **قرار امتثال معلّق.**
- السؤال «كم يكفي 14 يوماً» يُحلَّل كعيار 14 بدل مدة المخزون.
- `test11.js`: تنظيف مجلد الاختبار المؤقت يفشل على Windows بخطأ EPERM لأن قاعدة البيانات ما زالت مفتوحة عند الحذف. يُصلح بإغلاق المقبض قبل `rmSync`. **لم يُعالج.**
- ~~`prices.js` `withStoreLock` (M1.2.11c): قفل مؤقت لكل متجر يحفظ ذرّية كتلة 2 في `syncStore` و`applyPending` بعد أن صار `applyOp` غير متزامن. يُستبدل في M1.2b بمعاملة `client.tx` واحدة مع نسخة من `applyOp` تقبل tx مفتوحة. قفل `applyPending` غير مغطّى باختبار طفرة.~~ **عولج في M1.2b-3b PR 8:** حُذف `withStoreLock`، والكتلتان و`applyPending` معاملات مقفلة بقفل المتجر، و`applyOp` تقبل `tx` منذ PR 3، و`applyPending` مغطّى باختبارات تزامن في `test-pg/prices-atomicity.test.js` و`test-pg/prices-lock.test.js`.
- `test9.js` «API live key: day with no invoices returns zero» يعتمد على المنطقة الزمنية للخادم: حدود اليوم تُحسب بتوقيت الخادم (أوروبا) لا بتوقيت المتجر (العراق). يحتاج منطقة زمنية لكل متجر. **لم يُعالج، ولا يُصلح في M1.2.1.**
- **SEC-8** (CI hardening، `docs/migration-plan.md` القسم 4.12): **شبه مكتمل (2026-12-16).** مدموج: PR #63 (permissions وتثبيت SHA و`timeout-minutes` و`concurrency` و`TZ=UTC` و`persist-credentials: false`)، PR #66 (lockfile و`npm ci` و`npm audit` و`dependabot.yml`)، PR #72 (تجاهل semver-major لـ `@types/node`)، PR #74 (خطوة typecheck)، وتحديثات Dependabot #67 و#68 و#73 و#71 (`typescript` 7.0.2، تحقّقنا منه بعد الدمج، القرار: إبقاء). PR #70 (`jsdom` 26→31) مؤجَّل إلى ما بعد M1.2b. ودُمج PR #76 (وظيفة `secrets` منفصلة بـ Gitleaks CLI v8.30.1 مثبّتاً ببصمة SHA-256، فحص كامل التاريخ، و`.gitleaksignore` بـ 23 بصمة اعتمدها المالك). **المتبقي الوحيد:** تثبيت Node عبر `.nvmrc`، مؤجَّل مع PR ترقية Node LTS.
- **اختبارات تعتمد على الزمن الحقيقي** (فحص للقراءة فقط في PR #89 بعد إصلاح اختبار `test.js` الوحيد المعتمد، ولم تُعدَّل): `test2.js:315` (`Date.now() - t0 < 1500`: حد زمن طلب قد يفشل على مشغّل بطيء أو عبر الجسر)، و`test7.js:162` (`|period_start - Date.now()| < 5000`، خطر منخفض)، و`test17.js:31` (`sleep(500)` ثابت قبل فحص غياب الأخطاء: خطره نجاح كاذب لا فشل)، وانتظارات `wait(ms)` الثابتة (200 إلى 2500 مللي ثانية) في `e2e/smoke*.js` و`e2e/keep.js` (تتأثر بحمل المشغّل). والباقي (فروق بالأيام، أو من طابع واحد كـ `test5.js:220`، أو في الماضي مع مساواة تامة كـ `test2.js:344` و`:450` و`:529`) غير معتمد على الزمن المنقضي. للمعالجة بعد التحويل.
- `test7.js` «طرق الاستلام: التشفير والإخفاء والصلاحيات»: فشل متقطّع (مرة من تسعة تشغيلات لـ `test:on-pg`) في فحص «audit stores a masked hint only». السبب الأرجح (3b PR 12) أن `!log.includes('4111')` يفحص صفوف `platform_audit` كاملة ومنها `admin_id` (UUID عشوائي) و`t`، فيظهر «4111» صدفةً. **عولج (قرار المدير الفني بتفويض المالك 2026-12-22):** الفحص يقرأ `target` و`before` و`after` و`reason` فقط، بالاسم والعدد نفسه؛ ونجح `test:on-pg` عشر مرات متتالية بعده.
- بند `/auth/totp/disable` أعلاه يُدمج في **SEC-6**، وبند `scryptSync` الذي يحجب حلقة الأحداث (`docs/migration-plan.md` 4.3) يُدمج في **SEC-3**.
- **M1.2b-H1 و M1.2b-H1b (التحقق من المدخلات) — بنود تنتظر قرار المالك:** (1) **N4 و N7: منفَّذان في M1.2b-H1b** بعد إصلاح الواجهة أولاً (`lgLoad` في `public/mods4.js` صار يحذف `from`/`to` من الطلب عند تاريخ فارغ أو غير صالح بدل إرسال `NaN`، و`rpDate` في `public/core.js` يتجاهل التاريخ غير الصالح) ثم القاعدة R في `/invoices` و`/reports/large`. (2) تقريبات `engine.js` من `E1` إلى `E7`، ومنها بقية `E3`/`E4` (الفرق بين مجموع القطع المقرَّبة والأجرة أو الشحن الدقيقين). (3) سعر الغرام الكسري في `scrap.buy` (N22) وفي `parseGold` بـ `prices.js` (N28). (4) سقوف الأعمال للمبالغ (الأرقام المالية الآن بسقف تقني `Number.isSafeInteger` فقط، ويشمل الإجماليات المحسوبة منذ M1.2b-H1b). (5) `/prices/history`: `days` غير الموجب يُعامل كالافتراضي 30 (كان `0` فقط يفعل ذلك).
