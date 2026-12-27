import { describe, expect, it } from "vitest";

import { workflowProblem } from "@harly/db/downgrade";

import { nextInRotation } from "./catalog/actions/assign_owner";
import { defaultSimulationFixture } from "./runtime/simulation-fixtures";
import { instantOf, waitUntilDeadline, WAIT_DATE_INVALID, WAIT_TOO_FAR } from "./runtime/wait-until";
import { simulate } from "./runtime/simulate";
import { validateGraphForPublish } from "./publish-validation";
import { getAutomationTool } from "./registry";
import type { WorkflowGraphV2, WorkflowNode } from "./definition/schema-v2";

const NEW_ACTIONS = ["assign_owner", "request_feedback", "notify_team", "send_scheduling_link"] as const;

const literal = (value: unknown) => ({ kind: "literal" as const, value: value as string });
const step = (actionType: (typeof NEW_ACTIONS)[number], input: Record<string, unknown> = {}): WorkflowNode => ({
  id: "step",
  type: "action",
  actionType,
  toolVersion: 1,
  failurePolicy: "stop",
  input: Object.fromEntries(Object.entries(input).map(([key, value]) => [key, literal(value)])),
});
const graphOf = (node: WorkflowNode): WorkflowGraphV2 => ({
  schemaVersion: 2,
  entryNodeId: "trigger",
  nodes: [{ id: "trigger", type: "trigger", event: "application.created" }, node, { id: "end", type: "end", result: "completed" }],
  edges: [
    { id: "a", source: "trigger", port: "next", target: node.id },
    { id: "b", source: node.id, port: node.type === "delay" ? "elapsed" : "success", target: "end" },
  ],
});
const issues = (node: WorkflowNode) =>
  validateGraphForPublish({ name: "Team", graph: graphOf(node) }, (type, version) => getAutomationTool(type, version));

describe("wait until a date", () => {
  it("reads an instant, a bare day and a wall time in the step's zone", () => {
    expect(instantOf("2027-03-01T10:00:00.000Z")?.toISOString()).toBe("2027-03-01T10:00:00.000Z");
    expect(instantOf("2027-03-01T10:00:00+02:00")?.toISOString()).toBe("2027-03-01T08:00:00.000Z");
    expect(instantOf("2027-03-01", "Europe/Madrid")?.toISOString()).toBe("2027-02-28T23:00:00.000Z");
    expect(instantOf("2027-07-01T09:00", "Europe/Madrid")?.toISOString()).toBe("2027-07-01T07:00:00.000Z");
    expect(instantOf("2027-03-01")?.toISOString()).toBe("2027-03-01T00:00:00.000Z");
  });

  it("moves a wall time that daylight saving skips to the first that exists", () => {
    // Santiago jumps from 00:00 to 01:00, so that day has no midnight.
    expect(instantOf("2026-09-06", "America/Santiago")?.toISOString()).toBe("2026-09-06T04:00:00.000Z");
    expect(instantOf("2027-03-28T02:30", "Europe/Madrid")?.toISOString()).toBe("2027-03-28T01:00:00.000Z");
  });

  it.each(["", "tomorrow", "2027-02-30", "2027-13-01", "2027-01-01T25:00", 5, null])("refuses %s", (value) => {
    expect(instantOf(value)).toBeNull();
    expect(waitUntilDeadline(value, 0, "UTC")).toEqual({ ok: false, code: WAIT_DATE_INVALID });
  });

  it("applies the offset as exact hours and stops at 180 days", () => {
    const now = new Date("2027-01-01T00:00:00Z");
    // Across the March change in Madrid, one day before is 24 hours, not the same clock time.
    const before = waitUntilDeadline("2027-03-28T10:00:00+02:00", -86_400_000, "Europe/Madrid", now);
    expect(before).toEqual({ ok: true, at: new Date("2027-03-27T08:00:00Z") });
    expect(waitUntilDeadline("2027-06-30T00:00:00Z", 0, "UTC", now)).toMatchObject({ ok: true });
    expect(waitUntilDeadline("2027-07-01T00:00:00Z", 0, "UTC", now)).toEqual({ ok: false, code: WAIT_TOO_FAR });
    expect(waitUntilDeadline("2020-01-01", 0, "UTC", now)).toMatchObject({ ok: true });
  });

  const delay = (extra: Record<string, unknown>) => ({ id: "step", type: "delay", mode: "until", ...extra }) as WorkflowNode;

  it("says what is missing before publishing", () => {
    expect(issues(delay({})).map((issue) => issue.code)).toContain("untilRequired");
    expect(issues(delay({ until: literal("soon") })).map((issue) => issue.code)).toContain("untilInvalid");
    expect(issues(delay({ until: literal("2027-01-01"), timeZone: "Mars/Base" })).map((i) => i.code)).toContain("timeZoneInvalid");
  });

  it("advances the dry run's clock to the date", () => {
    const node = delay({ until: { kind: "trigger", path: "interview.scheduledAt" }, offsetMs: -3_600_000 });
    const result = simulate({
      graph: graphOf(node),
      trigger: { interview: { scheduledAt: "2027-01-10T12:00:00Z" } },
      fixtures: { step: defaultSimulationFixture(node) },
      evaluateCondition: () => true,
      startedAt: "2027-01-10T08:00:00Z",
    });
    expect(result.type).toBe("finished");
    if (result.type !== "finished") return;
    expect(result.trace.find((row) => row.waitedMs !== undefined)?.waitedMs).toBe(3 * 3_600_000);
  });
});

