import { z } from "zod";

import type { StageTeamNotice } from "@harly/db";

import { normaliseTeamNotice, sameTeamNotice, teamNoticeSchema } from "@/features/comms/team-notice";

import type { StageSettingDef } from "./types";

/** `from` is what the person was looking at: a save over somebody else's is refused. */
export type StageTeamNoticeChange = { from: StageTeamNotice | null; to: StageTeamNotice | null };

/** Who on the team is told when somebody enters the stage. */
export const teamNoticeSetting: StageSettingDef<"teamNotice", StageTeamNotice | null, StageTeamNoticeChange> = {
  id: "team-notice",
  order: 17,
  key: "teamNotice",
  input: z
    .object({ from: teamNoticeSchema.nullable(), to: teamNoticeSchema.nullable() })
    .optional(),
  fromInput: (value) => value as StageTeamNoticeChange | undefined,
  fromStage: (stored) => normaliseTeamNotice(stored as StageTeamNotice | null | undefined),
  isSame: sameTeamNotice,
  toColumn: ({ from, to }, stored) => {
    const current = stored as StageTeamNotice | null | undefined;
    const column = normaliseTeamNotice(to);
    const changed = !sameTeamNotice(column, current ?? null);
    return { column, changed, conflict: changed && !sameTeamNotice(from, current ?? null) };
  },
};
