import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";

import * as schema from "@harly/db";

import { LIFECYCLE_PROCESSES, type LifecycleProcess } from "./contract";
import { declaredTables, undeclared } from "./coverage.test-support";
import { CANDIDATE_LIFECYCLE } from "./registry";

// Only the declarations are read; the module behind this hook needs a server.
vi.mock("@/features/ai-chat/data", () => ({ deleteConversationsForCandidate: vi.fn() }));

const drizzleTables = (Object.values(schema) as PgTable[])
  .filter((value) => (value as unknown) instanceof PgTable)
  .map((table) => getTableConfig(table));

const HOOKS: Record<LifecycleProcess, readonly string[]> = {
  merge: ["merge"],
  anonymize: ["purge", "anonymize", "anonymizeExtended"],
  erase: ["erase"],
  export: ["export"],
};

describe("candidate lifecycle registry", () => {
  it("declares every table of the schema that names a candidate, an application or an address", () => {
    const columns = drizzleTables.flatMap((table) =>
      table.columns.map((column) => ({ table: table.name, column: column.name })),
    );
    expect(columns.length).toBeGreaterThan(500);
    expect(undeclared(columns)).toEqual([]);
  });

  it("finds a table nobody declared", () => {
    expect(
      undeclared([
        { table: "new_table", column: "candidate_id" },
        { table: "other_table", column: "application_id" },
        { table: "third_table", column: "target_type" },
        { table: "fourth_table", column: "to_email" },
        { table: "fifth_table", column: "workspace_id" },
      ]),
    ).toEqual(["new_table.candidate_id", "other_table.application_id", "third_table.target_type", "fourth_table.to_email"]);
  });

  it("declares each table once, with a real name and a reason where one is due", () => {
    const names = new Set(drizzleTables.map((table) => table.name));
    const all = CANDIDATE_LIFECYCLE.flatMap((domain) => Object.keys(domain.tables));
    expect(all.filter((name, index) => all.indexOf(name) !== index)).toEqual([]);
    expect(all.filter((name) => !names.has(name))).toEqual([]);
    for (const [name, treatments] of declaredTables()) {
      expect(Object.keys(treatments).sort(), name).toEqual([...LIFECYCLE_PROCESSES].sort());
      for (const treatment of Object.values(treatments)) {
        if (treatment === "handled") continue;
        expect(Object.values(treatment)[0]!.length, name).toBeGreaterThan(5);
      }
    }
  });

  it("has a hook for everything a domain says it handles", () => {
    const missing = CANDIDATE_LIFECYCLE.filter((domain) => domain.domain !== "candidate").flatMap((domain) =>
      Object.entries(domain.tables).flatMap(([table, treatments]) =>
        LIFECYCLE_PROCESSES.filter(
          (process) => treatments[process] === "handled" && !HOOKS[process].some((hook) => hook in domain),
        ).map((process) => `${table}: ${process}`),
      ),
    );
    expect(missing).toEqual([]);
  });
});
