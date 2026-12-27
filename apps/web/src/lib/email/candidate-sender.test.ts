import { describe, expect, it, vi } from "vitest";

import { automatedCandidateMail, OUTBOX_SENDER_CLASS } from "./candidate-sender";
import { OUTBOX_KINDS } from "./kinds";

vi.mock("@/features/email-templates/template-html.server", () => ({
  sanitizeTemplateHtml: (html: string) => html,
}));

describe("outbox sender classes", () => {
  it("classifies every outbox kind, so a new one is decided", () => {
    expect(Object.keys(OUTBOX_SENDER_CLASS).sort()).toEqual([...OUTBOX_KINDS.keys()].sort());
  });

  it("marks only mail to candidates that nobody wrote", () => {
    expect(automatedCandidateMail("pipeline.stage", { recipientLocale: "es" })).toEqual({
      automatedCandidateMail: { locale: "es" },
    });
    for (const kind of ["candidate.bulk", "interview.interviewer", "report.scheduled"]) {
      expect(automatedCandidateMail(kind, {})).toEqual({});
    }
  });
});
