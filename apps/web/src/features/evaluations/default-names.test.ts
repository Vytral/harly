import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";

import { buildStructuredCriteria, toDraftCriteria } from "@/lib/evaluation/criteria-builder";
import type { RulesInput } from "@/lib/evaluation/rules";

import de from "../../../messages/de.json";
import { criterionName } from "./default-names";

const t = createTranslator({ locale: "de", messages: de, namespace: "features.criteriaEditor.defaultNames" });

describe("criterionName", () => {
  const derived = buildStructuredCriteria({
    job: { title: "", description: "", requirements: "", experienceLevel: "senior", education: "Bachelor", keywords: [] },
  } as unknown as RulesInput);

  it("translates the derived names, before and after they are saved as a draft", () => {
    expect([...derived, ...toDraftCriteria(derived)].map((item) => criterionName(item, t))).toEqual([
      "Berufserfahrung", "Ausbildung", "Berufserfahrung", "Ausbildung",
    ]);
    expect(derived.map((item) => item.label)).toEqual(["Experience", "Education"]);
  });

  it("leaves names a person wrote for another kind of criterion", () => {
    expect(criterionName({ label: "Education", type: "skill" }, t)).toBe("Education");
    expect(criterionName({ label: "Python", type: "skill" }, t)).toBe("Python");
  });
});
