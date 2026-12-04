import { spawn } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const runtime = fileURLToPath(new URL("./runtime.mjs", import.meta.url));
const shutdownTimeoutMs = 20_000;

function report(event, fields = {}) {
  console.error(JSON.stringify({ event, ...fields }));
}

function start(role, env) {
  // The serve role spawns the Next.js server. Signal the whole group even if
  // the runtime wrapper has already exited.
  const child = spawn(process.execPath, [runtime, role], {
    detached: true,
    env,
    stdio: "inherit",
  });
  const completed = new Promise((resolve) => {
    child.once("error", (error) => resolve({ role, error: error.code ?? "spawn_failed" }));
    child.once("exit", (code, signal) => resolve({ role, code, signal }));
  });
  return { child, completed };
}

function signalGroup({ child }, signal) {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH") report("runtime.signal_failed", { signal, error: error.code });
  }
}

async function supervise() {
  if (process.env.STORAGE_PROVIDER !== "s3") {
    report("runtime.configuration_invalid", { message: "STORAGE_PROVIDER must be s3." });
    return 1;
  }

  let stopping = false;
  let forced = false;
  let deadline;
  let processes = [];
  let certificateDirectory;

  function stop(signal = "SIGTERM") {
    if (stopping) return;
    stopping = true;
    for (const running of processes) signalGroup(running, signal);
    deadline = setTimeout(() => {
      forced = true;
      report("runtime.shutdown_timeout");
      for (const running of processes) signalGroup(running, "SIGKILL");
    }, shutdownTimeoutMs);
  }

  const terminate = () => stop();
  const interrupt = () => stop("SIGINT");
  process.on("SIGTERM", terminate);
  process.on("SIGINT", interrupt);
  try {
    const { HARLY_POSTGRES_CA_PEM: certificate, ...env } = process.env;
    if (certificate) {
      try {
        const pem = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;
        const certificates = certificate.match(pem);
        if (!certificates || certificate.replace(pem, "").trim()) {
          throw new Error("Expected a PEM certificate bundle.");
        }
        for (const entry of certificates) new X509Certificate(entry);
        certificateDirectory = await mkdtemp(join(tmpdir(), "harly-postgres-ca-"));
        env.NODE_EXTRA_CA_CERTS = join(certificateDirectory, "ca.pem");
        await writeFile(env.NODE_EXTRA_CA_CERTS, certificate, { mode: 0o600 });
      } catch {
        report("runtime.configuration_invalid", { message: "Unable to load HARLY_POSTGRES_CA_PEM." });
        return 1;
      }
    }
    if (stopping) return forced ? 1 : 0;

    const migration = start("migrate", env);
    processes = [migration];
    const result = await migration.completed;
    if (stopping) return forced ? 1 : 0;
    if (result.code !== 0) {
      report("runtime.migration_failed", result);
      return result.code || 1;
    }

    // The scheduler must reach this replica directly during startup and while
    // it serves requests independently of public ingress.
    env.HARLY_INTERNAL_URL = `http://127.0.0.1:${process.env.PORT ?? "3000"}`;
    processes = [start("serve", env), start("scheduler", env)];
    const completions = processes.map(({ completed }) => completed);
    const first = await Promise.race(completions);
    const unexpected = !stopping;
    if (unexpected) {
      report("runtime.role_exited", first);
      stop();
    }
    await Promise.all(completions);
    return unexpected || forced ? 1 : 0;
  } finally {
    clearTimeout(deadline);
    if (certificateDirectory) {
      await rm(certificateDirectory, { recursive: true, force: true }).catch(() => {
        report("runtime.certificate_cleanup_failed");
      });
    }
    process.off("SIGTERM", terminate);
    process.off("SIGINT", interrupt);
  }
}

process.exitCode = await supervise();
