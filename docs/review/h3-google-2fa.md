# H3: Google والتحقق الثنائي (المراجعة الهندسية 2027-01-01)

- الدخول بـ Google لمستخدم مفعّل له التحقق الثنائي يطلب الرمز (`TOTP_REQUIRED` بنص الدخول بكلمة المرور نفسه)، ثم يُرسل الرمز مع اعتماد
  Google نفسه. والرمز الخاطئ محاولة فاشلة في عدّاد الحساب، وخمس محاولات تقفله دقيقة.
- ربط Google في «حسابي» يطلب كلمة المرور الحالية، والرمز حين يكون التحقق الثنائي مفعّلاً، وينهي جلسات المستخدم الأخرى.
- فكّ الربط في «حسابي» بكلمة المرور (والرمز)، لمن له كلمة مرور وحده، وينهي الجلسات الأخرى.
- إعادة المالك تعيين كلمة مرور مستخدم تفكّ ربطه بـ Google.

## النصوص الجديدة (موافقة المالك الصريحة 2027-01-01 «أوافق عليها»)

| المفتاح | العربية | الكوردية |
|---|---|---|
| `account.49` (الزر) | فكّ الربط | لابردنی بەستن |
| `account.50` (رسالة النجاح) | تم فكّ ربط حساب Google | بەستنی هەژماری Google لابرا |
| `auth.google_unlinked_audit` (السجل) | فكّ ربط حساب Google | لابردنی بەستنی هەژماری Google |
| `auth.google_unlinked_by_reset` (السجل) | ربط Google أُلغي مع إعادة تعيين كلمة المرور | بەستنی Google لەگەڵ دانانەوەی وشەی نهێنی هەڵوەشێنرایەوە |

وباقي الرسائل والحقول نصوص موجودة: `auth.totp_required` و`auth.totp_wrong` و`auth.password_wrong` و`auth.forbidden` و`auth.locked`،
و`login.password` و`login.code`.

## السطران اللذان تغيّرا في الـ 412 (موافقة المالك الصريحة 2027-01-01 «أوافق»)

الربط صار يطلب كلمة المرور، فأخذ طلبا الربط في `test4.js` كلمة المرور. لا تتغيّر أي نتيجة متوقَّعة.

```diff
-  const link = await call('POST', '/auth/google/link', tok, { credential: mkTok({ sub: 'g-link', email: 'link@example.com' }) }); assert.equal(link.ok, true);
+  const link = await call('POST', '/auth/google/link', tok, { credential: mkTok({ sub: 'g-link', email: 'link@example.com' }), password: 'password-1' }); assert.equal(link.ok, true);
-  assert.equal((await call('POST', '/auth/google/link', stok, { credential: mkTok({ sub: 'g-link', email: 'link@example.com' }) })).error, 'EXISTS', 'same Google account cannot link two users of one store');
+  assert.equal((await call('POST', '/auth/google/link', stok, { credential: mkTok({ sub: 'g-link', email: 'link@example.com' }), password: 'seller-pass-1' })).error, 'EXISTS', 'same Google account cannot link two users of one store');
```

وخارج الـ 412: `test-pg/fixtures/routes.json` يأخذ المسار الجديد `POST /auth/google/unlink`، و`routes-table.test.js` عدد مسارات المتجر 78.
