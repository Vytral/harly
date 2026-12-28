import { defineField } from "../define";
import { FLAG } from "../support/field-operators";

/** An invitation to book an interview that can still be answered. */
export default defineField({
  kind: "application",
  path: "hasOpenInvitation",
  quickPick: false,
  type: "flag",
  operators: FLAG,
  options: "yesNo",
  requires: "application",
  unknownWhenMissing: true,
  alwaysPresent: true,
  example: { op: "eq", value: false },
});
