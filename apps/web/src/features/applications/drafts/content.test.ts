import { describe, expect, it } from "vitest";

import { normalizeJobApplicationConfig } from "@/features/jobs/config";

import {
  describeForm,
  draftableAnswers,
  formVersion,
  hasChanges,
  parseDraftContent,
  reconcileDraft,
  type DraftContent,
} from "./content";

const question = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  type: "text",
  label: `Label ${id}`,
  required: false,
  ...extra,
});

const config = (questions: object[], extra: object = {}) =>
  normalizeJobApplicationConfig({ questions, ...extra });

const draftOf = (form: DraftContent["form"], answers: Record<string, string>): DraftContent => ({
  fields: {},
  answers,
  education: [],
  experience: [],
  form,
});

describe("what a draft may hold", () => {
  it("drops self-identification, consents, photo and CAPTCHA", () => {
    const parsed = parseDraftContent({
      fields: { firstName: "Sam", photoUrl: "/p.png" },
      answers: {},
      education: [],
      experience: [],
      form: { questions: {}, required: [], consent: "a" },
      selfId: { gender: "x" },
      selfIdentificationConsent: true,
      consentGiven: true,
      captcha: "token",
      photoUrl: "/p.png",
    });
    expect(parsed).toEqual({
      fields: { firstName: "Sam" },
      answers: {},
      education: [],
      experience: [],
      form: { questions: {}, required: [], consent: "a" },
    });
  });

  it("never takes the answer to a consent question", () => {
    const { questions } = config([question("a"), question("agree", { type: "consent", description: "I agree" })]);
    expect(draftableAnswers({ a: "yes", agree: "agree", coverLetter: "" }, questions)).toEqual({ a: "yes" });
  });

  it("refuses malformed and oversized content", () => {
    expect(parseDraftContent(null)).toBeNull();
    const answers = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`q${i}`, "x".repeat(9000)]));
    expect(parseDraftContent({ ...draftOf({ questions: {}, required: [], consent: "" }, answers) })).toBeNull();
  });
});

describe("a draft against a changed form", () => {
  const before = config([question("same"), question("reworded"), question("gone")]);
  const form = describeForm(before, "Privacy v1");

  it("keeps answers that still fit and says nothing", () => {
    const { content, changes } = reconcileDraft(draftOf(form, { same: "1", gone: "2" }), before, "Privacy v1");
    expect(content.answers).toEqual({ same: "1", gone: "2" });
    expect(hasChanges(changes)).toBe(false);
  });

  it("drops stale answers and reports what changed", () => {
    const after = config(
      [question("same"), question("reworded", { label: "Another" }), question("added", { required: true })],
      { sections: { personal: { phone: { visibility: "required" } } } },
    );
    const { content, changes } = reconcileDraft(
      draftOf(form, { same: "1", reworded: "old", gone: "2" }),
      after,
      "Privacy v2",
    );
    expect(content.answers).toEqual({ same: "1" });
    expect(changes).toEqual({
      changedQuestions: ["Another"],
      removedAnswers: 1,
      newRequired: ["phone", "added"],
      consentChanged: true,
    });
  });

  it("gives a different version to a different form or privacy text", () => {
    expect(formVersion(before, "v1")).toBe(formVersion(before, "v1"));
    expect(formVersion(before, "v1")).not.toBe(formVersion(before, "v2"));
    expect(formVersion(before, "v1")).not.toBe(formVersion(config([question("same")]), "v1"));
  });
});
