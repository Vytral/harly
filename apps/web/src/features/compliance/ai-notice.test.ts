import { describe, expect, it } from "vitest";

import en from "../../../messages/en.json";
import { aiNoticeSentences, MAX_NOTICE_VERSIONS, nextNoticeVersions, noticeVersionAt } from "./ai-notice";

const notice = (text: string, enabled = true) => ({ text, enabled });
const at = (day: string) => new Date(`${day}T00:00:00Z`);

describe("AI notice versions", () => {
  it("adds one when what an applicant reads changes, and keeps the earlier text", () => {
    const first = nextNoticeVersions(notice(""), notice("A"), at("2026-01-01"))!;
    expect(first).toMatchObject([{ version: 1, text: "A" }]);
    const same = nextNoticeVersions({ ...notice("A"), versions: first }, notice("A"), at("2026-02-01"))!;
    expect(same).toBe(first);
    const off = nextNoticeVersions({ ...notice("A"), versions: first }, notice("A", false), at("2026-03-01"))!;
    expect(off.map((entry) => [entry.version, entry.enabled])).toEqual([[1, true], [2, false]]);
    expect(noticeVersionAt({ ...notice("A"), versions: off }, at("2026-02-01"))!.version).toBe(1);
    expect(noticeVersionAt({ ...notice("A"), versions: off }, at("2025-01-01"))).toBeNull();
  });

  it("counts a text saved before versions as the first one", () => {
    const versions = nextNoticeVersions(notice("Old"), notice("New"), at("2026-01-01"))!;
    expect(versions).toMatchObject([
      { version: 1, text: "Old", since: null },
      { version: 2, text: "New" },
    ]);
    expect(nextNoticeVersions(notice(""), notice(""), at("2026-01-01"))).toBeUndefined();
  });

  it("keeps a bounded history", () => {
    let versions = nextNoticeVersions(notice(""), notice("0"), at("2026-01-01"))!;
    for (let n = 1; n <= MAX_NOTICE_VERSIONS; n += 1) {
      versions = nextNoticeVersions({ ...notice(String(n - 1)), versions }, notice(String(n)), at("2026-01-02"))!;
    }
    expect(versions).toHaveLength(MAX_NOTICE_VERSIONS);
    expect(versions.at(-1)!.version).toBe(MAX_NOTICE_VERSIONS + 1);
  });

  it("drafts only what the configuration shows, and claims no compliance", () => {
    const keys = (provider: string | null, anonymized: boolean) =>
      aiNoticeSentences({ company: "Acme", provider, anonymized }).map((sentence) => sentence.key);
    expect(keys("OpenAI", true)).toEqual(["ai", "anonymized", "person", "questions"]);
    expect(keys("OpenAI", false)).toEqual(["ai", "person", "questions"]);
    expect(keys(null, true)).toEqual(["software", "person", "questions"]);
    expect(Object.values(en.features.compliance.aiNotice).join(" ")).not.toMatch(/compl|GDPR|AI Act|lawful|legal/i);
  });
});
