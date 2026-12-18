import { describe, expect, it } from "vitest";

import {
  getPublishBlockers,
  jobFormSchema,
  jobStatusSchema,
} from "./validation";

describe("jobFormSchema", () => {
  it("accepts valid input", () => {
    const result = jobFormSchema.safeParse({
      title: "Senior Engineer",
      employmentType: "full_time",
      workplaceType: "remote",
      description: "We are looking for a senior engineer to join our team.",
    });

    expect(result.success).toBe(true);
  });

  it("rejects an empty title", () => {
    const result = jobFormSchema.safeParse({ title: "   " });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.flatten().fieldErrors.title).toBeDefined();
    }
  });

  it("accepts public/internal visibility and leaves omitted visibility to the caller", () => {
    expect(jobFormSchema.parse({ title: "Public role", visibility: "public" }).visibility)
      .toBe("public");
    expect(jobFormSchema.parse({ title: "Internal role", visibility: "internal" }).visibility)
      .toBe("internal");
    expect(jobFormSchema.parse({ title: "Legacy caller" }).visibility).toBeUndefined();
    expect(jobFormSchema.safeParse({ title: "Invalid role", visibility: "private" }).success)
      .toBe(false);
  });

  it("creates a job with only a title (empty-instance minimum)", () => {
    // Mirrors what FormData yields for an untouched form: absent keys are null.
    const result = jobFormSchema.safeParse({
      title: "QA",
      slug: null,
      department: null,
      employmentType: null,
      workplaceType: null,
      education: null,
      evaluationMode: null,
      keywordsJson: null,
      description: null,
      contentSectionsJson: null,
      applicationQuestionsJson: null,
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.employmentType).toBe("full_time");
      expect(result.data.workplaceType).toBe("remote");
      expect(result.data.evaluationMode).toBe("balanced");
      expect(result.data.description).toBe("");
      expect(result.data.keywords).toEqual([]);
      expect(result.data.contentSections).toEqual([]);
      expect(result.data.education).toBeUndefined();
    }
  });

  it("does not require a description to save", () => {
    const result = jobFormSchema.safeParse({
      title: "Senior Engineer",
      description: "Short",
    });

    expect(result.success).toBe(true);
  });

  it("rejects invalid employment type", () => {
    const result = jobFormSchema.safeParse({
      title: "Senior Engineer",
      employmentType: "invalid",
      workplaceType: "remote",
      description: "We are looking for a senior engineer to join our team.",
    });

    expect(result.success).toBe(false);
  });

  it("rejects invalid workplace type", () => {
    const result = jobFormSchema.safeParse({
      title: "Senior Engineer",
      employmentType: "full_time",
      workplaceType: "invalid",
      description: "We are looking for a senior engineer to join our team.",
    });

    expect(result.success).toBe(false);
  });

  it("accepts optional fields as undefined", () => {
    const result = jobFormSchema.safeParse({
      title: "Senior Engineer",
      employmentType: "full_time",
      workplaceType: "remote",
      description: "We are looking for a senior engineer to join our team.",
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.department).toBeUndefined();
      expect(result.data.salaryMin).toBeUndefined();
    }
  });

  it("accepts optional fields with values", () => {
    const result = jobFormSchema.safeParse({
      title: "Senior Engineer",
      slug: "senior-platform-engineer",
      employmentType: "full_time",
      workplaceType: "remote",
      description: "We are looking for a senior engineer to join our team.",
      department: "Engineering",
      salaryMin: 100000,
      salaryMax: 200000,
      currency: "USD",
      salaryPeriod: "annual",
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.department).toBe("Engineering");
      expect(result.data.salaryMin).toBe(100000);
      expect(result.data.currency).toBe("USD");
      expect(result.data.slug).toBe("senior-platform-engineer");
    }
  });

  it("normalizes custom slug input", () => {
    const result = jobFormSchema.safeParse({
      title: "Senior Engineer",
      slug: "  Senior Platform Engineer!!  ",
      employmentType: "full_time",
      workplaceType: "remote",
      description: "We are looking for a senior engineer to join our team.",
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.slug).toBe("senior-platform-engineer");
    }
  });

  it("trims whitespace from string fields", () => {
    const result = jobFormSchema.safeParse({
      title: "  Senior Engineer  ",
      employmentType: "full_time",
      workplaceType: "remote",
      description: "  We are looking for a senior engineer.  ",
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.title).toBe("Senior Engineer");
    }
  });

  it("rejects salary min greater than max", () => {
    const result = jobFormSchema.safeParse({
      title: "Senior Engineer",
      employmentType: "full_time",
      workplaceType: "remote",
      description: "We are looking for a senior engineer to join our team.",
      salaryMin: 200000,
      salaryMax: 100000,
      currency: "USD",
      salaryPeriod: "annual",
    });

    expect(result.success).toBe(false);
  });

  it("requires currency and period when a salary amount is set", () => {
    const result = jobFormSchema.safeParse({
      title: "Senior Engineer",
      employmentType: "full_time",
      workplaceType: "remote",
      description: "We are looking for a senior engineer to join our team.",
      salaryMin: 100000,
    });

    expect(result.success).toBe(false);
  });

  it("rejects negative salary", () => {
    const result = jobFormSchema.safeParse({
      title: "Senior Engineer",
      employmentType: "full_time",
      workplaceType: "remote",
      description: "We are looking for a senior engineer to join our team.",
      salaryMin: -100,
    });

    expect(result.success).toBe(false);
  });
});

