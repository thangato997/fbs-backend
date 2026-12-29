# Stage 1: Install production dependencies + sequelize-cli (pinned to match package.json)
FROM node:26-alpine AS prod-deps
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
  && npm install --no-save --no-audit --no-fund sequelize-cli@6.6.5 \
  && npm cache clean --force

# Stage 2: Build TypeScript source
FROM node:26-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Stage 3: Production runtime image (runs migrations then starts server on port 8080)
FROM node:26-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    PORT=8080

COPY --chown=node:node --from=prod-deps /app/node_modules ./node_modules
COPY --chown=node:node package.json .sequelizerc.cjs ./
COPY --chown=node:node --from=builder /app/dist ./dist
COPY --chown=node:node src/locales ./src/locales
COPY --chown=node:node src/database/config.cjs ./src/database/config.cjs
COPY --chown=node:node src/database/migrations ./src/database/migrations
COPY --chown=node:node docs ./docs
COPY --chown=node:node docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x /app/docker-entrypoint.sh

USER node

EXPOSE 8080

HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/api/v1/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["./docker-entrypoint.sh"]
CMD ["node", "dist/server.js"]
