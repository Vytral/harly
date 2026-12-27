import { defineField } from "../define";
import { CHOICE } from "../support/field-operators";

export default defineField({
  kind: "candidate",
  path: "preferredEmailLocale",
  quickPick: false,
  type: "choice",
  operators: CHOICE,
  options: "locales",
  requires: "candidate",
  example: { op: "eq", value: "es" },
});
