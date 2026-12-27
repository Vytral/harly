import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { defaultHiringComplianceSettings, type SelfIdentificationSettings } from "./config";
import {
  DECLINED,
  SELF_ID_CONSENT_FIELD,
  parseSelfIdAnswers,
  resolveSelfIdForm,
  selfIdFieldName,
  selfIdLanguageFor,
} from "./self-id-form";

const settings = (region: SelfIdentificationSettings["region"]): SelfIdentificationSettings => ({
  ...defaultHiringComplianceSettings.selfIdentification,
  enabled: true,
  region,
});

function parse(region: SelfIdentificationSettings["region"], answers: Record<string, string>, consent = true) {
  const form = resolveSelfIdForm(settings(region));
  if (!form) throw new Error("no form");
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(answers)) values[selfIdFieldName(key)] = value;
  if (consent) values[SELF_ID_CONSENT_FIELD] = "true";
  return parseSelfIdAnswers(form, (field) => values[field]);
}

describe("voluntary self-identification answers", () => {
  it("records nothing when every question is left blank", () => {
    expect(parse("us", {}, false)).toEqual({ ok: true, demographics: null });
  });

  it("accepts 'I don't wish to answer' without consent and stores it as declined", () => {
    const result = parse("us", { gender: DECLINED, hispanic: DECLINED, race: DECLINED, veteran: DECLINED }, false);
    expect(result).toEqual({
      ok: true,
      demographics: { gender: DECLINED, ethnicity: DECLINED, disability: null, veteranStatus: DECLINED },
    });
  });

  it("requires the consent box to share a real answer", () => {
    expect(parse("us", { gender: "female" }, false)).toMatchObject({ ok: false, error: "consentRequired" });
    expect(parse("us", { gender: "female" })).toMatchObject({ ok: true });
  });

  it("rejects an option that is not on the form", () => {
    expect(parse("us", { race: "klingon" })).toMatchObject({ ok: false, error: "invalidAnswer", field: "selfId__race" });
  });

  it("reports Hispanic or Latino ahead of race, as EEO-1 does", () => {
    expect(parse("us", { hispanic: "yes", race: "white" })).toMatchObject({ demographics: { ethnicity: "hispanic_latino" } });
    expect(parse("us", { hispanic: "no", race: "asian" })).toMatchObject({ demographics: { ethnicity: "asian" } });
  });

  it("maps the Canadian designated groups", () => {
    expect(parse("ca", { indigenous: "yes", visibleMinority: "no" })).toMatchObject({ demographics: { ethnicity: "indigenous" } });
    expect(parse("ca", { indigenous: "no", visibleMinority: "yes", disability: "has_disability" })).toMatchObject({
      demographics: { ethnicity: "visible_minority", disability: "has_disability" },
    });
  });

  it("offers a custom form only for topics that are on and have answers", () => {
    const custom = { ...settings("custom") };
    const form = resolveSelfIdForm(custom);
    expect(form?.questions.map((q) => q.key)).toEqual(["gender"]);
    expect(form?.officialWording).toBe(false);
    expect(resolveSelfIdForm({ ...custom, custom: { ...custom.custom, gender: { ...custom.custom.gender, enabled: false } } })).toBeNull();
  });
});

describe("self-identification data stays apart", () => {
  const root = path.resolve(__dirname, "../..");
  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((entry) => {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) return sources(full);
      return /\.(ts|tsx)$/.test(entry) && !/\.test\./.test(entry) ? [full] : [];
    });
  }

  it("is read only by the report, merge and the store", () => {
    const readers = sources(root)
      .filter((file) => /candidateDemographics|join candidate_demographics/.test(readFileSync(file, "utf8")))
      .map((file) => path.relative(root, file))
      .sort();
    expect(readers).toEqual([
      "features/candidates/lifecycle/privacy.ts",
      "features/compliance/self-id-store.ts",
      "features/reports/advanced.ts",
    ]);
  });

  it("is never referenced by AI, scoring, export or API code", () => {
    const offenders = sources(root)
      .filter((file) => /(^|\/)(ai|ai-chat|scoring|exports?|api)(\/|\.)|auto-score|evaluation/.test(path.relative(root, file)))
      .filter((file) => /compliance\/self-id|candidateDemographics|veteranStatus/.test(readFileSync(file, "utf8")))
      .map((file) => path.relative(root, file));
    expect(offenders).toEqual([]);
  });
});

describe("Canada preset in French", () => {
  const ca = settings("ca");

  it("picks French only for French locales", () => {
    expect(selfIdLanguageFor("fr")).toBe("fr");
    expect(selfIdLanguageFor("fr-CA")).toBe("fr");
    expect(selfIdLanguageFor("en")).toBe("en");
    expect(selfIdLanguageFor("pt-BR")).toBe("en");
    expect(selfIdLanguageFor(undefined)).toBe("en");
  });

  it("keeps English by default and for other locales", () => {
    expect(resolveSelfIdForm(ca)?.language).toBe("en");
    expect(resolveSelfIdForm(ca, "de")?.questions[1]?.label).toMatch(/Indigenous person/);
  });

  it("shows the official French definitions and French sources", () => {
    const form = resolveSelfIdForm(ca, "fr-CA");
    expect(form?.language).toBe("fr");
    expect(form?.questions.map((question) => question.key)).toEqual(["gender", "indigenous", "visibleMinority", "disability"]);
    const text = JSON.stringify(form);
    expect(text).toContain("autochtones Les Indiens, les Inuit et les Métis");
    expect(text).toContain("qui ne sont pas de race blanche ou qui n’ont pas la peau blanche");
    expect(text).toContain("aptitudes réduites pour exercer un emploi");
    expect(form?.sources[0]?.url).toContain("/fra/");
  });

  it("uses the same answer values in both languages", () => {
    const en = resolveSelfIdForm(ca)!;
    const fr = resolveSelfIdForm(ca, "fr")!;
    expect(fr.questions.map((q) => q.options.map((o) => o.value))).toEqual(en.questions.map((q) => q.options.map((o) => o.value)));
  });

  it("parses answers given on the French form", () => {
    const form = resolveSelfIdForm(ca, "fr")!;
    const answers: Record<string, string> = {
      [selfIdFieldName("indigenous")]: "yes",
      [selfIdFieldName("visibleMinority")]: "no",
      [selfIdFieldName("disability")]: "no_disability",
      [SELF_ID_CONSENT_FIELD]: "true",
    };
    expect(parseSelfIdAnswers(form, (field) => answers[field])).toEqual({
      ok: true,
      demographics: { gender: null, ethnicity: "indigenous", disability: "no_disability", veteranStatus: null },
    });
  });

  it("leaves other regions untouched", () => {
    expect(resolveSelfIdForm(settings("us"), "fr")?.language).toBe("en");
    expect(resolveSelfIdForm(settings("uk"), "fr")?.questions[0]?.label).toBe("What is your sex?");
  });
});
