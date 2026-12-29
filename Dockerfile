# syntax=docker/dockerfile:1
FROM node:22-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/flap/package.json packages/flap/
COPY apps/server/package.json apps/server/
COPY apps/display/package.json apps/display/
COPY apps/admin/package.json apps/admin/
RUN --mount=type=cache,target=/root/.npm PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci
COPY tsconfig.json ./
COPY packages packages
COPY apps apps
RUN npm run build

# The server is one bundled file, so nothing else is needed from npm.
FROM node:22-alpine
RUN apk add --no-cache tzdata && mkdir /data && chown node:node /data
WORKDIR /app
COPY --from=build /src/apps/server/dist ./
ENV NODE_ENV=production SOLARI_DATA_DIR=/data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=4s --start-period=10s \
  CMD wget -qO /dev/null "http://127.0.0.1:${SOLARI_PORT:-8080}/api/v1/health" || exit 1
CMD ["node", "--enable-source-maps", "main.mjs"]
