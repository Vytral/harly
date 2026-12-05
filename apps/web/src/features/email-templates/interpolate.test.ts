import { describe, expect, it } from "vitest";

import {
  findUnavailableVariables,
  findUnknownVariables,
  interpolateTemplate,
  interpolateTemplateHtml,
  TEMPLATE_VARIABLES_BY_TYPE,
  valuesForType,
  variablesForType,
} from "./interpolate";

describe("interpolateTemplate", () => {
  it("replaces a known variable", () => {
    expect(
      interpolateTemplate("Hi {{candidate_first_name}}!", {
        candidate_first_name: "Ava",
      }),
    ).toBe("Hi Ava!");
  });

  it("replaces repeated and multiple variables", () => {
    expect(
      interpolateTemplate(
        "{{candidate_first_name}}, the {{job_title}} role at {{company_name}}. Thanks {{candidate_first_name}}!",
        {
          candidate_first_name: "Ava",
          job_title: "Engineer",
          company_name: "Acme",
        },
      ),
    ).toBe("Ava, the Engineer role at Acme. Thanks Ava!");
  });

  it("supports the canonical offer review link variable", () => {
    expect(
      interpolateTemplate("Review your offer: {{offer_url}}", {
        offer_url: "https://harly.test/portal/applications/app-1",
      }),
    ).toBe("Review your offer: https://harly.test/portal/applications/app-1");
    expect(findUnknownVariables("{{offer_url}}")).toEqual([]);
  });

  it("supports the booking link variable used by autoscheduling", () => {
    expect(
      interpolateTemplate("Choose a time: {{booking_link}}", {
        booking_link: "https://cal.com/acme/interview?email=ava%40example.test",
      }),
    ).toBe("Choose a time: https://cal.com/acme/interview?email=ava%40example.test");
    expect(findUnknownVariables("{{booking_link}}")).toEqual([]);
  });

  it("tolerates whitespace inside braces", () => {
    expect(
      interpolateTemplate("Hi {{ candidate_first_name }}", {
        candidate_first_name: "Ava",
      }),
    ).toBe("Hi Ava");
  });

  it("replaces missing known values with empty string", () => {
    expect(interpolateTemplate("Hi {{candidate_first_name}}!", {})).toBe("Hi !");
  });

  it("leaves unknown variables literal", () => {
    expect(interpolateTemplate("Hi {{nope}}!", {})).toBe("Hi {{nope}}!");
  });

  it("ignores unclosed braces", () => {
    expect(
      interpolateTemplate("Hi {{candidate_first_name", {
        candidate_first_name: "Ava",
      }),
    ).toBe("Hi {{candidate_first_name");
  });

  it("never evaluates values (no injection)", () => {
    expect(
      interpolateTemplate("X {{candidate_first_name}}", {
        candidate_first_name: "{{job_title}}",
      }),
    ).toBe("X {{job_title}}");
  });

  it("matches variables case-insensitively", () => {
    expect(
      interpolateTemplate("Hi {{Candidate_First_Name}}!", {
        candidate_first_name: "Ava",
      }),
    ).toBe("Hi Ava!");
  });

  it("supports hyphens in variable names", () => {
    expect(
      interpolateTemplate("Hi {{candidate-first-name}}!", {
        candidate_first_name: "Ava",
      }),
    ).toBe("Hi Ava!");
  });

  it("supports dots in variable names", () => {
    expect(
      interpolateTemplate("Hi {{candidate.first.name}}!", {
        candidate_first_name: "Ava",
      }),
    ).toBe("Hi Ava!");
  });
});

describe("findUnknownVariables", () => {
  it("flags unknown keys once", () => {
    expect(
      findUnknownVariables("{{nope}} {{candidate_first_name}} {{nope}} {{bad_key}}"),
    ).toEqual(["nope", "bad_key"]);
  });

  it("returns empty for clean templates", () => {
    expect(findUnknownVariables("Hi {{candidate_full_name}}")).toEqual([]);
  });

  it("detects uppercase variable names as unknown", () => {
    expect(findUnknownVariables("{{Candidate_First_Name}}")).toEqual([
      "Candidate_First_Name",
    ]);
  });

  it("detects hyphenated variable names as unknown", () => {
    expect(findUnknownVariables("{{job-title}}")).toEqual(["job-title"]);
  });

  it("detects dotted variable names as unknown", () => {
    expect(findUnknownVariables("{{job.title}}")).toEqual(["job.title"]);
  });
});

describe("interpolateTemplateHtml", () => {
  it("escapes candidate-controlled values but keeps the author's markup", () => {
    expect(
      interpolateTemplateHtml("<p>Hi {{candidate_first_name}}</p>", {
        candidate_first_name: '<a href="https://evil.example.test">Ava</a>',
      }),
    ).toBe(
      "<p>Hi &lt;a href=&quot;https://evil.example.test&quot;&gt;Ava&lt;/a&gt;</p>",
    );
  });

  it("escapes ampersands and quotes so values stay inert inside attributes", () => {
    expect(
      interpolateTemplateHtml('<a href="{{portal_link}}">Open</a>', {
        portal_link: 'https://example.test/?a=1&b="2"',
      }),
    ).toBe('<a href="https://example.test/?a=1&amp;b=&quot;2&quot;">Open</a>');
  });
});

describe("variables available per template type", () => {
  it("offers only what the sender fills for that type", () => {
    const keys = (type: Parameters<typeof variablesForType>[0]) => variablesForType(type).map((v) => v.key);
    expect(keys("rejection")).toContain("portal_link");
    expect(keys("rejection")).not.toContain("stage_name");
    expect(keys("rejection")).not.toContain("booking_link");
    expect(keys("stage_change")).toContain("stage_name");
    expect(keys("offer")).toContain("offer_salary");
    expect(keys("interview_invite")).toContain("interview_date");
    expect(keys("general")).not.toContain("portal_link");
    // Nothing is offered that no type can fill.
    const offered = new Set(Object.keys(TEMPLATE_VARIABLES_BY_TYPE).flatMap((type) => keys(type as never)));
    expect(offered.has("booking_link")).toBe(false);
  });

  it("finds known variables a type would send blank", () => {
    expect(findUnavailableVariables("{{job_title}} {{booking_link}} {{stage_name}}", "rejection")).toEqual([
      "booking_link",
      "stage_name",
    ]);
    expect(findUnavailableVariables("{{Stage-Name}}", "offer")).toEqual(["Stage-Name"]);
    expect(findUnavailableVariables("{{job_title}} {{made_up}}", "rejection")).toEqual([]);
  });

  it("filters preview values so a preview shows what will be sent", () => {
    const values = { job_title: "Engineer", stage_name: "Interview", portal_link: "#" };
    expect(valuesForType("rejection", values)).toEqual({ job_title: "Engineer", portal_link: "#" });
    expect(interpolateTemplate("{{job_title}} / {{stage_name}}", valuesForType("rejection", values))).toBe(
      "Engineer / ",
    );
  });
});
