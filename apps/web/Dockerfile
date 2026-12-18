# Stage 1: Build stage
FROM node:24-alpine AS builder
WORKDIR /app

# Copy package manifests for monorepo resolution
COPY package*.json ./
COPY packages/shared/package*.json ./packages/shared/
COPY apps/web/package*.json ./apps/web/

# Install build dependencies
RUN npm ci

# Copy source trees
COPY packages/shared ./packages/shared
COPY apps/web ./apps/web

# Proxy browser API calls via Next.js /api rewrite (INTERNAL_API_URL) so Web works both behind nginx and standalone
ENV NEXT_PUBLIC_API_URL="/api"
ARG DEMO_MODE=false
ENV DEMO_MODE=$DEMO_MODE
ENV NEXT_PUBLIC_DEMO_MODE=$DEMO_MODE

# Build shared package and Next.js standalone web application
RUN npm run build --workspace=packages/shared
RUN npm run build --workspace=apps/web

# Stage 2: Production standalone runner stage (No TS/TSX source code / .git)
FROM node:24-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

# Copy Next.js standalone server, public assets (including /sdk/consent.js), and static bundle traces
COPY --from=builder /app/apps/web/.next/standalone ./
COPY --from=builder /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder /app/apps/web/public ./apps/web/public

USER node

EXPOSE 3000
CMD ["node", "apps/web/server.js"]
