import { describe, expect, it } from "vitest";

import { candidateNavigationParams, directoryOrigin, originHref, parseCandidateNavigation } from "@/features/candidates/origin";
import { sanitizeViewQuery } from "@/features/saved-views/shared";
import { parseCandidateFilter, serializeCandidateFilter, type CandidateFilter } from "./candidate-filter";

const parse = (query: string) => parseCandidateFilter(new URLSearchParams(query));

/** Every parameter a directory URL or saved view could carry before 0.7.0. */
const LEGACY: [string, string, CandidateFilter][] = [
  ["q", "q=ana%20lee", { q: "ana lee" }],
  ["dept", "dept=Sales", { dept: ["Sales"] }],
  ["role", "role=Backend%20Engineer", { role: ["Backend Engineer"] }],
  ["stage", "stage=Interview", { stage: ["Interview"] }],
  ["status", "status=rejected", { status: ["rejected"] }],
  ["source", "source=referral", { source: ["referral"] }],
  ["tag", "tag=Strong%20fit%2C%20senior", { tag: ["Strong fit, senior"] }],
  ["mine", "mine=1", { mine: true }],
  ["stalled", "stalled=1", { stalled: true }],
  ["sort=oldest", "sort=oldest", { sort: "oldest" }],
  ["sort=modified", "sort=modified", { sort: "modified" }],
  ["sort=name", "sort=name", { sort: "name" }],
  ["sort=recent", "sort=recent", {}],
  ["page (ignored: the list pages by cursor)", "page=4", {}],
];

describe("old directory links", () => {
  it.each(LEGACY)("%s", (_name, query, expected) => {
    expect(parse(query)).toEqual(expected);
  });

  it.each(LEGACY.filter(([name]) => !name.startsWith("page") && name !== "sort=recent"))(
    "%s survives a saved view and the profile's back link",
    (_name, query, expected) => {
      expect(parse(sanitizeViewQuery("candidates", `?${query}&page=2`))).toEqual(expected);
      const origin = directoryOrigin(new URLSearchParams(query));
      expect(parse(originHref(origin).split("?")[1] ?? "")).toEqual(expected);
    },
  );

  it("ignores the old 'all' sentinel and invalid values", () => {
    expect(parse("dept=__all__&status=deleted&sort=random&mine=0&appliedFrom=2026-02-31&job=nope")).toEqual({});
  });
});

describe("multi-value filters", () => {
  const filter: CandidateFilter = {
    q: "ana",
    status: ["active", "hired"],
    tag: ["a", "b"],
    tagMode: "all",
    stageDaysOver: 0,
    appliedFrom: "2026-01-01",
    inPool: true,
    sort: "name",
  };

  it("round trips through the URL", () => {
    expect(parse(serializeCandidateFilter(filter))).toEqual(filter);
  });

  it("keeps every value in saved views and in the pager's origin", () => {
    const query = serializeCandidateFilter(filter);
    expect(parse(sanitizeViewQuery("candidates", query))).toEqual(filter);
    const params = candidateNavigationParams(directoryOrigin(new URLSearchParams(query)));
    const navigation = parseCandidateNavigation(params);
    expect(navigation.origin).toEqual(directoryOrigin(new URLSearchParams(query)));
  });

  it("reads fields of a registry only when asked to", () => {
    const params = new URLSearchParams("custom.a=x&custom.a=y");
    expect(parseCandidateFilter(params)).toEqual({});
    expect(parseCandidateFilter(params, ["custom.a"])).toEqual({ custom: { "custom.a": ["x", "y"] } });
  });
});
