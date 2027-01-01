/**
 * How published automations evaluate, pinned against the 0.6.4 evaluator: every
 * catalogued and dead field, raw column paths a graph may name, and every
 * operator. The snapshot was written before the condition catalogue changed, so
 * a different line here is a change in what a published workflow does.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@harly/db", () => ({ db: {} }));

import { evaluateConditions, type ConditionContext } from "./conditions";
import type { LeafCondition, Operator } from "./schema";

const OPERATORS: Operator[] = [
  "eq", "ne", "gt", "gte", "lt", "lte", "in", "not_in", "includes",
  "starts_with", "ends_with", "contains", "is_set", "is_empty", "match_any", "regex",
];

const FIELDS = [
  "ai.recommendation", "ai.score", "ai.summary", "ai.evidenceCoverage", "ai.confidence",
  "application.currentStageId", "application.jobId", "application.source",
  "application.stageKind", "application.status", "application.ownerId",
  "application.appliedAt", "application.id", "application.candidateId",
  "candidate.email", "candidate.firstName", "candidate.headline", "candidate.lastName",
  "candidate.location", "candidate.tagLabels", "candidate.preferredEmailLocale",
  "candidate.experienceYears", "candidate.skills", "candidate.id", "candidate.unknown",
  "job.department", "job.employmentType", "job.experienceLevel", "job.location",
  "job.title", "job.workplaceType", "job.validThrough",
  "trigger.applicationId", "trigger.candidateId", "trigger.interview.id", "trigger.jobId",
  "trigger.toStageId", "trigger.toStageKind", "trigger.toStageName",
  "application.stage", "candidate.tags", "candidate.source", "job.seniority", "ai.tags",
];

const VALUES: LeafCondition["value"][] = [
  "", "interview", "VIP", " vip ", "Berlin", "stage-1", "user-1", "en", "2026-01-02",
  "^Ber", "3d", 0, 50, 85, 100, true, false, null, [], ["VIP"], ["interview", 85], [""],
];

const appliedAt = new Date("2026-01-02T00:00:00Z");

const CONTEXTS: Record<string, ConditionContext> = {
  full: {
    workspaceId: "ws",
    candidate: {
      id: "cand-1", email: "ada@example.test", firstName: "Ada", lastName: "Example",
      headline: "Engineer", location: "Berlin", preferredEmailLocale: "en",
      experienceYears: 0, skills: ["VIP"], tagLabels: ["VIP", "interview"],
    },
    application: {
      id: "app-1", candidateId: "cand-1", jobId: "job-1", currentStageId: "stage-1",
      stageKind: "interview", source: "LinkedIn", status: "active", ownerId: "user-1",
      appliedAt,
    },
    job: {
      title: "Engineer", department: "Product", location: "Berlin",
      employmentType: "full_time", workplaceType: "remote", experienceLevel: "Junior",
      validThrough: appliedAt,
    },
    ai: { score: 85, recommendation: "yes", summary: "Strong", evidenceCoverage: 100, confidence: 50 },
    trigger: {
      applicationId: "app-1", candidateId: "cand-1", jobId: "job-1", toStageId: "stage-1",
      toStageKind: "interview", toStageName: "Interview", interview: { id: "i-1" },
    },
  },
  empty: {
    workspaceId: "ws",
    candidate: {
      id: "cand-1", email: "", firstName: "  ", lastName: "", headline: null, location: null,
      preferredEmailLocale: null, experienceYears: null, skills: [], tagLabels: [],
    },
    application: {
      id: "app-1", candidateId: "cand-1", jobId: "job-1", currentStageId: null,
      stageKind: null, source: null, status: "active", ownerId: null, appliedAt: null,
    },
    job: {
      title: "", department: null, location: null, employmentType: null,
      workplaceType: null, experienceLevel: null, validThrough: null,
    },
    ai: { score: null, recommendation: "needs_information", summary: "", evidenceCoverage: 0, confidence: null },
    trigger: { toStageId: null, jobId: "" },
  },
  none: { workspaceId: "ws", candidate: null, application: null, job: null, ai: null, trigger: {} },
};

function rows(): string {
  const lines: string[] = [];
  for (const [name, context] of Object.entries(CONTEXTS)) {
    for (const id of FIELDS) {
      const dot = id.indexOf(".");
      const field = { kind: id.slice(0, dot), path: id.slice(dot + 1) } as LeafCondition["field"];
      for (const op of OPERATORS) {
        let plain = "";
        let negated = "";
        for (const value of VALUES) {
          const leaf: LeafCondition = { type: "leaf", field, op, value };
          plain += evaluateConditions([leaf], context).matched ? "1" : "0";
          negated += evaluateConditions([{ type: "not", child: leaf }], context).matched ? "1" : "0";
        }
        lines.push(`${name} ${id} ${op} ${plain} not:${negated}`);
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

describe("evaluation of published conditions", () => {
  it("is unchanged for every existing field and operator", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(rows()).toMatchFileSnapshot("./__fixtures__/condition-compat.txt");
  });
});
