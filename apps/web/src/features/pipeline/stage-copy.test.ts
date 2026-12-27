import { readFileSync } from "node:fs";
import path from "node:path";

import { getTableColumns } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { jobStages, type JobStage } from "@harly/db";

import { copiedStageValues, STAGE_COLUMNS_NOT_COPIED, STAGE_COPIED_COLUMNS } from "./stage-copy";

const columns = Object.keys(getTableColumns(jobStages)).sort();

describe("stage copy and job duplication", () => {
  it("copies every job_stages column or excludes it with a reason", () => {
    const listed = [...STAGE_COPIED_COLUMNS, ...Object.keys(STAGE_COLUMNS_NOT_COPIED)].sort();
    expect(listed).toEqual(columns);
    expect(Object.values(STAGE_COLUMNS_NOT_COPIED).every((reason) => reason.length > 0)).toBe(true);
  });

  it("writes exactly the copied columns and keeps unknown settings keys", () => {
    const source = Object.fromEntries(columns.map((column) => [column, `source-${column}`])) as unknown as JobStage;
    source.emailConfig = { candidateUpdatesEnabled: false, somethingNewer: 1 };

    const copy = copiedStageValues(source, { workspaceId: "w", jobId: "j" });

    expect(Object.keys(copy).sort()).toEqual([...STAGE_COPIED_COLUMNS, "jobId", "workspaceId"].sort());
    expect(copy).toMatchObject({ workspaceId: "w", jobId: "j", emailConfig: source.emailConfig });
  });

  // Today a duplicated job gets the default stages and copies none. When it
  // starts copying them, it has to use the list above.
  it("lets job duplication copy stages only through copiedStageValues", () => {
    const source = readFileSync(path.join(__dirname, "../jobs/duplicate.ts"), "utf8");
    if (/\bjobStages\b|job_stages/.test(source)) expect(source).toContain("copiedStageValues");
  });
});
