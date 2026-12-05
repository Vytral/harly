import { DurableObject } from "cloudflare:workers";

const heartbeatPath = "/api/health/ready";
const inactivityTimeout = 10 * 60_000;
const shutdownGrace = 25_000;
const missingOrigin = () => new Response("Harly is starting or temporarily unavailable.", {
  status: 503,
  headers: { "Cache-Control": "no-store", "Retry-After": "15" },
});

const requiredSettings = [
  "HARLY_URL", "HARLY_INITIAL_ADMIN_EMAIL", "HARLY_SETUP_SECRET", "DATABASE_URL",
  "BETTER_AUTH_SECRET", "AI_ENCRYPTION_KEY", "STORAGE_UPLOAD_SECRET", "CRON_SECRET",
  "S3_BUCKET", "S3_REGION", "S3_ENDPOINT", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY",
];

const optionalSettings = [
  "HARLY_POSTGRES_CA_PEM", "HARLY_ORG_NAME", "RESEND_API_KEY", "EMAIL_FROM", "METRICS_TOKEN",
  "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "MICROSOFT_CLIENT_ID",
  "MICROSOFT_CLIENT_SECRET", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET",
  "LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET", "SLACK_CLIENT_ID", "SLACK_CLIENT_SECRET",
  "ZOOM_CLIENT_ID", "ZOOM_CLIENT_SECRET", "ZOOM_WEBHOOK_URL",
];

function containerEnvironment(env) {
  const missing = requiredSettings.filter((name) => !env[name]?.trim());
  if (missing.length) throw new Error(`Required Harly settings are missing: ${missing.join(", ")}`);
  if (!URL.canParse(env.DATABASE_URL)) throw new Error("Invalid PostgreSQL endpoint.");
  const databaseUrl = new URL(env.DATABASE_URL);
  if (!["postgres:", "postgresql:"].includes(databaseUrl.protocol) ||
      databaseUrl.searchParams.get("sslmode") !== "verify-full") {
    throw new Error("Set DATABASE_URL to a direct or session PostgreSQL endpoint with sslmode=verify-full.");
  }

  const settings = Object.fromEntries(
    [...requiredSettings, ...optionalSettings]
      .filter((name) => typeof env[name] === "string")
      .map((name) => [name, env[name]]),
  );
  return {
    ...settings,
    STORAGE_PROVIDER: "s3",
    RATE_LIMIT_STORE: "database",
    HARLY_DB_POOL_MAX: "5",
    HARLY_DB_LOCK_POOL_MAX: "3",
    HARLY_DB_MAILBOX_LOCK_POOL_MAX: "2",
  };
}

async function stopContainer(container) {
  let timeout;
  try {
    const exited = container.monitor().catch(() => undefined);
    container.signal(15);
    await Promise.race([
      exited,
      new Promise((resolve) => { timeout = setTimeout(resolve, shutdownGrace); }),
    ]);
  } finally {
    clearTimeout(timeout);
    if (container.running) await container.destroy("Harly runtime settings changed");
  }
}

function appStub(env) {
  return env.HARLY_CONTAINER.getByName("production");
}

export class Harly extends DurableObject {
  #startup;
  #runtimeConfiguration;

  async #ensureRunning() {
    // Concurrent requests share the same startup. A stopped process can be
    // relaunched by the next request or the next scheduled invocation.
    this.#startup ??= this.#start().finally(() => { this.#startup = undefined; });
    return this.#startup;
  }

  async #start() {
    const container = this.ctx.container;
    if (!container) throw new Error("Harly has no configured Container.");
    const settings = containerEnvironment(this.env);
    const image = container.images.harly;
    // Cloudflare retains a running instance across some Worker updates.
    // Apply image and secret changes without persisting the actual values.
    const digest = await crypto.subtle.digest(
      "SHA-256", new TextEncoder().encode(JSON.stringify([image, settings])),
    );
    const desired = btoa(String.fromCharCode(...new Uint8Array(digest)));
    this.#runtimeConfiguration ??= await this.ctx.storage.get("runtimeConfiguration");
    if (container.running && this.#runtimeConfiguration !== desired) {
      await stopContainer(container);
    }
    if (!container.running) {
      container.start({ image, instance: "standard-1", env: settings, enableInternet: true });
      await this.ctx.storage.put("runtimeConfiguration", desired);
      this.#runtimeConfiguration = desired;
    }
    await container.setInactivityTimeout(inactivityTimeout);
    return container.getTcpPort(3000);
  }

  async fetch(request) {
    const port = await this.#ensureRunning();
    const target = new URL(request.url);
    target.protocol = "http:";
    return port.fetch(new Request(target, request));
  }

  async heartbeat() {
    const port = await this.#ensureRunning();
    const response = await port.fetch(`http://localhost${heartbeatPath}`, {
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error(`Harly readiness returned HTTP ${response.status}.`);
  }
}

export default {
  async fetch(request, env) {
    if (!URL.canParse(env.HARLY_URL)) return missingOrigin();
    const origin = new URL(env.HARLY_URL);
    const target = new URL(request.url);
    if (origin.protocol !== "https:") return missingOrigin();
    if (target.host !== origin.host) return new Response("Not found", { status: 404 });

    const headers = new Headers(request.headers);
    const clientIp = headers.get("CF-Connecting-IP");
    headers.delete("X-Forwarded-For");
    headers.delete("X-Forwarded-Host");
    if (clientIp) headers.set("X-Forwarded-For", clientIp);
    headers.set("X-Forwarded-Proto", origin.protocol.slice(0, -1));

    try {
      return await appStub(env).fetch(new Request(request, { headers }));
    } catch {
      // Never replay an incoming mutation when its origin response is unknown.
      return missingOrigin();
    }
  },

  scheduled(_event, env, ctx) {
    ctx.waitUntil(appStub(env).heartbeat());
  },
};
