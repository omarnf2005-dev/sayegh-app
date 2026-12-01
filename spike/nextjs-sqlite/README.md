# Spike M0.0: `node:sqlite` داخل Next.js

مشروع Next.js مصغّر معزول عن المشروع الحقيقي (لا يغيّر `package.json` في الجذر، ولا يلمس `dhahab.db`).
الهدف: إثبات أن Route Handler بـ `runtime = 'nodejs'` يقرأ ويكتب في SQLite عبر `node:sqlite`، محلياً وداخل Docker.

## النتيجة

**الـ spike نجحت.** القراءة والكتابة تعملان محلياً (`next build` + `next start`) وداخل حاوية Docker، والبيانات تبقى بعد إعادة تشغيل الحاوية عبر volume.

## الإعداد المطلوب

- **لا يلزم أي إعداد خاص** في `next.config.ts` مع Next.js 16.4.6. جُرّب إضافة `serverExternalPackages: ['node:sqlite']` وإزالته، والاثنان نجحا (تحقّق مضاد بعد البناء بلا الإعداد: الكتابة نجحت).
- Node 22.23.5 (مطابق لـ `engines` في الجذر). `node:sqlite` تجريبي في Node 22 ويطبع `ExperimentalWarning`؛ هذا تحذير فقط، ويمكن إخفاؤه بـ `--disable-warning=ExperimentalWarning` كما في الجذر.
- `runtime = 'nodejs'` و`dynamic = 'force-dynamic'` في Route Handler.
- مسار الملف عبر متغير البيئة `SPIKE_DB_PATH` (الافتراضي `.spike-data/spike.db`). في الحاوية `/data/spike.db` على volume.

## ما نجح

- `npx tsc --noEmit` (TypeScript 5.9.3، strict).
- `npx next build` بلا أخطاء. يطبع تحذير Turbopack عن تتبّع الملفات عند استعمال مسار ديناميكي، وأُزيل بتعليق `turbopackIgnore` على استدعاء `resolve`.
- `GET /api/spike` و`POST /api/spike` محلياً، مع استمرار البيانات بعد إعادة التشغيل.
- Docker: بناء متعدد المراحل بصورة `node:22.23.5-bookworm-slim`، والحاوية تعمل بمستخدم `node` (غير root)، وكتابة وقراءة وبقاء البيانات بعد إعادة تشغيل الحاوية على volume، ولا أخطاء في السجلات.

## ما فشل أو احتاج تجاوزاً (بيئة التطوير فقط)

- لم يفشل أي اختبار. أثناء بناء الصورة فشل `npm ci` داخل الحاوية مرتين (`Exit handler never called`) بسبب أن الحاوية لا تصل إلى بروكسي الجلسة ولا تثق بشهادته. التجاوز المستعمل محلياً فقط: `--network=host`، و`--build-arg` لبروكسي HTTPS، وملف CA منسوخ مؤقتاً إلى `certs/` (مُستبعد من git، وحُذف بعد البناء). في بيئة عادية لا تحتاج هذه الخطوات.

## أوامر التشغيل

```bash
cd spike/nextjs-sqlite
npm ci
npm run build
npm start            # يعمل على المنفذ 3100
curl -X POST -H 'content-type: application/json' -d '{"label":"اختبار"}' localhost:3100/api/spike
curl localhost:3100/api/spike
```

داخل Docker:

```bash
cd spike/nextjs-sqlite
docker build -t dhahab-spike:m0 .
docker volume create spike-data
docker run -d --name spike-run -p 3100:3100 -v spike-data:/data dhahab-spike:m0
curl localhost:3100/api/spike
```

إن كانت الشبكة تفرض بروكسي CA (مثل بيئة الجلسة)، انسخ ملف الشهادة إلى `certs/` ومرّر:

```bash
docker build --network=host \
  --build-arg NODE_EXTRA_CA_CERTS=/app/certs/ca-bundle.crt \
  --build-arg HTTPS_PROXY=<proxy-url> \
  -t dhahab-spike:m0 .
```

## ما لم يُختبر

- Caddy والنشر الفعلي (خارج نطاق M0.0).
- الكتابة المتزامنة من عدة عمليات على الملف نفسه (WAL مفعّل لكن لم يُختبر حمل).
