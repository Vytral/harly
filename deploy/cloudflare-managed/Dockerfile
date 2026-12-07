# Build context: the repository root.
FROM ghcr.io/vytral/harly:0.6.1@sha256:93154723d9061f680920cdcf2d53e6ea5e2927bdec628eb9e6a52566220a7c59

COPY --chown=node:node deploy/cloudflare-managed/supervisor.mjs /app/supervisor.mjs

ENV STORAGE_PROVIDER=s3 HARLY_VERSION=0.6.1
ENTRYPOINT ["node", "/app/supervisor.mjs"]
CMD []