describe("rotation order", () => {
  const all = new Set(["a", "b", "c"]);
  it("follows the ring and keeps the place of someone who left", () => {
    expect(nextInRotation(["c", "a", "b"], all, null, false)).toBe("c");
    expect(nextInRotation(["c", "a", "b"], all, "b", false)).toBe("c");
    expect(nextInRotation(["a", "b", "c"], new Set(["a", "c"]), "a", true)).toBe("c");
    expect(nextInRotation(["a", "c"], all, "b", true)).toBe("c");
    expect(nextInRotation(["a", "b"], new Set(), "a", true)).toBeNull();
  });
});

describe("new team steps in the builder", () => {
  it.each([
    ["assign_owner", { pool: "members" }, "Choose at least one member"],
    ["request_feedback", { reviewers: "members" }, "Choose at least one reviewer"],
    ["request_feedback", { dueInDays: 90 }, "60"],
    ["notify_team", { title: "Hi" }, "Choose who to notify"],
    ["send_scheduling_link", {}, ""],
  ] as const)("says what to fix in %s %o", (type, input, message) => {
    const found = issues(step(type, input));
    expect(found.length).toBeGreaterThan(0);
    expect(found.map((issue) => issue.message).join(" ")).toContain(message);
  });

  it("takes only fixed text as the note to reviewers", () => {
    const node = {
      ...step("request_feedback"),
      input: { note: { kind: "trigger" as const, path: "evaluation.summary" } },
    } as WorkflowNode;
    expect(issues(node).map((issue) => issue.code)).toContain("literalRequired");
  });

  it("has a simulated result that matches its contract", () => {
    for (const type of NEW_ACTIONS) {
      const outcome = defaultSimulationFixture(step(type));
      expect(outcome.status).toBe("succeeded");
      if (outcome.status !== "succeeded") continue;
      expect(getAutomationTool(type, 1)!.outputSchema.safeParse(outcome.output).success, type).toBe(true);
    }
  });
});

describe("going back to 0.6", () => {
  const problem = (node: WorkflowNode) =>
    workflowProblem({
      triggerEvent: "application.created",
      reentryPolicy: null,
      conditions: [],
      actions: [],
      graph: graphOf(node),
    });

  it.each(NEW_ACTIONS)("sets aside a workflow that uses %s", (type) => {
    expect(problem(step(type))).toEqual({ kind: "action", detail: type });
  });

  it("sets aside a wait until a date, and keeps the older waits", () => {
    expect(problem({ id: "step", type: "delay", mode: "until", until: literal("2027-01-01") })).toEqual({ kind: "waitMode", detail: "until" });
    expect(problem({ id: "step", type: "delay", mode: "duration", durationMs: 1000 })).toBeNull();
  });
});
