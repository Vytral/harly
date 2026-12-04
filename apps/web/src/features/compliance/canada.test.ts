import { describe, expect, it } from "vitest";

import {
  CANADA_RULES,
  checkCanadianPosting,
  frenchShare,
  isCanadianPosting,
  parseCanadianProvince,
  resolveCanadianProvince,
  type CanadaPostingInput,
} from "./canada";

const ENGLISH_BODY =
  "<p>We are hiring a developer to join our team. You will build and improve the tools that our customers use every day, and you will work with the rest of the team to ship the features that matter. This posting is for an existing vacancy. Accommodation is available on request.</p>";

const base = (overrides: Partial<CanadaPostingInput> = {}): CanadaPostingInput => ({
  country: "CA",
  region: "ON",
  salaryMin: 90_000,
  salaryMax: 110_000,
  currency: "CAD",
  salaryPeriod: "annual",
  text: [ENGLISH_BODY],
  ...overrides,
});

const codes = (input: CanadaPostingInput) => checkCanadianPosting(input).map((issue) => issue.code);

describe("province detection", () => {
  it("reads codes and English or French names, with accents", () => {
    expect(parseCanadianProvince("ON")).toBe("ON");
    expect(parseCanadianProvince("ontario")).toBe("ON");
    expect(parseCanadianProvince("Québec")).toBe("QC");
    expect(parseCanadianProvince("Colombie-Britannique")).toBe("BC");
    expect(parseCanadianProvince("Prince Edward Island")).toBe("PE");
    expect(parseCanadianProvince("PEI")).toBe("PE");
    expect(parseCanadianProvince("Île-du-Prince-Édouard")).toBe("PE");
    expect(parseCanadianProvince("Texas")).toBeNull();
    expect(parseCanadianProvince("")).toBeNull();
  });

  it("falls back to the free-text location only for a Canadian job", () => {
    expect(resolveCanadianProvince({ country: "CA", location: "Toronto, ON" })).toBe("ON");
    expect(resolveCanadianProvince({ country: "CA", location: "Montréal, Québec" })).toBe("QC");
    expect(resolveCanadianProvince({ country: "CA", location: "Remote" })).toBeNull();
    expect(resolveCanadianProvince({ country: "US", region: "ON" })).toBeNull();
    expect(resolveCanadianProvince({ country: "", region: "Ontario" })).toBe("ON");
    expect(resolveCanadianProvince({ country: "", location: "Toronto, ON" })).toBeNull();
  });

  it("tells Canadian postings apart", () => {
    expect(isCanadianPosting({ country: "CA" })).toBe(true);
    expect(isCanadianPosting({ country: "DE" })).toBe(false);
    expect(isCanadianPosting({})).toBe(false);
  });

  it("checks nothing outside Canada or without a known province", () => {
    expect(checkCanadianPosting(base({ country: "US", region: "CA" }))).toEqual([]);
    expect(checkCanadianPosting(base({ region: null, location: null }))).toEqual([]);
    expect(checkCanadianPosting(base({ region: "AB", salaryMin: null, salaryMax: null }))).toEqual([]);
  });
});

