import { getTableColumns } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import * as schema from "@harly/db";

import {
  COPIED_JOB_COLUMNS,
  COPIED_STAGE_COLUMNS,
  JOB_TABLES,
  UNCOPIED_JOB_COLUMNS,
  UNCOPIED_STAGE_COLUMNS,
} from "./duplicate-coverage";

const tables = (Object.values(schema) as unknown[])
  .filter((value): value is PgTable => value instanceof PgTable)
  .map((table) => getTableConfig(table));

/** Every table that names a job or a pipeline stage. */
const jobOwned = tables
  .filter(
    (table) =>
      table.columns.some((column) => ["job_id", "stage_id"].includes(column.name)) ||
      table.foreignKeys.some((key) =>
        ["jobs", "job_stages"].includes(getTableConfig(key.reference().foreignTable).name),
      ),
  )
  .map((table) => table.name);

describe("what duplicating a job copies", () => {
  it("decides every table that points at a job or a stage", () => {
    expect(jobOwned.length).toBeGreaterThan(20);
    expect(jobOwned.filter((name) => !(name in JOB_TABLES))).toEqual([]);
    expect(Object.keys(JOB_TABLES).filter((name) => !jobOwned.includes(name))).toEqual([]);
  });

  it.each([
    ["jobs", schema.jobs, COPIED_JOB_COLUMNS, UNCOPIED_JOB_COLUMNS],
    ["job_stages", schema.jobStages, COPIED_STAGE_COLUMNS, UNCOPIED_STAGE_COLUMNS],
  ] as const)("decides every column of %s, once", (_name, table, copied, uncopied) => {
    const decided = [...copied, ...Object.keys(uncopied)];
    expect([...decided].sort()).toEqual(Object.keys(getTableColumns(table)).sort());
  });
});
