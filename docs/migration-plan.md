# خطة تحويل ذَهَب إلى Next.js (App Router) + React + TypeScript + Tailwind

**الحالة:** مسودة للقرار. هذه الوثيقة خطة فقط، ولا تغيّر أي شيفرة. يجب أن تبقى `npm test` ناجحة (94 اختباراً) بعد اعتمادها.

---

## 0. تعارضات مع CLAUDE.md تحتاج حسماً قبل أي تنفيذ

| القاعدة الحالية | ما يقتضيه التحويل | الحسم المطلوب |
|---|---|---|
| «لا اعتماديات وقت تشغيل جديدة» | Next.js وReact وTailwind (جزء التشغيل) وما يتبعها من حزم | تعديل القاعدة صراحةً، أو اختيار البديل الخفيف في القسم 8 |
| «لا إعادة كتابة: توسيع القائم فقط» (shared-context، القرار 1) | إعادة بناء الواجهة بالكامل بـ React | تعديل القرار، أو الاكتفاء بتحويل الخادم وتغليف الواجهة القديمة |
| «التبعية الوحيدة للتطوير: jsdom» | TypeScript وأدوات البناء والـ lint | إضافة devDependencies محددة وتحديث القاعدة |
| `node --test` لملفات `test*.js` | الاختبارات الحالية تستورد وحدات داخلية مباشرة | نقل تدريجي مع طبقات توافق (انظر القسم 5) |

**لا أنصح بتنفيذ أي مرحلة قبل حسم القرارات في القسم 8.**

---

## 1. الوضع الحالي (مرجع)

| الجزء | الملفات | الحجم التقريبي |
|---|---|---|
| الخادم | `server.js`، `routes.js`، `ops.js`، `ext.js`، `db.js`، `engine.js`، `analytics.js`، `prices.js`، `google.js`، `legal.js`، `billing.js`، `payments.js`، `admin.js` | نحو 2,900 سطر |
| الواجهة | `public/shell.html`، `core.js`، `mods1-4.js`، `boot.js`، `admin.html` | نحو 900 سطر |
| اختبارات الخادم | `test.js` (30)، `test2.js` (14)، `test3.js` (10)، `test4.js` (6)، `test5.js` (14)، `test6.js` (9)، `test7.js` (11) | **94** |
| اختبارات الواجهة | `e2e/smoke.js`، `keep.js`، `smoke2-8.js` (تُشغَّل بـ `e2e/run.sh`، 9 مجموعات) | 9 ملفات |
| النشر | `deploy/Dockerfile` (ينسخ `*.js` مباشرة بلا خطوة بناء)، `docker-compose.yml`، `Caddyfile` | — |

**نقاط حساسة في الوضع الحالي تؤثر على الخطة:**

- **الخادم بلا حالة خارجية تقريباً:** قاعدة SQLite ملف واحد عبر `node:sqlite` المتزامن. توجد حالة داخل العملية: `fails` (حد محاولات الدخول) و`cachedSecret` (سر الجلسات). هذه الحالة تفشل في بيئات serverless.
- **الواجهة تُجمَّع في صفحة واحدة:** `assembleIndex()` يدمج الأجزاء في `index.html` لتعمل ذاكرة التخزين المؤقت دون اتصال.
- **Service Worker** (`public/sw.js`) يخزّن `/` و`/icon.svg` و`/manifest.webmanifest` باسم إصدار ثابت `dhahab-shell-v1`. أي تغيير في أسماء ملفات البناء يكسر القشرة المخزّنة ما لم يُربط الإصدار بمعرّف البناء.
- **حالة الأوفلاين** في `core.js` تُحفظ في `localStorage` تحت المفتاح `K` (المخزن `D` وطابور `outbox`).
- **الاختبارات تستورد وحدات داخلية:** `db`، `server`، `billing`، `admin`، `analytics`، `google`، `legal`، `payments`، `prices`، `routes`. أي نقل يجب أن يحافظ على هذه الواجهات أو يوفّر طبقة توافق.
- **اختبارات الواجهة تعتمد على متغيرات عامة** (`D`، `AX_`، `render`، `pick`، `sell`). إعادة كتابة الواجهة تعني إعادة كتابة هذه الاختبارات بسيناريوهات مكافئة.
- ملاحظة معروفة: `package.json` يعرّف `admin:create` يشير إلى `bin/admin-create.js` غير الموجود. لا تعالجها هذه الخطة إلا بقرار منفصل.