describe("Ontario (ESA Part III.1, O. Reg. 476/24)", () => {
  it("passes a complete posting", () => {
    expect(checkCanadianPosting(base())).toEqual([]);
  });

  it("asks for the pay range", () => {
    expect(codes(base({ salaryMin: null, salaryMax: null }))).toEqual(["payRangeMissing"]);
  });

  it("flags an open-ended range", () => {
    expect(codes(base({ salaryMax: null }))).toEqual(["payRangeOpenEnded"]);
    expect(codes(base({ salaryMin: null }))).toEqual(["payRangeOpenEnded"]);
  });

  it("accepts a single figure", () => {
    expect(codes(base({ salaryMin: 100_000, salaryMax: 100_000 }))).toEqual([]);
  });

  it("flags a range wider than $50,000 a year, and accepts exactly $50,000", () => {
    expect(codes(base({ salaryMin: 80_000, salaryMax: 130_001 }))).toEqual(["payRangeTooWide"]);
    expect(codes(base({ salaryMin: 80_000, salaryMax: 130_000 }))).toEqual([]);
  });

  it("converts monthly and hourly pay before comparing", () => {
    expect(codes(base({ salaryPeriod: "monthly", salaryMin: 6_000, salaryMax: 11_000 }))).toEqual(["payRangeTooWide"]);
    expect(codes(base({ salaryPeriod: "hourly", salaryMin: 30, salaryMax: 60 }))).toEqual(["payRangeTooWide"]);
    expect(codes(base({ salaryPeriod: "hourly", salaryMin: 35, salaryMax: 45 }))).toEqual([]);
  });

  it("does not require a range above $200,000", () => {
    expect(codes(base({ salaryMin: null, salaryMax: 250_000 }))).toEqual([]);
    expect(codes(base({ salaryMin: 150_000, salaryMax: 250_000 }))).toEqual([]);
    expect(codes(base({ salaryMin: 200_001, salaryMax: null }))).toEqual([]);
    expect(codes(base({ salaryMin: 150_000, salaryMax: 200_000 }))).toEqual([]);
  });

  it("does not guess thresholds for another currency", () => {
    expect(codes(base({ currency: "USD", salaryMin: 50_000, salaryMax: 150_000 }))).toEqual([]);
    expect(codes(base({ currency: "USD", salaryMin: null, salaryMax: null }))).toEqual(["payRangeMissing"]);
  });

  it("flags a Canadian experience requirement in the text or in a question", () => {
    expect(codes(base({ text: [ENGLISH_BODY, "<p>Minimum 3 years of Canadian work experience.</p>"] }))).toEqual(["canadianExperience"]);
    expect(codes(base({ text: [ENGLISH_BODY, "Experience in Canada preferred."] }))).toEqual(["canadianExperience"]);
    expect(codes(base({ questionLabels: ["Do you have Canadian experience?"] }))).toEqual(["canadianExperience"]);
    expect(codes(base({ text: [ENGLISH_BODY, "Experience with Canadian tax rules"] }))).toEqual([]);
  });

  it("asks for an AI statement only when AI screens applicants", () => {
    expect(codes(base({ aiScreening: false }))).toEqual([]);
    expect(codes(base({ aiScreening: true }))).toEqual(["aiDisclosureMissing"]);
    expect(
      codes(base({ aiScreening: true, jobNotices: [{ kind: "aiInHiring", text: "We use AI." }] })),
    ).toEqual([]);
    expect(codes(base({ aiScreening: true, text: [ENGLISH_BODY, "We use artificial intelligence to screen applicants."] }))).toEqual([]);
    // an AI notice that only shows on the form is not "in the posting"
    expect(
      codes(base({ aiScreening: true, formNotices: [{ kind: "aiInHiring", text: "We use AI." }] })),
    ).toEqual(["aiDisclosureMissing"]);
  });

  it("notes a missing vacancy statement as information", () => {
    const issues = checkCanadianPosting(base({ text: ["<p>We are hiring a designer to join our team and make good things for our customers every day of the week.</p> Accommodation is available."] }));
    expect(issues).toEqual([
      { code: "vacancyStatementMissing", province: "ON", rule: "on-esa-8.5-vacancy", severity: "info" },
    ]);
  });

  it("asks for an accommodation notice, from the text or a notice", () => {
    const body = "<p>We are hiring a designer. This is a new position on our team. You will make good things.</p>";
    expect(codes(base({ text: [body] }))).toEqual(["accommodationNoticeMissing"]);
    expect(codes(base({ text: [body], formNotices: [{ kind: "accommodation", text: "x" }] }))).toEqual([]);
    expect(codes(base({ text: [body], jobNotices: [{ kind: "accommodation", text: "x" }] }))).toEqual([]);
  });

  it("finds the province in the location text", () => {
    expect(codes(base({ region: null, location: "Ottawa, ON", salaryMin: null, salaryMax: null }))).toEqual(["payRangeMissing"]);
  });
});

