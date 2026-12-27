import { defineField } from "../define";
import { FLAG } from "../support/field-operators";

/** A scheduled interview that has not started yet. */
export default defineField({
  kind: "application",
  path: "hasUpcomingInterview",
  quickPick: false,
  type: "flag",
  operators: FLAG,
  options: "yesNo",
  requires: "application",
  unknownWhenMissing: true,
  alwaysPresent: true,
  example: { op: "eq", value: false },
});