---

## 2. شجرة المجلدات المقترحة

```
app/
  layout.tsx                 # <html lang="ar" dir="rtl">، الخطوط، المتغيرات
  page.tsx                   # التطبيق الرئيسي (client component)
  globals.css                # Tailwind + رموز الألوان كـ tokens
  admin/page.tsx             # لوحة مالك المنصة
  api/[...path]/route.ts     # موجّه واحد يستدعي lib/api/router.ts (runtime = 'nodejs')
components/
  auth/  pos/  inventory/  pricing/  workshop/  suppliers/  analytics/  settings/  admin/
  ui/                        # عناصر مشتركة: زر، حقل، نافذة، جدول (قابلة للوصول)
lib/
  api/
    router.ts                # المسارات، الصلاحيات، معالجة HttpErr
    routes/                  # customers.ts، ops.ts، payments.ts، reports.ts، sync.ts، users.ts، ...
  auth/
    token.ts                 # HMAC للجلسات
    password.ts              # scrypt
    totp.ts                  # RFC 6238
    google.ts
  db/
    client.ts                # فتح node:sqlite وإعداداته
    schema.sql               # SCHEMA كما هو، بلا تغيير
    migrations.ts            # EXTRA وaddCols، بلا تغيير في النتيجة
    backup.ts                # VACUUM INTO والاحتفاظ بآخر N نسخة
  domain/
    engine.ts                # محرك الامتثال الشرعي (أعلى حساسية)
    analytics.ts  prices.ts  ops.ts  ext.ts
    billing.ts  payments.ts  legal.ts  admin.ts  archive.ts
    payments/providers/manual.ts
  client/
    state.ts                 # الحالة (بدل D)
    outbox.ts                # الطابور المحلي وتخزينه
    sync.ts                  # /sync/push و/sync/pull
  money.ts                   # تقريب IQD كعدد صحيح، مصدر وحيد للتقريب
types/
  api.ts                     # أشكال الطلبات والاستجابات
  domain.ts
public/
  sw.js  manifest.webmanifest  icon.svg
tests/
  server/                    # اختبارات node:test (تُنقل من test*.js)
  contract/                  # لقطات المسارات والصلاحيات وأشكال الاستجابات
  ui/                        # اختبارات الواجهة الجديدة
```

**ملاحظة تنفيذية:** مسارات `app/api` تُشغَّل بـ `runtime = 'nodejs'` لأن `node:sqlite` غير متاح في Edge. ولا تُفتح قاعدة البيانات عند تحميل الوحدة في بيئة البناء، بل عند أول طلب.

---

## 3. جدول الملفات القديمة → الأماكن الجديدة

