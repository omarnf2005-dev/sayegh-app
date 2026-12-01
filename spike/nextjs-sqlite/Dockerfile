# Dockerfile خاص بـ spike M0.0 فقط (لا يُستعمل في النشر الفعلي، ولا يعدّل deploy/Dockerfile).
# بيئات بوكيل مؤسسي تحتاج شهادة CA: ضع الملف في certs/ و مرّر --build-arg NODE_EXTRA_CA_CERTS=/app/certs/<file>.
FROM node:22.23.5-bookworm-slim AS deps
WORKDIR /app
ARG NODE_EXTRA_CA_CERTS=""
ENV NODE_EXTRA_CA_CERTS=${NODE_EXTRA_CA_CERTS}
COPY certs/ ./certs/
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM node:22.23.5-bookworm-slim AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx next build

FROM node:22.23.5-bookworm-slim AS run
WORKDIR /app
ENV NODE_ENV=production \
    HOSTNAME=0.0.0.0 \
    PORT=3100 \
    SPIKE_DB_PATH=/data/spike.db
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]
USER node
EXPOSE 3100
CMD ["node", "server.js"]
