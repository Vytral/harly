import { describe, expect, it } from "vitest";

import { subjectContextLine } from "@/components/ui/subject-row";

describe("subjectContextLine", () => {
  it("joins the job and the stage with a middle dot", () => {
    expect(subjectContextLine("Product designer", "Interview")).toBe(
      "Product designer · Interview",
    );
  });

  it("shows only the part that is present", () => {
    expect(subjectContextLine("Product designer", null)).toBe("Product designer");
    expect(subjectContextLine(undefined, "Screening")).toBe("Screening");
  });

  it("drops blank parts and returns null when nothing is left", () => {
    expect(subjectContextLine("  ", "")).toBeNull();
    expect(subjectContextLine(null, undefined)).toBeNull();
    expect(subjectContextLine("  Data analyst ", " Offer ")).toBe("Data analyst · Offer");
  });
});