| الملف القديم | المكان الجديد | ملاحظات |
|---|---|---|
| `server.js` | `app/api/[...path]/route.ts`، `lib/api/router.ts`، `lib/auth/*` | تُزال `createServer` و`listen`. الملفات الثابتة تُخدَم عبر `public/` |
| `routes.js` (213 سطراً) | `lib/api/routes/{customers,ops,payments,reports,sync,users,...}.ts` | تقسيم حسب المجال. الأرشفة الشهرية إلى `lib/domain/archive.ts` |
| `ops.js`، `ext.js` | `lib/domain/ops.ts`، `lib/domain/ext.ts` | معالجات idempotent، تُنقل بلا تغيير منطق |
| `db.js` | `lib/db/schema.sql`، `migrations.ts`، `client.ts`، `backup.ts` | SCHEMA يبقى نص SQL كما هو، والـ triggers كما هي |
| `engine.js` | `lib/domain/engine.ts` | ترحيل بلا تغيير منطق، مع اختبارات ذهبية قبل النقل |
| `analytics.js` | `lib/domain/analytics.ts` | |
| `prices.js` | `lib/domain/prices.ts` | |
| `google.js` | `lib/auth/google.ts` | |
| `legal.js` | `lib/domain/legal.ts` | |
| `billing.js` | `lib/domain/billing.ts` | |
| `payments.js` | `lib/domain/payments.ts` + `payments/providers/manual.ts` | يبقى الـ adapter لمزوّد الدفع |
| `admin.js` | `lib/domain/admin.ts` + `app/admin/` | |
| `public/shell.html` | `app/layout.tsx`، `app/page.tsx` | |
| `public/core.js` | `lib/client/state.ts`، `outbox.ts`، `sync.ts` | تُنقل قبل الشاشات |
| `public/mods1-4.js` | `components/*` | تُعاد كتابتها شاشة شاشة (المرحلة M3) |
| `public/boot.js` | `app/page.tsx` (تهيئة في `useEffect`) | |
| `public/admin.html` | `app/admin/page.tsx`، `components/admin/*` | |
| `public/sw.js`، `manifest`، `icon.svg` | `public/` | بلا تغيير في الملفات، مع ربط الإصدار بمعرّف البناء |
| `test*.js` | `tests/server/*` | تُنقل بأسماء الاختبارات كما هي، والعدد يبقى 94 |
| `e2e/*.js` | `tests/ui/*` | تُعاد كتابتها بسيناريوهات مكافئة |
| `deploy/Dockerfile` | Dockerfile متعدد المراحل (بناء + `standalone`) | |
| `docs/prompts/*`، `docs/user-guide.md`، `README.md` | بلا تغيير | |

---

## 4. قاعدة البيانات: التوصية

**الخيار A (موصى به): الإبقاء على `node:sqlite` مع طبقة وصول رقيقة (repository).**

- صفر اعتماد جديد.
- المنطق الحالي كله مبني على SQL يدوي: `addCols` للترحيلات المتوافقة مع الخلف، و`triggers` للسجلات append-only (`audit`، `invoices`، `subscription_events`، `platform_audit`، `receipts`، `legal_documents`)، و`VACUUM INTO` للنسخ الاحتياطية. هذا كله يُنقل كما هو.
- Prisma لا يدعم هذه الـ triggers بسهولة، ويضيف محرك Rust وخطوة توليد. وDrizzle أخف لكنه يبقى اعتماداً جديداً ويغيّر طريقة الترحيل.
- قاعدة ملف واحد لا تناسب منصات serverless. ولهذا ينبغي أن يبقى النشر على Node مع Docker.

**الخيار B: Prisma أو Drizzle.** يتطلب إعادة كتابة الترحيلات وتحويل triggers إلى SQL خام، ويخالف القيد «لا اعتماديات وقت تشغيل جديدة». **غير موصى به.**

**تحقق مطلوب قبل المرحلة M2:** أن Next.js يحمّل `node:sqlite` في بيئة الخادم دون تحويله أو تجاهله (إعداد `serverExternalPackages`). إن فشل هذا التحقق، يُعاد النظر في القرار.

---

## 5. الحفاظ على الاختبارات الـ 94 شاهداً على ثبات السلوك

