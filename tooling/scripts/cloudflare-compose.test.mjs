import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../..", import.meta.url));
const compose = spawnSync("docker", ["compose", "version", "--short"], {
  encoding: "utf8",
});
const [major, minor, patch] = (compose.stdout ?? "")
  .trim().replace(/^v/, "").split(".").map(Number);
const supportsOverrides = compose.status === 0 &&
  (major > 2 || (major === 2 && (minor > 24 || (minor === 24 && patch >= 4))));

const baseFiles = ["-f", "compose.yaml", "-f", "deploy/cloudflare/compose.yaml"];
const externalFile = ["-f", "deploy/cloudflare/compose.external-db.yaml"];
const caFile = ["-f", "deploy/cloudflare/compose.postgres-ca.yaml"];
const externalUrl = "postgresql://harly:test@postgres.example.com:5432/harly?sslmode=verify-full";
const caPath = "/etc/ssl/example-provider.pem";

function resolveCompose(files, variables = {}) {
  return spawnSync("docker", [
    "compose", "--env-file", "deploy/cloudflare/.env.example",
    ...baseFiles, ...files, "config", "--format", "json",
  ], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      COMPOSE_PROFILES: "",
      BETTER_AUTH_SECRET: "fixture",
      AI_ENCRYPTION_KEY: "fixture",
      STORAGE_UPLOAD_SECRET: "fixture",
      CRON_SECRET: "fixture",
      HARLY_SETUP_SECRET: "fixture",
      POSTGRES_PASSWORD: "",
      HARLY_EXTERNAL_DATABASE_URL: "",
      CLOUDFLARE_TUNNEL_TOKEN: "fixture-token",
      ...variables,
    },
  });
}

test("Cloudflare Compose deployment", { skip: !supportsOverrides && "requires Docker Compose 2.24.4+" }, async (t) => {
  await t.test("uses a private origin and gates startup on bundled migrations", () => {
    const result = resolveCompose([], { POSTGRES_PASSWORD: "fixture" });
    assert.equal(result.status, 0, result.stderr);
    const { services, secrets } = JSON.parse(result.stdout);
    assert.deepEqual(Object.keys(services).sort(), ["app", "cloudflared", "migrate", "postgres", "scheduler"]);
    for (const service of Object.values(services)) {
      assert.equal(service.ports?.length ?? 0, 0);
    }
    assert.equal(services.migrate.depends_on.postgres.condition, "service_healthy");
    assert.equal(services.app.depends_on.migrate.condition, "service_completed_successfully");
    assert.equal(services.scheduler.depends_on.app.condition, "service_healthy");
    assert.equal(services.cloudflared.depends_on.app.condition, "service_healthy");
    assert.deepEqual(Object.keys(services.cloudflared.networks), ["tunnel"]);
    assert.deepEqual(Object.keys(services.app.networks).sort(), ["default", "tunnel"]);
    assert.deepEqual(Object.keys(services.postgres.networks), ["default"]);
    // Compose stages environment-sourced secrets inside the container.
    assert.ok(!services.cloudflared.read_only);
    assert.equal(secrets.cloudflare_tunnel_token.environment, "CLOUDFLARE_TUNNEL_TOKEN");
    assert.ok(services.cloudflared.secrets.some(({ source }) => source === "cloudflare_tunnel_token"));
    assert.doesNotMatch(result.stdout, /fixture-token/);
  });

  await t.test("a missing bundled database password stops startup with a clear message", () => {
    const result = resolveCompose([]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Set POSTGRES_PASSWORD/);
  });

  await t.test("requires an external URL and skips the bundled database", () => {
    const missing = resolveCompose(externalFile, { POSTGRES_PASSWORD: "unused" });
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /Set HARLY_EXTERNAL_DATABASE_URL/);

    const result = resolveCompose([...externalFile, ...caFile], {
      HARLY_EXTERNAL_DATABASE_URL: externalUrl,
      HARLY_POSTGRES_CA_FILE: caPath,
      POSTGRES_PASSWORD: "unused",
    });
    assert.equal(result.status, 0, result.stderr);
    const { services } = JSON.parse(result.stdout);
    assert.deepEqual(Object.keys(services).sort(), ["app", "cloudflared", "migrate", "scheduler"]);
    assert.deepEqual(services.migrate.depends_on ?? {}, {});
    for (const service of [services.app, services.migrate, services.scheduler]) {
      assert.equal(service.environment.DATABASE_URL, externalUrl);
      assert.ok(service.volumes.some(({ source, target, read_only }) =>
        source === caPath && target === service.environment.NODE_EXTRA_CA_CERTS && read_only));
    }
  });
});
