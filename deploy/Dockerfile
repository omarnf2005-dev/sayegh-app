FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY *.js ./
COPY public ./public
ENV NODE_ENV=production PORT=8787 DB_FILE=/data/dhahab.db BACKUP_DIR=/data/backups ARCHIVE_DIR=/data/archives
VOLUME /data
EXPOSE 8787
USER node
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
