import { defineCloudflareConfig } from "@opennextjs/cloudflare";

const config = defineCloudflareConfig();

// As in `next start`: what proxy.ts sets on a response wins over `headers()` in
// next.config.ts. OpenNext does the opposite unless told, which left the pages
// behind a secret link without `no-referrer` and `no-store` on Workers.
config.dangerous = { ...config.dangerous, middlewareHeadersOverrideNextConfigHeaders: true };

export default config;
