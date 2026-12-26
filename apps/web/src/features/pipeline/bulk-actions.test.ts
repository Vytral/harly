import { describe, expect, it } from "vitest";

import { bulkActionPolicy, bulkDestinationState, countNotShown, type BulkRow } from "./bulk-actions";

const active: BulkRow = { status: "active", hasAcceptedOffer: false };
const offered: BulkRow = { status: "active", hasAcceptedOffer: true };
const hired: BulkRow = { status: "hired", hasAcceptedOffer: true };
const rejected: BulkRow = { status: "rejected", hasAcceptedOffer: false };
const withdrawn: BulkRow = { status: "withdrawn", hasAcceptedOffer: false };
const many = (count: number, row: BulkRow = offered) => Array.from({ length: count }, () => row);

/** `ok`, a block reason, or `hidden`. */
function summary(rows: BulkRow[], canAssignOwner = true) {
  return Object.fromEntries(
    Object.entries(bulkActionPolicy(rows, { canAssignOwner })).map(([action, state]) => [
      action,
      state.state === "allowed" ? "ok" : state.state === "hidden" ? "hidden" : state.reason,
    ]),
  );
}

describe("bulkActionPolicy", () => {
  it.each<[string, BulkRow[], Record<string, string>]>([
    ["active with accepted offers", [offered, offered],
      { move: "ok", hire: "ok", reject: "ok", withdraw: "ok", reactivate: "hidden", assignOwner: "ok" }],
    ["active without an offer", [active, offered],
      { move: "ok", hire: "needsAcceptedOffer", reject: "ok", withdraw: "ok", reactivate: "hidden", assignOwner: "ok" }],
    ["rejected and withdrawn", [rejected, withdrawn],
      { move: "someClosed", hire: "someClosed", reject: "someClosed", withdraw: "someClosed", reactivate: "ok", assignOwner: "ok" }],
    ["hired only", [hired],
      { move: "someClosed", hire: "someClosed", reject: "someClosed", withdraw: "someClosed", reactivate: "hidden", assignOwner: "ok" }],
    ["every status", [offered, hired, rejected, withdrawn],
      { move: "someClosed", hire: "someClosed", reject: "someClosed", withdraw: "someClosed", reactivate: "notReopenable", assignOwner: "ok" }],
    ["100 applications", many(100),
      { move: "ok", hire: "ok", reject: "ok", withdraw: "ok", reactivate: "hidden", assignOwner: "ok" }],
    ["101 applications", many(101),
      { move: "overLimit", hire: "overLimit", reject: "overLimit", withdraw: "overLimit", reactivate: "hidden", assignOwner: "ok" }],
    ["101 rejected", many(101, rejected),
      { move: "someClosed", hire: "someClosed", reject: "someClosed", withdraw: "someClosed", reactivate: "overLimit", assignOwner: "ok" }],
    ["201 applications", many(201),
      { move: "overLimit", hire: "overLimit", reject: "overLimit", withdraw: "overLimit", reactivate: "hidden", assignOwner: "overLimit" }],
  ])("%s", (_name, rows, expected) => {
    expect(summary(rows)).toEqual(expected);
  });

  it("hides owner assignment without the permission", () => {
    expect(summary([active], false).assignOwner).toBe("hidden");
  });

  it("states the limit that was exceeded", () => {
    const policy = bulkActionPolicy(many(201), { canAssignOwner: true });
    expect(policy.move).toEqual({ state: "disabled", reason: "overLimit", max: 100 });
    expect(policy.assignOwner).toEqual({ state: "disabled", reason: "overLimit", max: 200 });
  });
});

describe("bulkDestinationState", () => {
  it.each<[string, BulkRow[], "hired" | "rejected" | "withdrawn" | null, string]>([
    ["an open stage", [active, active], null, "allowed"],
    ["a rejected stage with a hired application", [active, hired], "rejected", "disabled"],
    ["a withdrawn stage with a rejected application", [active, rejected], "withdrawn", "disabled"],
    ["a hired stage without offers", [active, active], "hired", "disabled"],
    // One application takes the explicit "hire without an offer" path.
    ["a hired stage with one application without an offer", [active], "hired", "allowed"],
    ["a rejected stage with active applications", [active, active], "rejected", "allowed"],
  ])("%s", (_name, rows, outcome, expected) => {
    const policy = bulkActionPolicy(rows, { canAssignOwner: false });
    expect(bulkDestinationState(policy, outcome, rows.length).state).toBe(expected);
  });
});

describe("countNotShown", () => {
  it("counts selected applications that are not rendered", () => {
    expect(countNotShown(["a", "b", "c"], ["a", "z"])).toBe(2);
  });
});
