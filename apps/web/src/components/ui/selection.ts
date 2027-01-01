/** Row selection as a pure state machine, so it can be tested without a DOM. */

export type SelectionState = {
  selected: ReadonlySet<string>;
  /** Last toggled row, the start of a shift-click range. */
  anchor: string | null;
  /** Every record matching the filter is selected, loaded or not. */
  allMatching: boolean;
};

export const EMPTY_SELECTION: SelectionState = { selected: new Set(), anchor: null, allMatching: false };

export type SelectionAction =
  | { type: "toggle"; id: string; range?: boolean }
  | { type: "toggleAll" }
  | { type: "allMatching" }
  /** Exactly these, such as every match once it has been loaded. */
  | { type: "select"; ids: readonly string[] }
  | { type: "clear" }
  /** The rows changed: forget the ones that left. */
  | { type: "sync" };

export function selectionReducer(
  state: SelectionState,
  action: SelectionAction,
  ids: readonly string[],
): SelectionState {
  const selected = state.allMatching ? new Set(ids) : new Set(state.selected);
  switch (action.type) {
    case "toggle": {
      if (!ids.includes(action.id)) return state;
      const next = !selected.has(action.id);
      const from = action.range && state.anchor !== null ? ids.indexOf(state.anchor) : -1;
      const to = ids.indexOf(action.id);
      const range = from < 0 ? [action.id] : ids.slice(Math.min(from, to), Math.max(from, to) + 1);
      for (const id of range) {
        if (next) selected.add(id);
        else selected.delete(id);
      }
      return { selected, anchor: action.id, allMatching: false };
    }
    case "toggleAll": {
      const all = ids.length > 0 && ids.every((id) => selected.has(id));
      return { selected: new Set(all ? [] : ids), anchor: null, allMatching: false };
    }
    case "select":
      return { selected: new Set(action.ids), anchor: null, allMatching: false };
    case "allMatching":
      return { selected: new Set(ids), anchor: null, allMatching: true };
    case "clear":
      return EMPTY_SELECTION;
    case "sync": {
      const present = new Set(ids);
      return {
        selected: state.allMatching ? present : new Set([...state.selected].filter((id) => present.has(id))),
        anchor: state.anchor !== null && present.has(state.anchor) ? state.anchor : null,
        allMatching: state.allMatching,
      };
    }
  }
}
