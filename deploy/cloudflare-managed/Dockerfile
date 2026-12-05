# Build context: the repository root.
FROM ghcr.io/vytral/harly:0.6.0@sha256:83005a1d1d3d73078892579a3c239c1e5792605155308fd37adcb67475e22bd2

COPY --chown=node:node deploy/cloudflare-managed/supervisor.mjs /app/supervisor.mjs

ENV STORAGE_PROVIDER=s3 HARLY_VERSION=0.6.0
ENTRYPOINT ["node", "/app/supervisor.mjs"]
CMD []
