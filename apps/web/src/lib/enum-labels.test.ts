import { describe, expect, it } from "vitest";

import en from "../../messages/en.json";
import { enumLabels, type EnumTranslator } from "./enum-labels";

/** A translator over the real English `labels.enums` catalog. */
const t: EnumTranslator = (key) => {
  const value = key
    .split(".")
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], en.labels.enums);
  if (typeof value !== "string") throw new Error(`missing message labels.enums.${key}`);
  return value;
};
const labels = enumLabels(t);

describe("enum labels", () => {
  it("labels every employment and workplace type from the catalog", () => {
    expect(labels.employmentType("full_time")).toBe("Full-time");
    expect(labels.employmentType("internship")).toBe("Internship");
    expect(labels.workplaceType("onsite")).toBe("On-site");
    expect(labels.workplaceType("hybrid")).toBe("Hybrid");
  });

  it("humanizes values outside the known set instead of failing", () => {
    expect(labels.employmentType("temporary_role")).toBe("Temporary role");
  });

  it("translates known sources whatever case they were stored in, keeps free text", () => {
    expect(labels.applicationSource("Referral")).toBe("Referral");
    expect(labels.applicationSource("linkedin")).toBe("LinkedIn");
    expect(labels.applicationSource("csv_import")).toBe("CSV import");
    expect(labels.applicationSource("public_form")).toBe("Career page");
    expect(labels.applicationSource("career_fair")).toBe("Career fair");
    expect(labels.applicationSource("Company website")).toBe("Company website");
  });

  it("orders the job meta line and does not repeat the workplace the location states", () => {
    expect(
      labels.jobMeta({
        department: "Engineering",
        location: "Remote (Americas)",
        workplaceType: "remote",
        employmentType: "full_time",
      }),
    ).toEqual(["Engineering", "Remote (Americas)", "Full-time"]);
    expect(
      labels.jobMeta({ location: "Berlin, Germany", workplaceType: "hybrid", employmentType: "contract" }),
    ).toEqual(["Berlin, Germany", "Hybrid", "Contract"]);
    expect(labels.jobMeta({ location: "Lisbon (on-site)", workplaceType: "onsite" })).toEqual([
      "Lisbon (on-site)",
    ]);
  });

  it("uses the workplace as the place when a job has no location", () => {
    expect(labels.jobPlace({ location: null, workplaceType: "remote" })).toBe("Remote");
    expect(labels.distinctWorkplace({ location: "Remote (Europe)", workplaceType: "remote" })).toBeNull();
  });
});
