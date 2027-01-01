import { createElement } from "react";
import { describe, expect, it } from "vitest";

import { differences, normalise, toData } from "./compare";

const run = { from: Date.parse("2030-01-01T10:00:00Z"), to: Date.parse("2030-01-01T10:05:00Z") };
const world = (id: string, slug: string) => ({ run, labels: new Map([[id, "application"], [slug, "workspace"]]) });
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

const compare = async (active: unknown, rejected: unknown) =>
  differences(
    normalise(await toData(active), world(A, "acme-a")),
    normalise(await toData(rejected), world(B, "acme-b")),
  );

describe("comparing twin worlds", () => {
  it("ignores ids, workspace names and the clock of the test run", async () => {
    expect(
      await compare(
        { href: `/acme-a/applications/${A}`, readAt: new Date("2030-01-01T10:01:00Z"), at: "2030-01-01T10:01:00.000Z" },
        { href: `/acme-b/applications/${B}`, readAt: new Date("2030-01-01T10:02:00Z"), at: "2030-01-01T10:03:00.000Z" },
      ),
    ).toEqual([]);
  });

  it("names the path of a difference deep inside a page", async () => {
    const Row = () => null;
    const Page = async ({ status }: { status: string }) =>
      createElement("ul", null, createElement(Row as never, { application: { status } } as never));
    const found = await compare(createElement(Page as never, { status: "active" }), createElement(Page as never, { status: "rejected" }));
    expect(found).toEqual([
      { path: "$.renders.props.children.props.application.status", active: "active", rejected: "rejected" },
    ]);
  });

  it("sees a seeded date that moved, a new field, a longer list and another order", async () => {
    const seeded = new Date("2029-12-01T00:00:00Z");
    const paths = async (a: unknown, b: unknown) => (await compare(a, b)).map((d) => d.path);
    expect(await paths({ updatedAt: seeded }, { updatedAt: new Date("2030-01-01T10:01:00Z") })).toEqual(["$.updatedAt"]);
    expect(await paths({}, { canceledAt: null })).toEqual(["$.canceledAt"]);
    expect(await paths([1], [1, 2])).toEqual(["$[1]"]);
    expect(await paths(["b", "a"], ["a", "b"])).toEqual(["$[0]", "$[1]"]);
  });
});
