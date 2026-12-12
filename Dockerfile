# =============================================================================
# Stage 1: Build the SPA + bundle the server.
# =============================================================================
FROM node:26-alpine AS build

# corepack was removed from Node 25+ — install pnpm directly (pinned to the
# packageManager version in package.json).
RUN npm install -g pnpm@10.18.0
RUN apk add --no-cache build-base python3 && ln -sf python3 /usr/bin/python

WORKDIR /app

COPY package.json pnpm-lock.yaml .npmrc ./
ENV PNPM_CI=true
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build

# =============================================================================
# Stage 2: Production.
# =============================================================================
FROM node:26-alpine AS production

# corepack was removed from Node 25+ — install pnpm directly (pinned to the
# packageManager version in package.json).
RUN npm install -g pnpm@10.18.0
RUN apk add --no-cache build-base python3 && ln -sf python3 /usr/bin/python && npm install -g node-gyp

WORKDIR /app

COPY package.json pnpm-lock.yaml .npmrc ./
ENV PNPM_CI=true

# Ignore build scripts during install, then manually compile native modules
RUN pnpm install --frozen-lockfile --prod --ignore-scripts && \
    cd node_modules/.pnpm/better-sqlite3@*/node_modules/better-sqlite3 && \
    node-gyp rebuild

# Copy built artifacts from build stage
COPY --from=build /app/dist ./dist
# Prod boot loader: AppRole login → fetch secrets from OpenBao → revoke →
# exec the app. Dependency-free (node stdlib only). With BAO_ROLE_ID +
# BAO_SECRET_ID it fetches secret/brick/prod/*; without the pair it passes
# through to CMD untouched with a legacy-path warning (rollback path, D7).
COPY docker/prod-entrypoint.mjs ./docker/prod-entrypoint.mjs

RUN mkdir -p /app/data && chown node:node /app/data
VOLUME /app/data

ENV NODE_ENV=production
ENV PORT=5000

USER node
EXPOSE 5000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||5000)+'/api/healthz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

# The entrypoint wraps the CMD: with a bootstrap pair it fetches the prod
# secrets from OpenBao and execs the server with them in memory (revoking
# the token first); without one it passes through to this CMD untouched.
ENTRYPOINT ["node", "/app/docker/prod-entrypoint.mjs"]
CMD ["node", "dist/server.mjs"]