describe("jobStatusSchema", () => {
  it("accepts draft", () => {
    expect(jobStatusSchema.parse("draft")).toBe("draft");
  });

  it("accepts open", () => {
    expect(jobStatusSchema.parse("open")).toBe("open");
  });

  it("accepts closed", () => {
    expect(jobStatusSchema.parse("closed")).toBe("closed");
  });

  it("rejects invalid status", () => {
    expect(jobStatusSchema.safeParse("archived").success).toBe(false);
  });
});

describe("getPublishBlockers", () => {
  it("blocks an empty or placeholder-only job", () => {
    expect(getPublishBlockers({ description: "" })).toHaveLength(1);
    expect(
      getPublishBlockers({
        description:
          "<p>Describe the role, the team, and the impact this person will have.</p>",
      }),
    ).toHaveLength(1);
  });

  it("passes with a description or a filled section", () => {
    expect(
      getPublishBlockers({
        description: "<p>We are hiring a senior engineer.</p>",
      }),
    ).toEqual([]);
    expect(
      getPublishBlockers({
        description: "",
        contentSections: [{ id: "a", title: "Requirements", body: "<p>TS</p>" }],
      }),
    ).toEqual([]);
  });

  it("blocks sections containing only nonbreaking spaces", () => {
    expect(getPublishBlockers({ contentSections: [{ title: "Requirements", body: "<p>&nbsp;&#160;&#xA0;</p>" }] })).toHaveLength(1);
  });
});

describe("jobFormSchema: openings, pay period and screening questions", () => {
  const base = { title: "Engineer" };

  it("defaults to one opening and bounds the number", () => {
    const ok = jobFormSchema.parse(base);
    expect(ok.openings).toBe(1);
    expect(jobFormSchema.parse({ ...base, openings: "3" }).openings).toBe(3);
    expect(jobFormSchema.safeParse({ ...base, openings: "0" }).success).toBe(false);
    expect(jobFormSchema.safeParse({ ...base, openings: "501" }).success).toBe(false);
    expect(jobFormSchema.safeParse({ ...base, openings: "2.5" }).success).toBe(false);
  });

  it.each(["annual", "monthly", "hourly"])("accepts the %s pay period", (salaryPeriod) => {
    const result = jobFormSchema.safeParse({
      ...base,
      salaryMin: "20",
      salaryMax: "30",
      currency: "USD",
      salaryPeriod,
    });
    expect(result.success).toBe(true);
  });

  it("rejects an unknown pay period", () => {
    expect(
      jobFormSchema.safeParse({ ...base, salaryMin: "1", currency: "USD", salaryPeriod: "weekly" })
        .success,
    ).toBe(false);
  });

  it("reports a bad screening question instead of silently dropping it", () => {
    const result = jobFormSchema.safeParse({
      ...base,
      applicationQuestionsJson: JSON.stringify([
        { label: "Fine", type: "text" },
        { label: "", type: "text" },
      ]),
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.path).toEqual(["applicationQuestionsJson"]);
    }
  });

  it("reports malformed JSON and more than ten questions", () => {
    expect(
      jobFormSchema.safeParse({ ...base, applicationQuestionsJson: "{not json" }).success,
    ).toBe(false);
    const eleven = Array.from({ length: 11 }, (_, index) => ({ label: `Question ${index}`, type: "text" }));
    expect(
      jobFormSchema.safeParse({ ...base, applicationQuestionsJson: JSON.stringify(eleven) }).success,
    ).toBe(false);
  });

  it("reports two questions that would share an id", () => {
    const result = jobFormSchema.safeParse({
      ...base,
      applicationQuestionsJson: JSON.stringify([
        { label: "Why us?", type: "text" },
        { label: "Why us?", type: "textarea" },
      ]),
    });
    expect(result.success).toBe(false);
  });

  it("accepts an empty list", () => {
    expect(jobFormSchema.safeParse({ ...base, applicationQuestionsJson: "[]" }).success).toBe(true);
  });
});

describe("getPublishBlockers: apply-until date", () => {
  const now = new Date("2026-06-01T12:00:00.000Z");
  const content = { description: "<p>A real description of the role.</p>" };

  it("blocks a closing date that is already behind us", () => {
    expect(
      getPublishBlockers({ ...content, validThrough: new Date("2026-05-31T23:59:59.999Z") }, now),
    ).toEqual(["validThroughPast"]);
  });

  it("allows a future or missing date", () => {
    expect(getPublishBlockers({ ...content, validThrough: new Date("2026-06-02T00:00:00Z") }, now)).toEqual([]);
    expect(getPublishBlockers({ ...content, validThrough: null }, now)).toEqual([]);
  });

  it("reports both problems at once, content first", () => {
    expect(
      getPublishBlockers({ description: "", validThrough: new Date("2020-01-01") }, now),
    ).toEqual(["descriptionRequired", "validThroughPast"]);
  });
});
