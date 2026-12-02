# اختبارات ذهبية (Golden) — M0.3

تسجّل مخرجات `engine.js` و`analytics.js` و`prices.js` على مدخلات ثابتة (وحدود وقيم شاذة)، وتقارنها بملفات JSON في `golden/fixtures/`.

- `npm test` يشغّلها **بالمقارنة فقط**. لا تكتب أي ملف افتراضياً.
- المدخلات حتمية: المنطقة الزمنية مثبّتة في `golden/lib.js`، و`now` ثابت، وبيانات المتجر تُولَّد ببذرة PRNG ثابتة. كل حالة تحمل `inputHash`، فإن تغيّرت المدخلات يظهر `INPUT DRIFT` بدل مقارنة المخرجات.
- تحديث اللقطات **صريح فقط**:

```bash
UPDATE_GOLDEN=1 node --disable-warning=ExperimentalWarning --test test10.js
git diff golden/fixtures/   # راجع كل فرق قبل الـ commit
```

أي فرق في `golden/fixtures/` يعني أن سلوكاً تغيّر. لا تحدّث اللقطة لإخفاء فشل قبل فهم سببه.

الملفات:
- `golden/lib.js`: الترميز الصريح (`undefined` و`NaN` و`-0` والأخطاء)، والمقارنة، والتحديث.
- `golden/cases-engine.js` و`golden/cases-analytics.js` و`golden/cases-prices.js`: تعريف الحالات.
- `golden/fixtures/*.json`: المخرجات المتوقعة.
- `test10.js`: نقطة الدخول التي يشغّلها `npm test`.
