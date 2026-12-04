import { bindings, defineConfig, defineContainer, exports, triggers } from "cf/config";
import * as entrypoint from "./worker.js" with { type: "cf-worker" };

const workerName = "harly";
const domain = process.env.HARLY_CLOUDFLARE_DOMAIN?.trim();
const container = defineContainer({
  name: workerName,
  schedulingPolicy: "durable-object",
  images: { harly: { dockerfile: "./Dockerfile", buildContext: "../.." } },
  ssh: { enabled: false },
});

export default defineConfig({
  containers: [container],
  worker: {
    name: workerName,
    compatibilityDate: "2026-11-23",
    entrypoint,
    workersDev: !domain,
    domains: domain ? [domain] : [],
    triggers: [triggers.scheduled({ schedule: "* * * * *" })],
    exports: { Harly: exports.durableObject({ storage: "sqlite", container }) },
    observability: { enabled: true },
    env: {
      HARLY_CONTAINER: bindings.durableObject({ worker: workerName, exportName: "Harly" }),
      HARLY_URL: bindings.secret(),
      HARLY_INITIAL_ADMIN_EMAIL: bindings.secret(),
      HARLY_SETUP_SECRET: bindings.secret(),
      DATABASE_URL: bindings.secret(),
      BETTER_AUTH_SECRET: bindings.secret(),
      AI_ENCRYPTION_KEY: bindings.secret(),
      STORAGE_UPLOAD_SECRET: bindings.secret(),
      CRON_SECRET: bindings.secret(),
      S3_BUCKET: bindings.secret(),
      S3_REGION: bindings.secret(),
      S3_ENDPOINT: bindings.secret(),
      S3_ACCESS_KEY_ID: bindings.secret(),
      S3_SECRET_ACCESS_KEY: bindings.secret(),
    },
  },
});
