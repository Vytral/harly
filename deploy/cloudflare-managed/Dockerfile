# Build context: the repository root.
FROM ghcr.io/vytral/harly:0.5.2@sha256:cf7399246a950c0863a49fd3a145ca14a06aa6932c1ccd3d372729436d6a4eda

COPY --chown=node:node deploy/cloudflare-managed/supervisor.mjs /app/supervisor.mjs

ENV STORAGE_PROVIDER=s3 HARLY_VERSION=0.5.2
ENTRYPOINT ["node", "/app/supervisor.mjs"]
CMD []
