# Build context: the repository root.
FROM ghcr.io/vytral/harly:0.6.3@sha256:d1cb7477fa9cd1fb71b4e5d2c8ed802d5161fac949260438aebc2870f1d6be7f

COPY --chown=node:node deploy/cloudflare-managed/supervisor.mjs /app/supervisor.mjs

ENV STORAGE_PROVIDER=s3 HARLY_VERSION=0.6.3
ENTRYPOINT ["node", "/app/supervisor.mjs"]
CMD []