describe("British Columbia, Prince Edward Island and New Brunswick", () => {
  it.each(["BC", "PE", "NB"])("%s asks for a pay range but sets no width limit", (region) => {
    expect(codes(base({ region, salaryMin: null, salaryMax: null }))).toEqual(["payRangeMissing"]);
    expect(codes(base({ region, salaryMax: null }))).toEqual(["payRangeOpenEnded"]);
    expect(codes(base({ region, salaryMin: 20_000, salaryMax: 400_000 }))).toEqual([]);
    expect(codes(base({ region, salaryMin: null, salaryMax: null, currency: null, salaryPeriod: null }))).toEqual(["payRangeMissing"]);
  });

  it.each(["BC", "PE", "NB"])("%s flags a pay history question", (region) => {
    expect(codes(base({ region, questionLabels: ["What is your current salary?"] }))).toEqual(["payHistoryQuestion"]);
    expect(codes(base({ region, questionLabels: ["What are your salary expectations?"] }))).toEqual([]);
  });

  it("does not apply Ontario-only rules", () => {
    expect(codes(base({ region: "BC", aiScreening: true, text: ["Canadian experience required. Plenty of other words here to be a real posting."] }))).toEqual([]);
  });

  it("does not flag pay history in Ontario, where no ban was verified", () => {
    expect(codes(base({ questionLabels: ["What is your current salary?"] }))).toEqual([]);
  });
});

describe("Québec (Charter of the French language, Law 25)", () => {
  const french =
    "<p>Nous recherchons un développeur pour se joindre à notre équipe. Vous allez construire les outils que nos clients utilisent chaque jour et vous travaillerez avec les autres membres de l'équipe pour livrer les fonctionnalités qui comptent pour nous et pour eux.</p>";
  const qc = (overrides: Partial<CanadaPostingInput> = {}) => base({ region: "QC", text: [french], ...overrides });

  it("accepts a French posting with a privacy notice and no pay rule", () => {
    expect(codes(qc({ salaryMin: null, salaryMax: null, formNotices: [{ kind: "privacy", text: "x" }] }))).toEqual([]);
  });

  it("flags an English-only posting", () => {
    expect(codes(qc({ text: [ENGLISH_BODY], formNotices: [{ kind: "privacy", text: "x" }] }))).toEqual(["frenchPostingMissing"]);
  });

  it("accepts a bilingual posting", () => {
    expect(codes(qc({ text: [french, ENGLISH_BODY], formNotices: [{ kind: "privacy", text: "x" }] }))).toEqual([]);
  });

  it("does not judge a posting too short to tell", () => {
    expect(codes(qc({ text: ["Developer"], formNotices: [{ kind: "privacy", text: "x" }] }))).toEqual([]);
  });

  it("notes a language requirement other than French", () => {
    expect(codes(qc({ text: [french, "<p>Bilingual (French and English) required.</p>"], formNotices: [{ kind: "privacy", text: "x" }] }))).toEqual(["otherLanguageRequirement"]);
    expect(codes(qc({ text: [french, "Maîtrise de l'anglais exigé."], formNotices: [{ kind: "privacy", text: "x" }] }))).toEqual(["otherLanguageRequirement"]);
  });

  it("notes a missing privacy notice on the form, not on the job page only", () => {
    expect(codes(qc())).toEqual(["privacyNoticeMissing"]);
    expect(codes(qc({ jobNotices: [{ kind: "privacy", text: "x" }] }))).toEqual(["privacyNoticeMissing"]);
  });
});

describe("rule sources", () => {
  it("cites every rule an issue can point at, with a date and a primary-source link", () => {
    const allowed = /^https:\/\/(www\.ontario\.ca|www\.bclaws\.gov\.bc\.ca|www\.princeedwardisland\.ca|www2\.gnb\.ca|www\.legisquebec\.gouv\.qc\.ca)\//;
    for (const rule of Object.values(CANADA_RULES)) {
      expect(rule.url).toMatch(allowed);
      expect(rule.inForce).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(rule.citation.length).toBeGreaterThan(10);
    }
  });

  it("detects French text", () => {
    expect(frenchShare("Nous recherchons une personne pour notre équipe et vous serez avec nous dans un poste qui est au cœur de la vie de notre entreprise et de nos clients que nous servons")).toBeGreaterThan(0.8);
    expect(frenchShare("short")).toBeNull();
  });
});
