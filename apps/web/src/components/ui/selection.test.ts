import { describe, expect, it } from "vitest";

import { EMPTY_SELECTION, selectionReducer, type SelectionAction, type SelectionState } from "./selection";

const ids = ["a", "b", "c", "d", "e"];

function run(actions: SelectionAction[], rows = ids, state: SelectionState = EMPTY_SELECTION) {
  return actions.reduce((current, action) => selectionReducer(current, action, rows), state);
}
const selected = (state: SelectionState) => [...state.selected].sort();

describe("selectionReducer", () => {
  it("toggles one row and ignores rows that are not there", () => {
    expect(selected(run([{ type: "toggle", id: "b" }]))).toEqual(["b"]);
    expect(selected(run([{ type: "toggle", id: "b" }, { type: "toggle", id: "b" }]))).toEqual([]);
    expect(run([{ type: "toggle", id: "zz" }])).toBe(EMPTY_SELECTION);
  });

  it("extends a range in both directions and clears a range", () => {
    expect(selected(run([{ type: "toggle", id: "b" }, { type: "toggle", id: "d", range: true }]))).toEqual(["b", "c", "d"]);
    expect(selected(run([{ type: "toggle", id: "d" }, { type: "toggle", id: "b", range: true }]))).toEqual(["b", "c", "d"]);
    const all = run([{ type: "toggleAll" }, { type: "toggle", id: "b" }, { type: "toggle", id: "d", range: true }]);
    expect(selected(all)).toEqual(["a", "e"]);
  });

  it("selects and clears the visible rows", () => {
    expect(selected(run([{ type: "toggleAll" }]))).toEqual(ids);
    expect(selected(run([{ type: "toggleAll" }, { type: "toggleAll" }]))).toEqual([]);
    expect(selected(run([{ type: "toggle", id: "a" }, { type: "toggleAll" }]))).toEqual(ids);
  });

  it("forgets rows that left and keeps the choice when rows are appended", () => {
    const state = run([{ type: "toggle", id: "a" }, { type: "toggle", id: "c" }]);
    expect(selected(run([{ type: "sync" }], ["c", "d"], state))).toEqual(["c"]);
    expect(selected(run([{ type: "sync" }], [...ids, "f"], state))).toEqual(["a", "c"]);
  });

  it("includes appended rows while everything matching is selected", () => {
    const state = run([{ type: "allMatching" }]);
    const more = run([{ type: "sync" }], [...ids, "f"], state);
    expect(more.allMatching).toBe(true);
    expect(selected(more)).toContain("f");
  });

  it("goes back to explicit ids when one row is unticked", () => {
    const state = run([{ type: "allMatching" }, { type: "toggle", id: "b" }]);
    expect(state.allMatching).toBe(false);
    expect(selected(state)).toEqual(["a", "c", "d", "e"]);
    expect(run([{ type: "clear" }], ids, state)).toBe(EMPTY_SELECTION);
  });
});

describe("selecting loaded matches", () => {
  it("takes exactly those, including rows the previous render did not have", () => {
    const state = selectionReducer(EMPTY_SELECTION, { type: "select", ids: ["a", "b", "c"] }, ["a"]);
    expect([...state.selected]).toEqual(["a", "b", "c"]);
    expect(state.allMatching).toBe(false);
  });
});
