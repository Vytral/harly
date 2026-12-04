# Build context: the repository root.
FROM ghcr.io/vytral/harly:0.5.3@sha256:faea0af37381ce0929e353651f85188be56b1ecd7b55f86f282d2352bf0588ab

COPY --chown=node:node deploy/cloudflare-managed/supervisor.mjs /app/supervisor.mjs

ENV STORAGE_PROVIDER=s3 HARLY_VERSION=0.5.3
ENTRYPOINT ["node", "/app/supervisor.mjs"]
CMD []
