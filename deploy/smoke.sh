#!/bin/sh
# M2.2 (docs/migration-plan.md «M2: PR plan»): فحص صورة Docker المبنية. يشغّلها بحجم بيانات جديد وسر عشوائي، وينتظر /health، ثم يطلب
# الواجهة الجديدة على / و/app/ والقديمة على /old/ (منذ M4.0.1) ولوحة المنصة، ويتأكد أن ملفات public/ غير المخدومة تبقى 404، وأن العملية تعمل بالمستخدم node وتكتب القاعدة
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
check / 200 text/html
check /old/ 200 text/html # M4.0.1: القديمة على /old/ حتى M4.1
check /app/ 200 text/html
# M4.1.1: /admin يحوّل إلى اللوحة الجديدة، والقديمة على /old/admin حتى M4.1.2
[ "$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' "$base/admin")" = "302 $base/app/admin" ] || { echo "FAIL: /admin does not redirect to /app/admin"; exit 1; }
echo "ok   /admin -> 302 /app/admin"
check /app/admin 200 text/html
check /old/admin 200 text/html
check /sw.js 200 text/javascript
check /core.js 404 application/json
check /app/assets/missing.js 404 application/json
asset="$(curl -s "$base/app/" | grep -o '/app/assets/index-[A-Za-z0-9_-]*\.js' | head -n 1)"
[ -n "$asset" ] || { echo "FAIL: no script in /app/"; exit 1; }
# M4.0.1: / يخدم الواجهة الجديدة نفسها، و/old/ القديمة
[ "$(curl -s "$base/")" = "$(curl -s "$base/app/")" ] || { echo "FAIL: / is not the new app"; exit 1; }
curl -s "$base/old/" | grep -q 'const NAV=' || { echo "FAIL: /old/ is not the old app"; exit 1; }
echo "ok   / is the new app, /old/ the old one"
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
echo "SMOKE OK $img"
