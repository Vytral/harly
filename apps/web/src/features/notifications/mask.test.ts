import { describe, expect, it } from "vitest";

import { maskNotice } from "./mask";

const jane = { firstName: "Jane", lastName: "Doe", email: "jane.doe@example.test", phone: "+34 600 000 000" };
const HIDDEN = "[name hidden]";

const row = (title: string, body: string | null = null, copy?: unknown) => ({
  title,
  body,
  metadata: copy ? { copy, candidateId: "c" } : null,
});

describe("maskNotice", () => {
  it("replaces the values that are a name, even one the record no longer has", () => {
    const masked = maskNotice(
      row("x", null, { key: "candidateApplied", values: { candidateName: "Jane Former" } }),
      [],
      HIDDEN,
      true,
    );
    expect(masked.metadata).toMatchObject({
      copy: { values: { candidateName: HIDDEN } },
      candidateId: "c",
    });
  });

  it("takes the name and contact details out of free text", () => {
    const masked = maskNotice(
      row(
        "Jane replied",
        "DOE, Jane Doe: jane-doe-cv.pdf, jane.doe@example.test, +34 600 000 000",
        { key: "taskAssigned", values: { title: "Call Jane Doe", actor: "Sam", count: 2 } },
      ),
      [jane],
      HIDDEN,
      true,
    );
    expect(masked.title).toBe("[name hidden] replied");
    expect(masked.body).not.toMatch(/jane|600 000/i);
    expect(masked.metadata).toMatchObject({
      copy: { values: { title: "Call [name hidden]", actor: "Sam", count: 2 } },
    });
  });

  it("leaves words that only contain a name, and ordinary words", () => {
    const will = { firstName: "Will", lastName: "Do", email: null, phone: null };
    expect(maskNotice(row("Willow will do it"), [{ ...will, lastName: "Ng" }], HIDDEN, true).title).toBe("Willow will do it");
  });

  it("takes `name` and `recipient` only where they are the candidate's", () => {
    const values = (key: string, about: boolean) =>
      (
        maskNotice(row("x", null, { key, values: { name: "Weekly", recipient: "a@b.test" } }), [], HIDDEN, about)
          .metadata as unknown as { copy: { values: Record<string, string> } }
      ).copy.values;
    expect(values("scheduledReportFailing", false)).toEqual({ name: "Weekly", recipient: "a@b.test" });
    expect(values("candidateWithdrew", true)).toEqual({ name: HIDDEN, recipient: HIDDEN });
  });
});
