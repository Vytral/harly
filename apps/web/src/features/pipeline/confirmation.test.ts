import { describe, expect, it } from "vitest";
import { createTranslator } from "next-intl";

import en from "../../../messages/en.json";
import { bulkDecisionConfirmCopy, decisionConfirmCopy } from "./confirmation";

const t = createTranslator({
  locale: "en",
  messages: en.labels.pipeline.confirmation,
}) as unknown as Parameters<typeof decisionConfirmCopy>[0];

describe("decision confirmation copy", () => {
  it("names the person and the job for a single application", () => {
    const copy = decisionConfirmCopy(t, "hired", 1, { name: "Ada Lovelace", job: "Engineer" });
    expect(copy.title).toBe("Mark Ada Lovelace’s application for Engineer as hired?");
    expect(copy.confirmLabel).toBe("Mark as hired");
  });

  it("counts the applications on the button when there is no single target", () => {
    expect(decisionConfirmCopy(t, "hired", 1).confirmLabel).toBe("Hire 1 application");
  });

  it("counts applications for a bulk decision", () => {
    expect(decisionConfirmCopy(t, "active", 3).title).toBe("Reactivate 3 applications?");
    expect(decisionConfirmCopy(t, "withdrawn", 2).tone).toBe("warning");
  });

  it("keeps the bulk hire and reject prompts", () => {
    expect(bulkDecisionConfirmCopy(t, "rejected", 2).tone).toBe("destructive");
    expect(bulkDecisionConfirmCopy(t, "hired", 1).title).toBe("Hire 1 application?");
  });
});
