# CI builds and scans it for linux/arm64 (the Pi); CD pushes that same image to
# ghcr.io/yuvalanteby/aura-backend (.github/workflows/backend-ci.yml, backend-cd.yml). No secrets: see deploy/.env.
FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
# better-sqlite3 ships prebuilt binaries but also a binding.gyp, which makes npm try to
# compile it (and fail: no Python or compiler in the slim image). No dependency needs its scripts.
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY src src
# prune keeps TypeScript because @nestjs/swagger lists it as an optional peer (for its unused
# plugin): a 26 MB Go binary the app never runs, and that the CVE scan flags. Drop it by hand.
RUN npm run build && npm prune --omit=dev \
  && rm -rf node_modules/typescript node_modules/@typescript

FROM node:26-slim
LABEL org.opencontainers.image.source="https://github.com/YuvalAnteby/AURA"
ENV NODE_ENV=production
ENV DB_PATH=/data/aura.db
WORKDIR /app
# Debian security fixes reach the archive before a new node:26-slim is published.
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/* \
  # /data holds the SQLite file; a named volume mounted here inherits this ownership.
  && mkdir /data && chown node:node /data \
  # The app only needs node; npm, npx and corepack are unused attack surface (and CVE scan noise).
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/dist dist
USER node
EXPOSE 3000
# The slim image has no curl; Node's fetch does the health probe.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/main.js"]
