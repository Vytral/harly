import { CliError } from "./errors.js";
import { cliCommand } from "./invocation.js";
import { compose } from "./shell.js";

/** What the installed image reports; see packages/db/src/downgrade.ts. */
export type DowngradeReport = {
  state: "none" | "prepared" | "restored" | "dry-run";
  preparedAt?: string;
  changes: Record<string, number>;
  warnings: string[];
  skipped: string[];
};

export const downgradeActions = ["status", "check", "prepare", "restore"] as const;
export type DowngradeAction = (typeof downgradeActions)[number];

/**
 * Runs inside the image that is installed now, so the rules always match the
 * release that wrote the data. `run --no-deps` leaves `migrate` alone.
 */
export function runDowngrade(directory: string, action: DowngradeAction): DowngradeReport {
  const result = compose(directory, ["run", "--rm", "--no-deps", "-T", "app", "downgrade", action], {
    allowFailure: true,
  });
  const line = String(result.stdout ?? "").trim().split("\n").at(-1) ?? "";
  if (result.status !== 0 || !line.startsWith("{")) {
    throw new CliError(
      `Harly could not ${action} the downgrade; the database was not changed. ${String(result.stderr ?? "").trim().slice(-600)}`,
      1,
    );
  }
  return JSON.parse(line) as DowngradeReport;
}

export function describeDowngrade(report: DowngradeReport): string {
  return [
    `State: ${report.state}${report.preparedAt ? ` since ${report.preparedAt}` : ""}`,
    ...Object.entries(report.changes).map(([rule, n]) => `  ${rule}: ${n}`),
    ...report.warnings.map((warning) => `! ${warning}`),
    ...report.skipped.map((item) => `- not restored: ${item}`),
  ].join("\n");
}

export function assertPreparedForDowngrade(directory: string, current: string, target: string) {
  if (runDowngrade(directory, "status").state === "prepared") return;
  throw new CliError(
    `${target} is older than the data in this ${current} installation, and starting it now would block automations, fail queued email and ignore your stage email rules. ` +
      `Run ${cliCommand("downgrade check")} to see what changes, then ${cliCommand("downgrade prepare")}, then this command again.`,
    2,
  );
}

/**
 * Deletes what `prepare` set aside, for an installation that will stay on 0.6.
 * 0.6 has no code for this, so it goes to the database itself.
 */
export function discardDowngrade(directory: string) {
  const result = compose(
    directory,
    ["exec", "-T", "postgres", "sh", "-c", 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "drop schema if exists harly_rollback cascade"'],
    { allowFailure: true },
  );
  if (result.status !== 0) {
    throw new CliError(
      `Harly could not reach its database. Run this on it yourself: drop schema harly_rollback cascade; ${String(result.stderr ?? "").trim().slice(-400)}`,
      1,
    );
  }
}
