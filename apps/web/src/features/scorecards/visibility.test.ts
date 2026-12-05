import { describe, expect, it } from "vitest";

import { splitVisibleScorecards } from "./visibility";

const card = (authorId: string, applicationId: string | null = "app-1") => ({ authorId, applicationId });
const blind = { blindEnabled: true, permissions: ["interviews:feedback"] as const };

describe("splitVisibleScorecards", () => {
  const rows = [card("me"), card("ana"), card("ben"), card("ana", "app-2"), card("ana", null)];

  it("shows only my own scorecards, and the ones not tied to an application, until I submit", () => {
    const { visible, hidden } = splitVisibleScorecards([card("ana"), card("ben"), card("ana", null)], {
      ...blind,
      userId: "me",
    });
    expect(visible).toEqual([card("ana", null)]);
    expect(hidden).toBe(2);
  });

  it("opens an application's scorecards once I submitted mine for it, and no other", () => {
    const { visible, hidden } = splitVisibleScorecards(rows, { ...blind, userId: "me" });
    expect(visible).toEqual([card("me"), card("ana"), card("ben"), card("ana", null)]);
    expect(hidden).toBe(1);
  });

  it("decision makers see everything", () => {
    const { visible, hidden } = splitVisibleScorecards(rows, {
      userId: "boss",
      blindEnabled: true,
      permissions: ["jobs:edit"],
    });
    expect(visible).toHaveLength(rows.length);
    expect(hidden).toBe(0);
  });

  it("everyone sees everything when the workspace turned blind feedback off", () => {
    const { hidden } = splitVisibleScorecards(rows, { ...blind, userId: "nobody", blindEnabled: false });
    expect(hidden).toBe(0);
  });
});
