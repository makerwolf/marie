# The MARIE image: server, web build and migrations. Builds natively on amd64 and arm64.
# Build context is the repository root (see /.dockerignore).
FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /app
RUN corepack enable

# The two models of the text recognition (ADR-0059), fetched once and checked against their SHA-256. A stage of its own: an update of MARIE
# downloads nothing as long as the model list is the same.
FROM base AS ocr
COPY packages/extraction/ocr-models.json packages/extraction/
COPY scripts/fetch-ocr-models.mjs scripts/
RUN node scripts/fetch-ocr-models.mjs /ocr-models

FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm run web:build
# Only the package manifests, for the production install below.
RUN mkdir /manifests && cp package.json pnpm-lock.yaml pnpm-workspace.yaml /manifests/ \
  && for f in packages/*/package.json; do mkdir -p "/manifests/$(dirname "$f")" && cp "$f" "/manifests/$f"; done
# Besides dist, three packages read files next to it: the SQL migrations, the agent guides of the MCP server and the design tokens of the consent pages.
RUN for d in packages/*/dist packages/db/migrations packages/mcp-server/guides packages/shared-ui/tokens.css; do mkdir -p "/out/$(dirname "$d")" && cp -r "$d" "/out/$d"; done

FROM base AS runtime
# The PostgreSQL 18 client tools (pg_dump, pg_restore, psql) of the backup worker, from the PGDG repository (amd64 and arm64), at the major version of the
# `postgres` service. The download tools are removed again; the lists of apt are cleaned.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl gnupg \
  && install -d /usr/share/keyrings \
  && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc | gpg --dearmor -o /usr/share/keyrings/postgresql.gpg \
  && echo "deb [signed-by=/usr/share/keyrings/postgresql.gpg] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends postgresql-client-18 \
  && apt-get purge -y --auto-remove curl gnupg \
  && rm -rf /var/lib/apt/lists/*
# The release version (root package.json), passed by deploy/marie; the handover package names it.
ARG MARIE_VERSION=
ENV NODE_ENV=production MARIE_VERSION=$MARIE_VERSION
COPY --from=build /manifests ./
RUN pnpm install --prod --frozen-lockfile --filter "@marie/server..." && rm -rf /pnpm/store /root/.cache \
  && find node_modules/.pnpm/onnxruntime-web@*/node_modules/onnxruntime-web/dist -type f ! -name 'ort.wasm.bundle.min.mjs' ! -name 'ort-wasm-simd-threaded.wasm' ! -name 'ort-wasm-simd-threaded.mjs' -delete
# Compiled output of every workspace package, the SQL migrations and the web build.
COPY --from=build /out/ ./
COPY --from=ocr /ocr-models /app/ocr-models
# The models are Apache-2.0: the licence text and the notice travel with them.
COPY packages/extraction/ocr-models.LICENSE.txt packages/extraction/ocr-models.NOTICE.txt /app/ocr-models/
RUN mkdir -p /data/files /data/import /data/backups /data/update /data/diagnostics && chown -R node:node /data && chmod 700 /data/files /data/import /data/backups /data/diagnostics \
  && chmod 755 /data/update
ENV MARIE_BIND=0.0.0.0 MARIE_PORT=3940 MARIE_FILE_DIR=/data/files MARIE_OCR_DIR=/app/ocr-models MARIE_WEB_DIR=/app/packages/web/dist
USER node
EXPOSE 3940
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3940/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "packages/server/dist/serve.js"]
