import { z } from "zod";

import type { StageSettingDef } from "./types";

/** What candidates see instead of the stage name. Null or blank clears it. The public API does not expose it. */
export const publicNameSetting: StageSettingDef<"publicName", string | null, string | null> = {
  id: "public-name",
  order: 20,
  key: "publicName",
  input: z.string().trim().max(120).nullish(),
  fromInput: (value) => value as string | null | undefined,
  fromStage: (stored) => stored as string | null,
  isSame: (a, b) => a === b,
  toColumn: (value, stored) => {
    const column = value?.trim() || null;
    return { column, changed: column !== stored };
  },
};

/** The patch value for a typed public name, or undefined when it did not change. */
export function publicNameChange(draft: string, stored: string | null): string | null | undefined {
  const next = draft.trim() || null;
  return next === stored ? undefined : next;
}
