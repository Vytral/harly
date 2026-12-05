import { describe, expect, it } from "vitest";

import {
  attributionQuery,
  hostOf,
  knownSourceKey,
  readAttribution,
  resolveApplicationSource,
} from "./application-attribution";

function fromQuery(query: string, siteHost = "careers.example.test") {
  const params = new URLSearchParams(query);
  return readAttribution((name) => params.get(name), { siteHost });
}

describe("hostOf", () => {
  it("reads hosts from URLs and bare domains", () => {
    expect(hostOf("https://www.LinkedIn.com/jobs/view/1")).toBe("linkedin.com");
    expect(hostOf("blog.example.test")).toBe("blog.example.test");
    expect(hostOf("career fair")).toBeNull();
    expect(hostOf("")).toBeNull();
  });
});

describe("knownSourceKey", () => {
  it("matches names in any case or spacing", () => {
    expect(knownSourceKey("LinkedIn")).toBe("linkedin");
    expect(knownSourceKey("linkedin_jobs")).toBe("linkedin");
    expect(knownSourceKey("ChatGPT.com")).toBe("chatgpt");
    expect(knownSourceKey("Get on Board")).toBe("getonboard");
    expect(knownSourceKey("twitter")).toBe("x");
  });

  it("matches country domains", () => {
    expect(knownSourceKey("www.google.cl")).toBe("google");
    expect(knownSourceKey("cl.indeed.com")).toBe("indeed");
    expect(knownSourceKey("l.facebook.com")).toBe("facebook");
    expect(knownSourceKey("lnkd.in")).toBe("linkedin");
  });

  it("returns null for unknown values", () => {
    expect(knownSourceKey("career fair")).toBeNull();
    expect(knownSourceKey("blog.example.test")).toBeNull();
  });
});

describe("resolveApplicationSource", () => {
  it("prefers the source parameter", () => {
    expect(resolveApplicationSource(fromQuery("utm_source=linkedin&referrer=google.com"))).toBe("linkedin");
    expect(resolveApplicationSource(fromQuery("ref=whatsapp"))).toBe("whatsapp");
    expect(resolveApplicationSource(fromQuery("gh_src=Indeed"))).toBe("indeed");
  });

  it("keeps unknown sources readable", () => {
    expect(resolveApplicationSource(fromQuery("utm_source=Feria Laboral 2026"))).toBe("feria_laboral_2026");
    expect(resolveApplicationSource(fromQuery("utm_source=newsletter.example.test"))).toBe("newsletter.example.test");
  });

  it("reads email campaigns from the medium", () => {
    expect(resolveApplicationSource(fromQuery("utm_medium=email&utm_campaign=december"))).toBe("email");
  });

  it("falls back to the referrer, known or by host", () => {
    expect(resolveApplicationSource(fromQuery("referrer=https://www.google.com.ar/"))).toBe("google");
    expect(resolveApplicationSource(fromQuery("referrer=blog.example.test"))).toBe("blog.example.test");
  });

  it("ignores the career site itself and empty values", () => {
    expect(fromQuery("referrer=https://careers.example.test/jobs/x")).toBeNull();
    expect(resolveApplicationSource(fromQuery(""))).toBeNull();
    expect(resolveApplicationSource(null)).toBeNull();
  });

  it("keeps the campaign details", () => {
    expect(fromQuery("utm_source=linkedin&utm_medium=social&utm_campaign=q4")).toEqual({
      sourceParam: "linkedin",
      medium: "social",
      campaign: "q4",
      content: null,
      term: null,
      referrerHost: null,
    });
  });

  it("caps long values", () => {
    const long = "a".repeat(500);
    expect(fromQuery(`utm_campaign=${long}`)?.campaign).toHaveLength(120);
  });
});

describe("attributionQuery", () => {
  it("carries tracking parameters and an external referrer", () => {
    expect(
      attributionQuery(
        new URLSearchParams("utm_source=linkedin&utm_campaign=q4&other=1"),
        "https://www.linkedin.com/",
        "careers.example.test",
      ),
    ).toBe("?utm_source=linkedin&utm_campaign=q4&referrer=linkedin.com");
  });

  it("drops a referrer from the career site and returns nothing without data", () => {
    expect(attributionQuery(new URLSearchParams(""), "https://careers.example.test/", "careers.example.test")).toBe("");
    expect(attributionQuery(new URLSearchParams(""), null, null)).toBe("");
  });
});
