# M2.2 (docs/migration-plan.md «M2: PR plan»): مرحلتان. الأولى تبني الواجهة الجديدة (Vite) إلى web/dist/، والثانية تشغّل الخادم كما كان
# (node server.js على المنفذ 8787، فلا يتغيّر Caddy ولا docker-compose.yml) مع حزم الإنتاج وحدها والواجهة المبنية.
# البناء والتشغيل في /app نفسه. و--ignore-scripts: لا تُشغَّل سكربتات تثبيت الحزم في الصورة.

# ---- البناء: الواجهة الجديدة ----
FROM node:22.23.5-alpine AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY web ./web
# M3.3.1: المحرك وحده من lib/ تستورده الواجهة (السعر المتوقع، خطة M3.3)، ويحرس test-pg/web-imports.test.js ألّا تستورد غيره
COPY lib/domain/engine.ts ./lib/domain/engine.ts
# L.13.2: وضمّ الكوردية والعربية في سطر (الفاتورة المطبوعة)، بلا استيراد كالمحرك
COPY lib/i18n/both.ts ./lib/i18n/both.ts
RUN npm run build:web

# ---- التشغيل ----
FROM node:22.23.5-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY *.js ./
COPY lib ./lib
# R2 (docs/security-review.md): bin/admin-create.js لإنشاء مالك المنصة داخل الحاوية (npm run admin:create)
COPY bin ./bin
COPY public ./public
COPY --from=web /app/web/dist ./web/dist
ENV NODE_ENV=production PORT=8787 DB_FILE=/data/dhahab.db BACKUP_DIR=/data/backups ARCHIVE_DIR=/data/archives
# M2.3: معرّف البناء لاسم ذاكرة عامل الخدمة (dhahab-shell-<id>)، يمرّره CI من commit البناء. وبلا قيمة يُشتق من بصمة manifest الواجهة.
ARG DHAHAB_BUILD_ID=
ENV DHAHAB_BUILD_ID=$DHAHAB_BUILD_ID
# /data يملكه node قبل VOLUME، فيرث المجلد المُنشأ للحجم ملكيته (كانت الصورة القديمة لا تُقلع: «unable to open database file»)
RUN mkdir -p /data && chown node:node /data
VOLUME /data
EXPOSE 8787
USER node
# SEC-C1 (eng-review 2027-01-01): no __proto__ accessor in the server process, a second line of defence against prototype pollution
CMD ["node", "--disable-warning=ExperimentalWarning", "--disable-proto=delete", "server.js"]
