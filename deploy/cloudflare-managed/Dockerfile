# Build context: the repository root.
FROM ghcr.io/vytral/harly:0.6.6@sha256:17db74bcdd046671414658bdaef03554a71ae80c86eb2f4de619ccefdb430613

COPY --chown=node:node deploy/cloudflare-managed/supervisor.mjs /app/supervisor.mjs

ENV STORAGE_PROVIDER=s3 HARLY_VERSION=0.6.6
ENTRYPOINT ["node", "/app/supervisor.mjs"]
CMD []
