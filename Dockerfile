# Pinned to exact content; Dependabot proposes the newer ones, with their security fixes.
FROM node:24-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS deps
COPY package.json package-lock.json ./
# Exactly the locked versions; fails when the lock file is missing or does not match.
RUN npm ci --no-audit --no-fund

FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM base AS web
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
ENV DATA_DIR=/app/data
ENV BACKUP_DIR=/app/backups
ENV SECTOR_CONFIG_PATH=/app/sector.config.yaml

# Only the build needs the package managers, and their own packages often have known flaws.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*

# The app runs as `node` and may write only here: its own code belongs to root.
RUN mkdir -p /app/data /app/backups && chown node:node /app/data /app/backups
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/sector.config.yaml ./sector.config.yaml
COPY --from=builder /app/scripts/sync-daemon.mjs ./scripts/sync-daemon.mjs
COPY --from=builder /app/scripts/restore-backup.mjs ./scripts/restore-backup.mjs

USER node
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.js"]
