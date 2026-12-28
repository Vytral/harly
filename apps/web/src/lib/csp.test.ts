import { describe, expect, it } from "vitest";

import { imageSources, reportOnlyPolicy } from "./csp";

const local = { HARLY_URL: "https://jobs.example.test/" };

describe("report-only content security policy", () => {
  it("names no other origin than the known picture hosts on a signed-in page", () => {
    expect(imageSources("dashboard", local)).toEqual([
      "'self'",
      "data:",
      "blob:",
      "https://jobs.example.test",
      "https://lh3.googleusercontent.com",
      "https://avatars.githubusercontent.com",
      "https://media.licdn.com",
      "https://www.gravatar.com",
      "https://github.com",
      "https://cdn.jsdelivr.net",
    ]);
    expect(imageSources("portal", local)).not.toContain("https://www.gravatar.com");
    for (const surface of ["dashboard", "portal"] as const) expect(imageSources(surface, local)).not.toContain("https:");
  });

  it("lets a public page show the pictures a workspace linked", () => {
    expect(imageSources("public", local)).toContain("https:");
  });

  it("follows the storage the operator configured", () => {
    const s3 = { STORAGE_PROVIDER: "s3", S3_BUCKET: "files", S3_REGION: "eu-west-1" };
    expect(imageSources("portal", s3)).toContain("https://files.s3.eu-west-1.amazonaws.com");
    const cdn = imageSources("portal", { ...s3, S3_PUBLIC_URL: "https://cdn.example.test/public/" });
    expect(cdn).toContain("https://cdn.example.test");
    expect(cdn).not.toContain("https://files.s3.eu-west-1.amazonaws.com");
    expect(imageSources("portal", { S3_PUBLIC_URL: "https://cdn.example.test" })).not.toContain("https://cdn.example.test");
  });

  it("cannot be widened by a value that is not a web address", () => {
    const sources = imageSources("portal", { STORAGE_PROVIDER: "s3", S3_PUBLIC_URL: "data:x; script-src *" });
    expect(sources.join(" ")).not.toContain("script-src");
    expect(reportOnlyPolicy("portal", local)).toContain("img-src 'self' data: blob: https://jobs.example.test");
  });
});
