# Build context: the repository root.
FROM ghcr.io/vytral/harly:0.6.4@sha256:287cca92c7e88b203cb446bfcfeedc0d84cccbd5ddcb358b1bf40ef5dc9881a1

COPY --chown=node:node deploy/cloudflare-managed/supervisor.mjs /app/supervisor.mjs

ENV STORAGE_PROVIDER=s3 HARLY_VERSION=0.6.4
ENTRYPOINT ["node", "/app/supervisor.mjs"]
CMD []
