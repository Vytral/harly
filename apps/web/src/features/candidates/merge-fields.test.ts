import { describe, expect, it } from "vitest";

import {
  conflictingFields,
  mergeSkills,
  resolveMergedProfile,
  type MergeProfile,
} from "./merge-fields";

const base: MergeProfile = {
  firstName: "Ada",
  lastName: "Lovelace",
  email: "ada@example.test",
  phone: null,
  address: null,
  location: null,
  linkedinUrl: null,
  githubUrl: null,
  websiteUrl: null,
  avatarUrl: null,
  headline: null,
  summary: null,
  timezone: null,
  preferredEmailLocale: null,
  experienceYears: null,
  skills: [],
  educationEntries: [],
  experienceEntries: [],
};

describe("candidate merge profile rules", () => {
  it("fills an empty survivor field from the duplicate and keeps the survivor's own values", () => {
    const keep = { ...base, phone: "+1 555 0100" };
    const merge = { ...base, phone: null, location: "London", headline: "Engineer" };
    const resolved = resolveMergedProfile(keep, merge);
    expect(resolved.phone).toBe("+1 555 0100");
    expect(resolved.location).toBe("London");
    expect(resolved.headline).toBe("Engineer");
  });

  it("flags only fields where both sides have different values", () => {
    const keep = { ...base, headline: "Engineer", location: "London", email: "ADA@example.test" };
    const merge = { ...base, headline: "Analyst", location: "London", email: "ada@example.test" };
    expect(conflictingFields(keep, merge)).toEqual(["headline"]);
  });

  it("takes the survivor's value on a conflict unless the duplicate's is chosen", () => {
    const keep = { ...base, headline: "Engineer", email: "ada@old.example" };
    const merge = { ...base, headline: "Analyst", email: "ada@new.example" };
    expect(resolveMergedProfile(keep, merge).headline).toBe("Engineer");
    const picked = resolveMergedProfile(keep, merge, { headline: "merge", email: "merge" });
    expect(picked.headline).toBe("Analyst");
    expect(picked.email).toBe("ada@new.example");
  });

  it("compares list fields by content", () => {
    const entry = [{ company: "Analytical Engines" }];
    expect(conflictingFields({ ...base, experienceEntries: entry }, { ...base, experienceEntries: [...entry] })).toEqual([]);
    expect(
      conflictingFields({ ...base, experienceEntries: entry }, { ...base, experienceEntries: [{ company: "Other" }] }),
    ).toEqual(["experienceEntries"]);
  });

  it("combines skills without duplicates", () => {
    expect(mergeSkills(["TypeScript", "SQL"], ["sql", "Go", " "])).toEqual(["TypeScript", "SQL", "Go"]);
  });
});
