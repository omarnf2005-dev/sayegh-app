#!/bin/sh
# P8a.5 (docs/migration-plan.md «14. FX ثم P8a»، وdocs/user-guide.md ٦-ز): نسخة PostgreSQL اليومية، تشغّلها خدمة pgbackup في
# deploy/docker-compose.yml بصورة postgres:${PG_MAJOR}-alpine (فيها pg_dump وpg_restore بالنسخة الكبرى لخادم القاعدة، Supabase 15 أو 17:
# pg_dump يرفض خادماً أحدث منه، والنسخة من pg_dump أحدث لا تُستعاد في خادم أقدم). ولا تمسّ صورة التطبيق.
#   PGBACKUP_URL  سلسلة اتصال مباشرة أو بوضع الجلسة (المنفذ 5432)، لا مجمّع المعاملات (6543): pg_dump يحتاج جلسة كاملة.
#   BACKUP_DIR    المجلد المشترك مع التطبيق (/data/backups)، فتعرضه لوحة المنصة («النسخ الاحتياطي») وتنزّله.
#   BACKUP_KEEP   عدد النسخ اليومية الباقية (14).
#   BACKUP_EVERY  الثواني بين نسختين (86400).
#   BACKUP_REMOTE لا يُستعمل: النسخة المشفّرة خارج الخادم يرفعها التطبيق (L3، متغيرات OFFSITE_* في docs/operations.md) من المجلد نفسه، فيكتب تنبيهاً إن ضُبط.
# كل نسخة تُكتب باسم مؤقت، وتُفحص بـ pg_restore --list، ثم تأخذ اسمها dhahab-pg-YYYY-MM-DD.dump (يوم UTC). وفشل نسخة لا يوقف الخدمة.
set -eu
: "${PGBACKUP_URL:?PGBACKUP_URL is required (direct or session-mode connection, not the transaction pooler)}"
DIR="${BACKUP_DIR:-/data/backups}"
KEEP="${BACKUP_KEEP:-14}"
EVERY="${BACKUP_EVERY:-86400}"
case "$KEEP" in ''|*[!0-9]*|0) echo "BACKUP_KEEP must be a positive integer" >&2; exit 1 ;; esac
case "$EVERY" in ''|*[!0-9]*|0) echo "BACKUP_EVERY must be a positive integer of seconds" >&2; exit 1 ;; esac
mkdir -p "$DIR"

once() {
  day=$(date -u +%Y-%m-%d)
  out="$DIR/dhahab-pg-$day.dump"
  tmp="$DIR/.dhahab-pg-$day.dump.part"
  rm -f "$tmp"
  # كل خطوة بـ || return 1، لأن set -e لا يعمل داخل دالة تُستدعى في «once || …» (حلقة الخدمة)
  pg_dump -Fc --no-password -f "$tmp" -d "$PGBACKUP_URL" || return 1
  pg_restore --list "$tmp" > /dev/null || return 1
  mv -f "$tmp" "$out" || return 1
  # أحدث KEEP نسخة يومية بالاسم (التاريخ في الاسم)، وما سواها يُحذف؛ ولا يمسّ نسخ SQLite ولا ما قبل الاستعادة ولا المرفوعة
  ls -1 "$DIR" | grep -E '^dhahab-pg-[0-9]{4}-[0-9]{2}-[0-9]{2}\.dump$' | sort -r | tail -n +"$((KEEP + 1))" | while read -r f; do rm -f "$DIR/$f"; done
  if [ -n "${BACKUP_REMOTE:-}" ]; then echo "[pgbackup] BACKUP_REMOTE is not used: the app uploads the encrypted off-server copy (OFFSITE_* settings); nothing uploaded here" >&2; fi
  echo "[pgbackup] $(basename "$out") $(wc -c < "$out") bytes"
}

if [ "${1:-}" = "--once" ]; then once || { rm -f "$DIR"/.dhahab-pg-*.dump.part; exit 1; }; exit 0; fi
while true; do
  once || { rm -f "$DIR"/.dhahab-pg-*.dump.part; echo "[pgbackup] backup failed" >&2; }
  sleep "$EVERY"
done
