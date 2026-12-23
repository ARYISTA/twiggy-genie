# One image for the API, the MCP server, Genie and the web app. No secret is needed to build it.
FROM node:24-slim AS dataset
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY packages/contracts/package.json packages/contracts/
COPY packages/commerce/package.json packages/commerce/
COPY packages/genie/package.json packages/genie/
RUN npm ci --ignore-scripts
COPY packages packages
COPY scripts/fetch-data.ts scripts/
# Downloads the competition files and stops the build if any SHA-256 differs.
RUN node scripts/fetch-data.ts

FROM node:24-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DATASET_DIR=/app/data
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY packages/contracts/package.json packages/contracts/
COPY packages/commerce/package.json packages/commerce/
COPY packages/genie/package.json packages/genie/
RUN npm ci --omit=dev --ignore-scripts
COPY apps apps
COPY packages packages
COPY scripts/seed.ts scripts/start.ts scripts/
COPY --from=dataset /app/data data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/health/live`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "scripts/start.ts"]
