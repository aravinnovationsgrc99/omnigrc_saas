# Stage 1: Build stage
FROM node:24-alpine AS builder
RUN apk add --no-cache openssl
WORKDIR /app

# Copy package manifests for layer caching
COPY package*.json ./
COPY packages/shared/package*.json ./packages/shared/
COPY apps/api/package*.json ./apps/api/

# Install build dependencies
RUN npm ci

# Copy source trees
COPY packages/shared ./packages/shared
COPY apps/api ./apps/api
COPY docs/cmp-templates ./docs/cmp-templates

# Build shared package, Prisma client, and NestJS API dist
RUN npm run build --workspace=packages/shared
RUN npx prisma generate --schema=apps/api/prisma/schema.prisma
RUN npm run build --workspace=apps/api

# Tools stage (retains devDependencies such as ts-node, plus data/, scripts/, and docs/demo/ for one-shot seeding)
FROM builder AS tools
COPY data ./data
COPY scripts ./scripts
COPY docs/demo ./docs/demo

# Prune devDependencies for production runtime, keeping Prisma CLI for one-off migration jobs
FROM builder AS prod-builder
RUN npm prune --production && npm install --no-save prisma@5.22.0

# Stage 2: Production runner stage (No source code / tests / .git)
FROM node:24-alpine AS runner
RUN apk add --no-cache openssl
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=4000

COPY package*.json ./

# Copy compiled shared package
COPY --from=prod-builder /app/packages/shared/package*.json ./packages/shared/
COPY --from=prod-builder /app/packages/shared/dist ./packages/shared/dist

# Copy compiled NestJS dist, PDF worker, Prisma schema/migrations, and docker-entrypoint.sh
COPY --from=prod-builder /app/apps/api/package*.json ./apps/api/
COPY --from=prod-builder /app/apps/api/dist ./apps/api/dist
COPY --from=prod-builder /app/apps/api/src/document-intelligence/pdf-parser.worker.js ./apps/api/dist/src/document-intelligence/pdf-parser.worker.js
COPY --from=prod-builder /app/apps/api/prisma ./apps/api/prisma
COPY --from=prod-builder /app/apps/api/docker-entrypoint.sh ./apps/api/docker-entrypoint.sh
COPY --from=builder /app/docs/cmp-templates ./docs/cmp-templates

# Copy production node_modules and generated secondary Consent Prisma client
COPY --from=prod-builder /app/node_modules ./node_modules
COPY --from=builder /app/apps/node_modules/@prisma/consent-client ./node_modules/@prisma/consent-client

RUN chmod +x /app/apps/api/docker-entrypoint.sh && mkdir -p /app/uploads/evidence && chown -R node:node /app/uploads

USER node

EXPOSE 4000
ENTRYPOINT ["/app/apps/api/docker-entrypoint.sh"]
CMD ["node", "apps/api/dist/src/main.js"]