1. **قبل أي نقل:** تُشغَّل `npm test` و`npm run e2e` على الشيفرة الحالية وتُسجَّل النتيجة كخط أساس.
2. **اختبارات العقود (M0.2):** لقطة لكل مسار API: الطريقة، الصلاحيات المطلوبة، شكل الاستجابة، وأكواد الخطأ. تُقارن بعد كل خطوة، ويُرفض أي اختلاف غير مبرَّر.
3. **اختبارات ذهبية لمحرك الامتثال (M0.3):** تسجَّل مخرجات `engine.js` و`analytics.js` و`prices.js` على مدخلات كثيرة بما فيها الحدود، ثم تُقارن بالنسخة الجديدة. لا تُضعَف قواعد الامتثال.
4. **طبقات توافق مؤقتة:** إن استوردت `test*.js` وحدة قديمة، تبقى ملفاً يعيد التصدير (`module.exports = require('../lib/...')`) حتى تُنقل الاختبارات إلى `tests/server/`.
5. **عدد الاختبارات:** لا يتغير عند النقل. نقل ملف لا يحذف اختباراً. أي تغيير في العدد يُفسَّر في رسالة الـ commit، كما تنص CLAUDE.md.
6. **اختبارات الواجهة:** لا يُحذف أي سيناريو قديم دون بديل مكافئ. السيناريوهات التسعة (تسجيل، أسعار، بيع، عمليات أوفلاين، تعارض مزامنة، وغيرها) تُعاد كتابتها قبل حذف القديمة.
7. **الـ CI:** يبقى كما هو (`npm test` ثم `npm run e2e`)، ويُضاف إليه `tsc --noEmit` فقط بعد اعتماده في القسم 8.

---

## 6. ترتيب خطوات التنفيذ

كل خطوة بحجم جلسة واحدة، وتنتهي بـ PR مستقل إلى `main` يدمجه المالك.

**المرحلة M0: تحضير بلا تغيير سلوك**
- **M0.1** إضافة هذه الوثيقة وتحديث CLAUDE.md (هذا PR الحالي).
- **M0.2** اختبارات العقود (لقطات المسارات والصلاحيات).
- **M0.3** اختبارات ذهبية لـ `engine`، `analytics`، `prices`.
- **M0.4** فصل منطق المستخدم عن HTTP داخل `server.js` مع بقاء الواجهات الخارجية كما هي.

**المرحلة M1: الخادم إلى TypeScript (بلا تغيير منطق)**
- **M1.1** إعداد TypeScript بوضع `strict` وتشغيل مبدئي على ملف واحد.
- **M1.2** `lib/db`: `schema.sql`، `migrations.ts`، `client.ts`، `backup.ts`.
- **M1.3** `lib/domain/engine.ts` مع الاختبارات الذهبية.
- **M1.4** بقية `lib/domain/*` (analytics، prices، ops، ext، billing، payments، legal، admin، archive).
- **M1.5** `lib/auth/*` (token، password، totp، google).
- **M1.6** `lib/api/routes/*` مقسّمة حسب المجال، ثم `lib/api/router.ts`.

**المرحلة M2: هيكل Next.js مع بقاء الواجهة القديمة تعمل**
- **M2.1** `app/api/[...path]/route.ts` يستدعي الموجّه الجديد، و`app/page.tsx` يخدم القشرة القديمة عبر `assembleIndex()` بلا تغيير سلوكي.
- **M2.2** Dockerfile متعدد المراحل و`standalone`، وتحديث `docker-compose.yml`. يبقى Caddy يوجّه إلى المنفذ نفسه.
- **M2.3** Tailwind وإعداد RTL الأساسي (`dir="rtl"`، `lang="ar"`، خصائص منطقية في CSS).
- **M2.4** تحديث Service Worker بمعرّف بناء يتغير مع كل نشر.

**المرحلة M3: الواجهة شاشة شاشة (React)**
- **M3.0** `lib/client/*` (الحالة، الطابور، المزامنة) مع اختبارات، قبل أي شاشة.
- **M3.1** الدخول والتسجيل والتحقق الثنائي.
- **M3.2** الإعدادات والأسعار.
- **M3.3** المخزون والإضافة.
- **M3.4** نقطة البيع (POS) وعمليات الكسر والاستبدال.
- **M3.5** الورشة والأمانات والحجز.
- **M3.6** الموردون والمشتريات.
- **M3.7** التحليلات والتقارير.
- **M3.8** لوحة مالك المنصة (`admin`).

