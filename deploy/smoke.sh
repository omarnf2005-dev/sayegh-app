#!/bin/sh
# M2.2 (docs/migration-plan.md «M2: PR plan»): فحص صورة Docker المبنية. يشغّلها بحجم بيانات جديد وسر عشوائي، وينتظر /health، ثم يطلب
# الواجهة الجديدة على / و/app/ ولوحة المنصة، ويتأكد أن الواجهة القديمة (حُذفت في M4.1.2) وملفاتها 404، وأن العملية تعمل بالمستخدم node وتكتب القاعدة
# في /data. لا نشر ولا شبكة خارجية. الاستعمال: sh deploy/smoke.sh <image>
set -eu
img="${1:?image}"; port="${SMOKE_PORT:-18787}"; name="dhahab-smoke-$$"
secret="$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker run -d --name "$name" -p "127.0.0.1:$port:8787" -e JWT_SECRET="$secret" -e TRUST_PROXY=0 "$img" >/dev/null # M2.4: الإنتاج يطلب TRUST_PROXY صريحاً
base="http://127.0.0.1:$port"; i=0
until [ "$(curl -s -o /dev/null -w '%{http_code}' "$base/health" || true)" = 200 ]; do
  i=$((i + 1)); if [ "$i" -gt 60 ]; then docker logs "$name"; echo "FAIL: /health did not answer"; exit 1; fi; sleep 0.5
done
check() { # path expected-status expected-content-type-prefix
  got="$(curl -s -o /dev/null -w '%{http_code} %{content_type}' "$base$1")"
  case "$got" in "$2 $3"*) echo "ok   $1 -> $got" ;; *) echo "FAIL $1 -> $got (want $2 $3)"; docker logs "$name"; exit 1 ;; esac
}
check /health 200 application/json
# Pilot prep: the migrate service of docker-compose.yml runs these from this same image
docker run --rm --entrypoint sh "$img" -c 'test -f lib/db/migrate-cli.ts && test -f bin/db-bootstrap.js && ls lib/db/migrations/*.sql >/dev/null && npm run 2>/dev/null | grep -q db:migrate:apply' || { echo "FAIL: the migrations are not in the image"; exit 1; }
echo "ok   migrations and bootstrap in the image"
check / 200 text/html
check /old/ 404 application/json # M4.1.2: القديمة حُذفت
check /app/ 200 text/html
# M4.1.1: /admin يحوّل إلى اللوحة الجديدة، والقديمة على /old/admin حُذفت في M4.1.2
[ "$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' "$base/admin")" = "302 $base/app/admin" ] || { echo "FAIL: /admin does not redirect to /app/admin"; exit 1; }
echo "ok   /admin -> 302 /app/admin"
check /app/admin 200 text/html
check /old/admin 404 application/json
check /sw.js 200 text/javascript
check /core.js 404 application/json
check /admin.html 404 application/json
check /app/assets/missing.js 404 application/json
asset="$(curl -s "$base/app/" | grep -o '/app/assets/index-[A-Za-z0-9_-]*\.js' | head -n 1)"
[ -n "$asset" ] || { echo "FAIL: no script in /app/"; exit 1; }
# M4.0.1: / يخدم الواجهة الجديدة نفسها
[ "$(curl -s "$base/")" = "$(curl -s "$base/app/")" ] || { echo "FAIL: / is not the new app"; exit 1; }
echo "ok   / is the new app"
# M4.1.3: CSP التطبيق على صفحاته، بلا نص مضمّن
for p in / /app/ /app/login; do
  csp="$(curl -s -D - -o /dev/null "$base$p" | tr -d '\r' | sed -n 's/^[Cc]ontent-[Ss]ecurity-[Pp]olicy: //p')"
  case "$csp" in "default-src 'none'; script-src 'self' https://accounts.google.com;"*) ;; *) echo "FAIL: no app CSP on $p ($csp)"; exit 1 ;; esac
  case "$csp" in *unsafe-*) echo "FAIL: unsafe in the CSP on $p"; exit 1 ;; esac
done
echo "ok   the app CSP on /, /app/ and /app/login"
check "$asset" 200 text/javascript
# M2.3: عامل الخدمة يخزّن الواجهة الجديدة وأصلها، وباسم ذاكرة من معرّف البناء إن مُرّر (SMOKE_BUILD_ID)
sw="$(curl -s "$base/sw.js")"
printf '%s' "$sw" | grep -q '"/app/"' || { echo "FAIL: /app/ not in the service worker shell"; exit 1; }
printf '%s' "$sw" | grep -qF "\"$asset\"" || { echo "FAIL: $asset not in the service worker shell"; exit 1; }
if [ -n "${SMOKE_BUILD_ID:-}" ]; then
  printf '%s' "$sw" | grep -qF "'dhahab-shell-$SMOKE_BUILD_ID'" || { echo "FAIL: build id not in the service worker"; exit 1; }
else
  printf '%s' "$sw" | grep -q "'dhahab-shell-w[0-9a-f]\{12\}'" || { echo "FAIL: no build id in the service worker"; exit 1; }
fi
echo "ok   /sw.js -> shell with /app/ and $asset"
[ "$(docker exec "$name" id -un)" = node ] || { echo "FAIL: not running as node"; exit 1; }
docker exec "$name" test -s /data/dhahab.db || { echo "FAIL: no database in /data"; exit 1; }
# R2: أمر إنشاء مالك المنصة في الصورة ويحمّل وحداته. بلا طرفية يرفض قبل أي كتابة، فلا يُنشأ مدير
ac="$(docker exec "$name" npm run -s admin:create -- smoke </dev/null 2>&1 || true)"
case "$ac" in *"(TTY)"*) echo "ok   admin:create is in the image (refuses without a terminal)" ;; *) echo "FAIL: admin:create: $ac"; exit 1 ;; esac
echo "SMOKE OK $img"
