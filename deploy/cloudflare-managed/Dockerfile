# Build context: the repository root.
FROM ghcr.io/vytral/harly:0.7.0@sha256:f305d6009090dd993bb01e5266492a70127707ada22a7cd2734abe201c207c5b

COPY --chown=node:node deploy/cloudflare-managed/supervisor.mjs /app/supervisor.mjs

ENV STORAGE_PROVIDER=s3 HARLY_VERSION=0.7.0
ENTRYPOINT ["node", "/app/supervisor.mjs"]
CMD []
