import { describe, expect, it, vi } from "vitest";

import { ashbySource } from "./ashby";
import { createProviderHttp } from "./http";
import { joinSource } from "./join";
import { leverSource } from "./lever";
import { workableSource } from "./workable";

const KEY = "k".repeat(32);
const WRONG = { emails: "x", email: 5, links: 4, tags: {}, phones: true, socialLinks: "x", social_profiles: {}, skills: 9, education_entries: {}, experience_entries: "x", professionalLinks: {}, education: 3, experience: {}, emailAddresses: {}, location: { locationComponents: "x" } };
const over = (body: unknown) => createProviderHttp("Source", { fetchImpl: vi.fn().mockImplementation(async () => new Response(JSON.stringify(body))) });

describe("hostile answers", () => {
  it("Ashby: wrong types cost nothing but the fields", async () => {
    await expect(ashbySource.detail!({ apiKey: KEY }, "1", over({ success: true, results: { ...WRONG, id: "1", name: "A B" } }))).resolves.toMatchObject({ values: null });
    await expect(ashbySource.list({ apiKey: KEY }, null, over({ success: true, results: [null, 1, { id: {} }, { id: "x".repeat(500) }, { id: "ok" }] }))).resolves.toMatchObject({ ids: ["ok"], unreadable: 4 });
  });

  it("Lever", async () => {
    await expect(leverSource.list({ apiKey: KEY }, null, over({ data: [null, { ...WRONG, id: "1", name: "A B", emails: [3, "a@example.test"] }] }))).resolves.toMatchObject({
      people: [{ externalId: "1", values: { email: "a@example.test", phone: "", skills: "[]" } }],
      unreadable: 1,
    });
    await expect(leverSource.resume!({ apiKey: KEY }, "1", over({ data: 7 }))).resolves.toBeNull();
  });

  it("Workable", async () => {
    const http = over({ candidate: { ...WRONG, id: "1", firstname: "A", lastname: "B", email: "a@example.test" } });
    await expect(workableSource.detail!({ subdomain: "demo", apiToken: KEY }, "1", http)).resolves.toMatchObject({
      values: { email: "a@example.test", linkedinUrl: "", educationEntries: "[]" },
    });
  });

  it("JOIN", async () => {
    await expect(joinSource.list({ apiToken: KEY }, null, over([null, "x", { ...WRONG, id: 4, firstName: "A", lastName: "B", email: "a@example.test" }]))).resolves.toMatchObject({
      people: [{ externalId: "4", values: { email: "a@example.test", websiteUrl: "" } }],
      unreadable: 2,
    });
  });
});