كل شاشة تُشحن بسيناريوهات واجهة تغطي ما كانت تغطيه الاختبارات القديمة. يمكن إيقاف المرحلة M3 عند أي شاشة والإبقاء على الهجين (القديم والجديد معاً).

**المرحلة M4: التنظيف**
- **M4.1** حذف `public/mods*.js` و`core.js` و`e2e/` القديمة بعد تكافؤ كامل.
- **M4.2** تحديث `README.md` و`docs/user-guide.md`.

---

## 7. المخاطر

1. **تحديثات Next.js وأمنها:** تثبيت نسخة دقيقة (`exact`) وسياسة تحديث واضحة.
2. **الأوفلاين:** تغيّر أسماء ملفات البناء يكسر القشرة المخزّنة. الحل: معرّف بناء في `sw.js` وإعادة التخزين عند كل نشر.
3. **الامتثال الشرعي:** أي انحراف في `engine.ts` يُكشف بالاختبارات الذهبية فقط إن كانت شاملة للحدود. لذلك M0.3 شرط مسبق.
4. **المال:** يبقى IQD عدداً صحيحاً في كل مكان، وتُنقل عمليات التقريب إلى `money.ts` وحده. لا أرقام عائمة في React.
5. **الوقت:** الخادم (UTC) هو المرجع. الواجهة تعرض فقط.
6. **الصلاحيات:** تبقى كل الفحوص على الخادم. React يعكسها فقط.
7. **حجم الحزمة على الجوال:** الأجهزة المتوسطة وشبكات العراق. يُقاس حجم الحزمة في M2 و M3.
8. **التحويل المرحلي:** فترة الهجين تعني شيفرتين لنفس الوظيفة. تُقلَّص بإنهاء كل شاشة قبل بدء التالية.
9. **البيانات:** لا تغيير في مخطط القاعدة في أي مرحلة إلا بترحيل متوافق مع الخلف. لا يُفتح ملف `dhahab.db*` من المستودع أو يُعدَّل.

---

## 8. القرارات التي أحتاج أن أحسمها أنا

1. **القيود:** هل نعدّل «لا اعتماديات وقت تشغيل جديدة» و«لا إعادة كتابة» صراحةً لتمرير Next.js وReact وTailwind؟
   - **التوصية:** نعم، مع التنفيذ التدريجي من M0 إلى M4.
   - **البديل الأخف:** تحويل الخادم فقط إلى TypeScript (M0 وM1) وإبقاء الواجهة الحالية بلا Next.js ولا React. يحافظ على القيود لكنه لا يحقق الهدف المطلوب.
2. **قاعدة البيانات:** الخيار A (`node:sqlite` مع طبقة رقيقة) موصى به. هل نوافق عليه؟
3. **TypeScript:** هل تُضاف `typescript` كـ devDependency؟ هذا يعدّل قاعدة «التبعية الوحيدة للتطوير: jsdom».
4. **الاستضافة:** Docker وCaddy على Node (موصى به)، أم منصة serverless مثل Vercel؟ الأخيرة تتعارض مع SQLite الملفية والحالة داخل العملية.
5. **الواجهة:** إعادة كتابة كاملة في M3، أم تغليف تدريجي للشاشات القديمة؟
6. **نطاق الـ PR:** هل تقبل أن يكون كل PR خطوة واحدة من الخطة، وأن أفتح الـ PR عند اكتمال كل خطوة؟
7. **إصدار Node:** الإبقاء على `engines: >=22.13` أم رفعه؟
8. **`admin:create`:** هل نُنشئ `bin/admin-create.js` كجزء من M1، أم نحذف السكربت من `package.json`؟

---

## 9. ما لا تفعله هذه الخطة

- لا تضيف ميزات جديدة.
- لا تبني المرحلة 3 (غير موجودة الآن) ولا تكتب برومبتات المراحل 4-8.
- لا تغيّر السلوك ولا أسماء المسارات والحقول ولا مخطط قاعدة البيانات.
