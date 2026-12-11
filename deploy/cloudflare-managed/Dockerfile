# Build context: the repository root.
FROM ghcr.io/vytral/harly:0.6.2@sha256:123eee44abc982fc389664dde1023a825fd188691022f9f0ab0adb2cf052dba2

COPY --chown=node:node deploy/cloudflare-managed/supervisor.mjs /app/supervisor.mjs

ENV STORAGE_PROVIDER=s3 HARLY_VERSION=0.6.2
ENTRYPOINT ["node", "/app/supervisor.mjs"]
CMD []
