import { describe, expect, it } from "vitest";

import { WEBHOOK_CATALOG } from "./catalog";
import { WEBHOOK_EVENTS } from "./events";
import { jobReference } from "./filters";
import { JOB_SOURCES } from "./job-sources";

const names = (data: Record<string, unknown>) => {
  const { jobId, applicationId } = jobReference("x", data);
  return Boolean(jobId || applicationId);
};

describe("every webhook event says which job it is about", () => {
  it("declares a source for each event and no other", () => {
    expect(Object.keys(JOB_SOURCES).sort()).toEqual([...WEBHOOK_EVENTS].sort());
  });

  // The catalogue's examples are what the payload schema of each event accepts.
  it.each([...WEBHOOK_EVENTS])("%s carries what its source reads", (event) => {
    const data = WEBHOOK_CATALOG[event].data;
    const source = JOB_SOURCES[event];
    if (source === "data") expect(names(data)).toBe(true);
    if (source === "none") {
      expect(event === "webhook.received" || !names(data)).toBe(true);
      expect(JSON.stringify(data)).not.toMatch(/"(jobId|jobIds|applicationId|job|application|offer)":/);
    }
    if (source === "offer") expect(data).toHaveProperty("offer.id");
    if (source === "task") expect(data).toHaveProperty("task.id");
    if (source === "import") expect(data).toHaveProperty("runId");
    if (source === "run") expect(data).toHaveProperty("runId");
  });
});
