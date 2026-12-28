import { describe, expect, it } from "vitest";

import en from "../../../messages/en.json";
import { maskNotice, NAME_KEYS } from "@/features/notifications/mask";

/**
 * "Review without names" knows which values of a notice are a candidate's name.
 * A new catalog entry with a name in it fails here until somebody says whose.
 */

/** `{name}` in these is a report, a workflow or a service, never a candidate. */
const NOT_A_PERSON = new Set([
  "scheduledReportFailing",
  "signatureDeclined",
  "signatureDeclinedWithReason",
  "integrationNeedsReconnect",
  "integrationFailing",
  "automationFailing",
  "automationUncertain",
  "automationApprovalRequested",
  "automationApprovalExpiring",
  "automationApprovalStuck",
]);

const entries = Object.entries(en.labels.notifications).flatMap(([key, value]) => {
  const names = [...new Set([...JSON.stringify(value).matchAll(/\{(candidate|candidateName|names|name)\b/g)].map((m) => m[1]!))];
  return names.length > 0 ? [{ key, names }] : [];
});

describe("names in team notices", () => {
  it("says whose every {name} is", () => {
    const undecided = entries
      .filter(({ key, names }) => names.includes("name") && !NAME_KEYS.has(key) && !NOT_A_PERSON.has(key))
      .map(({ key }) => key);
    expect(undecided).toEqual([]);
  });

  it.each(entries.filter(({ key }) => !NOT_A_PERSON.has(key)))("hides the name of $key", ({ key, names }) => {
    const values = Object.fromEntries(names.map((name) => [name, "Zelda Quill"]));
    const stored = maskNotice(
      { title: "Zelda Quill did something", body: null, metadata: { copy: { key, values } } },
      [{ firstName: "Zelda", lastName: "Quill", email: null, phone: null }],
      "Hidden",
      true,
    );
    expect(JSON.stringify(stored)).not.toMatch(/Zelda|Quill/);
  });
});
