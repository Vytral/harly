import type { z } from "zod";

/**
 * The data half of a stage editor section: no React, no server imports, so the
 * client editor, the server action and `updateStage` all read the same file.
 */
export type StageSettingDef<Key extends string, Stored, Value> = {
  id: string;
  order: number;
  /** Field name in the editor, the patch, the action input and `job_stages`. */
  key: Key;
  /** The section's part of the shared save's input. */
  input: z.ZodType;
  /** Action or API input to patch value; undefined leaves the column alone. */
  fromInput: (value: unknown) => Value | undefined;
  /** Stored column to editor value. */
  fromStage: (stored: unknown) => Stored;
  /** Whether two loads of a stage agree, for conflict detection. */
  isSame: (a: Stored, b: Stored) => boolean;
  /**
   * Patch value to the column write, and whether it counts as a change.
   * `conflict` refuses the whole save: somebody else changed it meanwhile.
   */
  toColumn: (value: Value, stored: unknown) => { column: unknown; changed: boolean; conflict?: boolean };
};
