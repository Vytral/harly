# Build context: the repository root.
FROM ghcr.io/vytral/harly:0.6.5@sha256:7e0f4f7ba56a87d02afbda6a36c29b29981e54369c749129e54cf67173862beb

COPY --chown=node:node deploy/cloudflare-managed/supervisor.mjs /app/supervisor.mjs

ENV STORAGE_PROVIDER=s3 HARLY_VERSION=0.6.5
ENTRYPOINT ["node", "/app/supervisor.mjs"]
CMD []
