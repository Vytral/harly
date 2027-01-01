import { describe, expect, it } from "vitest";

import {
  effectiveStageMode,
  resolveRejectionEmail,
  resolveStageEmail,
  type CandidateChoice,
  type StageEmailMode,
  type Surface,
} from "./policy";

const MODES: StageEmailMode[] = ["legacy", "ask", "automatic", "never"];
const SURFACES: Surface[] = ["dashboard", "api", "mcp", "automation", "ai_chat", "portal", "system"];
const CHOICES: CandidateChoice[] = ["send", "skip", "default"];
const COMBINATIONS = MODES.flatMap((mode) =>
  SURFACES.flatMap((surface) => CHOICES.map((choice) => ({ mode, surface, choice }))),
);

/**
 * What `choice: "default"` does on a plain forward move. `ask` is "ask the
 * user" (nothing is sent), `no` is "needs a choice", `send` sends.
 */
const DEFAULTS: Record<StageEmailMode, Record<Surface, "ask" | "no" | "send" | "never">> = {
  legacy: { dashboard: "ask", ai_chat: "no", api: "send", mcp: "send", automation: "send", portal: "send", system: "send" },
  ask: { dashboard: "ask", ai_chat: "no", api: "no", mcp: "no", automation: "no", portal: "no", system: "no" },
  automatic: { dashboard: "send", ai_chat: "no", api: "send", mcp: "send", automation: "send", portal: "send", system: "send" },
  never: { dashboard: "never", ai_chat: "never", api: "never", mcp: "never", automation: "never", portal: "never", system: "never" },
};

const eligible = {
  hasAddress: true,
  stageEnabled: true,
  previousStatus: "active",
  fromOrder: 1,
  toOrder: 2,
  offerPending: false,
} as const;

const SENT = { send: true, askUser: false };
const skipped = (reason: string, askUser = false) => ({ send: false, reason, askUser });

function explicit(mode: StageEmailMode, choice: CandidateChoice) {
  if (choice === "skip") return skipped("caller_skipped");
  return mode === "never" ? skipped("policy_never") : SENT;
}

describe("stage email, every mode, surface and choice", () => {
  it.each(COMBINATIONS)("forward move: $mode $surface $choice", ({ mode, surface, choice }) => {
    const byDefault = {
      ask: skipped("needs_choice", true),
      no: skipped("needs_choice"),
      send: SENT,
      never: skipped("policy_never"),
    }[DEFAULTS[mode][surface]];
    expect(resolveStageEmail({ ...eligible, mode, surface, choice })).toEqual(
      choice === "default" ? byDefault : explicit(mode, choice),
    );
  });

  it.each(COMBINATIONS)("facts that beat any choice: $mode $surface $choice", (input) => {
    const resolve = (facts: object) => resolveStageEmail({ ...eligible, ...input, ...facts });
    expect(resolve({ hasAddress: false, stageEnabled: false })).toEqual(skipped("no_address"));
    expect(resolve({ stageEnabled: false, toOrder: 0 })).toEqual(skipped("stage_off"));
    expect(resolve({ toOrder: 1 })).toEqual(skipped("not_forward"));
    expect(resolve({ toOrder: 0 })).toEqual(skipped("not_forward"));
    expect(resolve({ fromOrder: null })).toEqual(skipped("not_forward"));
  });

  it.each(COMBINATIONS)("offer not sent: $mode $surface $choice", ({ mode, surface, choice }) => {
    const result = resolveStageEmail({ ...eligible, mode, surface, choice, offerPending: true });
    if (choice !== "default") return expect(result).toEqual(explicit(mode, choice));
    if (mode === "never") return expect(result).toEqual(skipped("policy_never"));
    // With no rule the board still shows its dialog, as it does today.
    if (mode === "legacy" && (surface === "dashboard" || surface === "ai_chat")) {
      return expect(result).toEqual(skipped("needs_choice", surface === "dashboard"));
    }
    expect(result).toEqual(skipped("offer_not_sent"));
  });

  it.each(COMBINATIONS)("reactivation: $mode $surface $choice", ({ mode, surface, choice }) => {
    const result = resolveStageEmail({
      ...eligible,
      mode,
      surface,
      choice,
      previousStatus: "rejected",
      toOrder: 0,
    });
    if (choice !== "default") return expect(result).toEqual(explicit(mode, choice));
    expect(result).toEqual(
      mode === "never"
        ? skipped("policy_never")
        : skipped("needs_choice", surface === "dashboard"),
    );
  });
});

describe("rejection email, which only `never` reaches", () => {
  const cases = SURFACES.flatMap((surface) =>
    CHOICES.flatMap((choice) =>
      [false, true].flatMap((viaMove) =>
        (["legacy", "ask", "automatic", "never"] as const).map((mode) => ({ surface, choice, viaMove, mode })),
      ),
    ),
  );

  it.each(cases)("$surface $choice viaMove=$viaMove rule=$mode", ({ surface, choice, viaMove, mode }) => {
    const facts = { surface, choice, viaMove, mode, hasAddress: true, previousStatus: "active" as const };
    // A person who rejects in Harly, or confirms it to the assistant, chooses.
    const stopped = mode === "never" && ["api", "mcp", "automation"].includes(surface);
    const expected =
      choice === "skip"
        ? skipped("caller_skipped")
        : stopped
          ? skipped("policy_never")
          : choice === "send"
            ? SENT
            : !viaMove && (surface === "api" || surface === "automation")
            ? SENT
            : skipped("needs_choice", surface === "dashboard" && !viaMove);
    expect(resolveRejectionEmail(facts)).toEqual(expected);
    expect(resolveRejectionEmail({ ...facts, hasAddress: false })).toEqual(skipped("no_address"));
    expect(resolveRejectionEmail({ ...facts, previousStatus: "rejected" })).toEqual(
      skipped("not_applicable"),
    );
  });
});

describe("effectiveStageMode", () => {
  it("takes the stage, then the job, then the workspace, else legacy", () => {
    const none = { stage: null, job: null, workspace: null };
    expect(effectiveStageMode(none)).toBe("legacy");
    expect(effectiveStageMode({ ...none, workspace: "ask" })).toBe("ask");
    expect(effectiveStageMode({ ...none, workspace: "ask", job: "never" })).toBe("never");
    // "Never" is a ceiling at every level; "ask" is not one.
    expect(effectiveStageMode({ workspace: "never", job: "ask", stage: "automatic" })).toBe("never");
    expect(effectiveStageMode({ workspace: "automatic", job: "never", stage: "automatic" })).toBe("never");
    expect(effectiveStageMode({ workspace: "ask", job: null, stage: "automatic" })).toBe("automatic");
  });
});
