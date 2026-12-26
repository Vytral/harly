import { describe, expect, it } from "vitest";

import { collectApplyFormIssues } from "./apply-form-issues";

const none = {
  linksAfterProfile: false,
  questionIds: [],
  resumeError: null,
  fieldErrors: {},
  educationErrors: {},
  experienceErrors: {},
  questionErrors: {},
  selfIdErrors: {},
  consentError: null,
};
const targets = (input: Partial<Parameters<typeof collectApplyFormIssues>[0]>) =>
  collectApplyFormIssues({ ...none, ...input }).map((issue) => issue.target);

describe("collectApplyFormIssues", () => {
  it("reports nothing when the application is complete", () => {
    expect(targets({})).toEqual([]);
  });

  it("reports the missing resume, fields, questions and consent together, in page order", () => {
    expect(
      targets({
        consentError: "Agree",
        questionIds: ["q1", "q2"],
        questionErrors: { q2: ["Required"], q1: ["Required"] },
        fieldErrors: { coverLetter: ["Required"], email: ["Required"], phone: ["Required"] },
        resumeError: "Resume is required.",
      }),
    ).toEqual(["resumeFile", "email", "phone", "coverLetter", "q1", "q2", "applicationConsent"]);
  });

  it("follows where each template places the profile links", () => {
    const fieldErrors = { linkedinUrl: ["Required"], educationEntries: ["Add one"] };
    expect(targets({ fieldErrors })).toEqual(["linkedinUrl", "education-add-button"]);
    expect(targets({ fieldErrors, linksAfterProfile: true })).toEqual([
      "education-add-button",
      "linkedinUrl",
    ]);
  });

  it("points at the exact field inside an education or experience entry", () => {
    expect(
      targets({
        educationErrors: { a: { school: ["Required"] } },
        experienceErrors: { b: { title: ["Required"] } },
      }),
    ).toEqual(["education-school-a", "experience-title-b"]);
  });

  it("focuses the visible picker for the photo, not its hidden value", () => {
    expect(targets({ fieldErrors: { photoUrl: ["Required"] } })).toEqual(["photoFile"]);
  });
});
