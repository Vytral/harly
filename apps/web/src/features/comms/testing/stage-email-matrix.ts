/**
 * What 0.6.4 sends a candidate for every way a pipeline change can be made.
 * These rows were written against the transition code and are the reference for
 * "nothing changed": `stage-email-matrix.integration.test.ts` runs each one
 * through the real entry point and asks `decide()` the same question.
 *
 * Do not edit an expectation to make a test pass; a changed row is a changed
 * behaviour and needs a decision behind it.
 */

export type MatrixSurface = "dashboard" | "api" | "mcp" | "ai_chat" | "automation";

export type MatrixStage = "applied" | "screening" | "interview" | "offer" | "hired" | "rejected";

export type MatrixEmail = {
  kind: "pipeline.stage" | "pipeline.rejected" | "automation.email";
  /** `send_at`, in hours from now; null sends at once. */
  inHours: number | null;
  /** Dedupe key: the stage-history row of the change, or the step's effect key. */
  key: "history" | "effect";
  /** Queued, then refused by the suppression list at delivery. */
  blocked?: true;
};

export type MatrixPortal = {
  type: "application_hired" | "application_rejected";
  /** Hours until the candidate can see it; null at once. */
  inHours: number | null;
};

export type MatrixRow = {
  name: string;
  surface: MatrixSurface;
  action:
    | "move"
    | "reject"
    | "hire"
    | "withdraw"
    | "reactivate"
    /** Board: move quietly, then "Email candidate". */
    | "email_after"
    /** The `send_email` automation step. */
    | "automation_email";
  from: MatrixStage;
  to?: MatrixStage;
  /**
   * The explicit answer about email: the board's checkbox, `sendEmail` of a
   * rejection or reactivation. Omitted when the entry point is given none.
   */
  send?: boolean;
  delayHours?: 1 | 4 | 24 | 72;
  /** The destination stage (for automation_email, the current one) has candidate updates off. */
  stageOff?: true;
  offer?: "draft" | "sent" | "accepted";
  /** The application starts rejected (silently, or with a held email). */
  start?: "rejected" | { heldHours: 24 };
  address?: "none" | "bounced" | "unsubscribed";
  portalStatusHidden?: true;
  /** Several applications of one job in one call; `offers` marks which have a sent offer. */
  bulk?: { offers: boolean[] };
  /** One entry per application; a row without `bulk` has one. */
  emails: (MatrixEmail | null)[];
  portal?: MatrixPortal | null;
  /** The entry point refuses and changes nothing. */
  refused?: true;
  /** A held rejection email that this action cancels. */
  cancelsHeld?: true;
  /** `decide()` deliberately answers differently from 0.6.4; why. */
  decideDiffers?: string;
};

const stage = (inHours: number | null = null): MatrixEmail => ({
  kind: "pipeline.stage",
  inHours,
  key: "history",
});
const rejection = (inHours: number | null = null): MatrixEmail => ({
  kind: "pipeline.rejected",
  inHours,
  key: "history",
});
const effect: MatrixEmail = { kind: "automation.email", inHours: null, key: "effect" };
const rejected = (inHours: number | null = null): MatrixPortal => ({
  type: "application_rejected",
  inHours,
});
const hired: MatrixPortal = { type: "application_hired", inHours: null };

type Input = Omit<MatrixRow, "name" | "emails"> & { emails?: (MatrixEmail | null)[] };

function row(input: Input): MatrixRow {
  const parts = [
    input.surface,
    input.action,
    `${input.from}${input.to ? ` to ${input.to}` : ""}`,
    input.send === undefined ? "no choice" : `send=${input.send}`,
    input.delayHours && `delay=${input.delayHours}h`,
    input.stageOff && "stage off",
    input.offer && `offer ${input.offer}`,
    input.start && (input.start === "rejected" ? "already rejected" : "held rejection"),
    input.address && `address ${input.address}`,
    input.portalStatusHidden && "portal status hidden",
    input.bulk && `bulk offers=${input.bulk.offers.join(",")}`,
  ];
  return { emails: [null], ...input, name: parts.filter(Boolean).join(" | ") };
}

/** Surfaces that move an application without an email choice of their own. */
const UNASKED = ["api", "mcp", "automation"] as const;

const moves: MatrixRow[] = [
  // Nobody is asked: the stage switch decides.
  ...UNASKED.flatMap((surface) => [
    row({ surface, action: "move", from: "screening", to: "interview", emails: [stage()] }),
    row({ surface, action: "move", from: "screening", to: "interview", stageOff: true }),
    row({ surface, action: "move", from: "interview", to: "screening" }),
    row({ surface, action: "move", from: "screening", to: "screening" }),
    row({ surface, action: "move", from: "interview", to: "offer" }),
    row({ surface, action: "move", from: "interview", to: "offer", offer: "draft" }),
    row({ surface, action: "move", from: "interview", to: "offer", offer: "sent", emails: [stage()] }),
    row({ surface, action: "move", from: "interview", to: "offer", offer: "accepted", emails: [stage()] }),
    row({ surface, action: "move", from: "screening", to: "interview", address: "none" }),
    row({ surface, action: "move", from: "screening", to: "interview", address: "bounced", emails: [{ ...stage(), blocked: true }] }),
    row({ surface, action: "move", from: "screening", to: "interview", address: "unsubscribed", emails: [stage()] }),
    // Moving out of a rejection never emails by itself.
    row({ surface, action: "move", from: "screening", to: "interview", start: "rejected" }),
  ]),
  // The board states the recruiter's choice, quiet unless ticked.
  ...[true, false].flatMap((send) => [
    row({ surface: "dashboard", action: "move", from: "screening", to: "interview", send, emails: [send ? stage() : null] }),
    row({ surface: "dashboard", action: "move", from: "screening", to: "interview", send, stageOff: true }),
    row({ surface: "dashboard", action: "move", from: "interview", to: "screening", send }),
    row({ surface: "dashboard", action: "move", from: "interview", to: "offer", send, emails: [send ? stage() : null] }),
    row({ surface: "dashboard", action: "move", from: "screening", to: "interview", send, start: "rejected", emails: [send ? stage() : null] }),
  ]),
  row({ surface: "dashboard", action: "move", from: "screening", to: "interview", send: true, address: "none" }),
  // The assistant's moves are quiet, whatever the stage says.
  row({ surface: "ai_chat", action: "move", from: "screening", to: "interview" }),
  row({ surface: "ai_chat", action: "move", from: "interview", to: "offer", offer: "sent" }),
];

const bulkMoves: MatrixRow[] = [
  ...(["dashboard", "mcp"] as const).flatMap((surface) => {
    const send = surface === "dashboard" ? true : undefined;
    return [
      row({ surface, action: "move", from: "screening", to: "interview", send, bulk: { offers: [false, false] }, emails: [stage(), stage()] }),
      row({ surface, action: "move", from: "interview", to: "offer", send, bulk: { offers: [true, true] }, emails: [stage(), stage()] }),
      // One candidate without an offer silences the whole unasked move.
      row({ surface, action: "move", from: "interview", to: "offer", send, bulk: { offers: [true, false] }, emails: send ? [stage(), stage()] : [null, null] }),
    ];
  }),
  row({ surface: "dashboard", action: "move", from: "screening", to: "interview", send: false, bulk: { offers: [false, false] }, emails: [null, null] }),
];

const rejections: MatrixRow[] = [
  // The dialog, MCP and the assistant state `sendEmail`.
  ...(["dashboard", "mcp", "ai_chat"] as const).flatMap((surface) => [
    row({ surface, action: "reject", from: "screening", send: true, emails: [rejection()], portal: rejected() }),
    row({ surface, action: "reject", from: "screening", send: false, portal: rejected() }),
  ]),
  ...(["dashboard", "mcp"] as const).flatMap((surface) =>
    ([1, 4, 24, 72] as const).map((delayHours) =>
      row({ surface, action: "reject", from: "screening", send: true, delayHours, emails: [rejection(delayHours)], portal: rejected(delayHours) }),
    ),
  ),
  // REST `/reject` and the set-status step send unless told not to.
  ...(["api", "automation"] as const).flatMap((surface) => [
    row({ surface, action: "reject", from: "screening", emails: [rejection()], portal: rejected() }),
    row({ surface, action: "reject", from: "screening", send: true, emails: [rejection()], portal: rejected() }),
    row({ surface, action: "reject", from: "screening", send: false, portal: rejected() }),
    // A move into a rejected stage is quiet unless told to send.
    row({ surface, action: "move", from: "screening", to: "rejected", portal: rejected() }),
    row({ surface, action: "move", from: "screening", to: "rejected", send: true, emails: [rejection()], portal: rejected() }),
  ]),
  row({ surface: "api", action: "reject", from: "screening", delayHours: 72, emails: [rejection(72)], portal: rejected(72) }),
  // The stage switch does not govern rejections.
  row({ surface: "api", action: "reject", from: "screening", stageOff: true, emails: [rejection()], portal: rejected() }),
  row({ surface: "api", action: "reject", from: "screening", address: "none", portal: rejected() }),
  row({ surface: "dashboard", action: "reject", from: "screening", send: true, delayHours: 24, address: "none", portal: rejected() }),
  row({ surface: "api", action: "reject", from: "screening", address: "bounced", emails: [{ ...rejection(), blocked: true }], portal: rejected() }),
  row({ surface: "api", action: "reject", from: "screening", start: "rejected", portal: null }),
  row({ surface: "api", action: "reject", from: "screening", portalStatusHidden: true, emails: [rejection()], portal: null }),
  row({ surface: "dashboard", action: "reject", from: "screening", send: true, delayHours: 24, offer: "sent", refused: true }),
  row({ surface: "dashboard", action: "reject", from: "screening", send: true, offer: "sent", emails: [rejection()], portal: rejected() }),
  row({ surface: "dashboard", action: "reject", from: "screening", send: true, bulk: { offers: [false, false] }, emails: [rejection(), rejection()], portal: rejected() }),
];

const outcomes: MatrixRow[] = [
  ...(["dashboard", "api", "automation"] as const).map((surface) =>
    row({ surface, action: "hire", from: "offer", offer: "accepted", portal: hired }),
  ),
  row({ surface: "api", action: "move", from: "offer", to: "hired", offer: "accepted", portal: hired }),
  row({ surface: "automation", action: "move", from: "offer", to: "hired", offer: "accepted", portal: hired }),
  ...(["dashboard", "automation"] as const).map((surface) =>
    row({ surface, action: "withdraw", from: "screening", portal: null }),
  ),
];

/** Reactivation emails only when asked, on every surface that has it. */
const reactivations: MatrixRow[] = (["dashboard", "mcp", "automation"] as const).flatMap((surface) => [
  row({ surface, action: "reactivate", from: "screening", start: "rejected" }),
  row({ surface, action: "reactivate", from: "screening", start: "rejected", send: false }),
  row({ surface, action: "reactivate", from: "screening", start: "rejected", send: true, emails: [stage()] }),
  row({ surface, action: "reactivate", from: "screening", start: "rejected", send: true, stageOff: true }),
  row({ surface, action: "reactivate", from: "screening", start: { heldHours: 24 }, cancelsHeld: true }),
  row({ surface, action: "reactivate", from: "screening", start: { heldHours: 24 }, send: true, emails: [stage()], cancelsHeld: true }),
]);

const sendAfterwards: MatrixRow[] = [
  row({ surface: "dashboard", action: "email_after", from: "screening", to: "interview", send: true, emails: [stage()] }),
  row({ surface: "dashboard", action: "email_after", from: "screening", to: "interview", send: true, stageOff: true, refused: true }),
  row({ surface: "dashboard", action: "email_after", from: "interview", to: "screening", send: true, refused: true }),
];

const automationEmails: MatrixRow[] = [
  row({ surface: "automation", action: "automation_email", from: "screening", emails: [effect] }),
  row({ surface: "automation", action: "automation_email", from: "screening", stageOff: true, emails: [effect] }),
  row({ surface: "automation", action: "automation_email", from: "screening", address: "unsubscribed", emails: [{ ...effect, blocked: true }] }),
  row({
    surface: "automation",
    action: "automation_email",
    from: "screening",
    start: { heldHours: 24 },
    emails: [effect],
    decideDiffers:
      "0.6.4 sends a workflow email at once while the rejection is held; decide() holds it until the candidate has been told.",
  }),
];

export const STAGE_EMAIL_MATRIX: readonly MatrixRow[] = [
  ...moves,
  ...bulkMoves,
  ...rejections,
  ...outcomes,
  ...reactivations,
  ...sendAfterwards,
  ...automationEmails,
];
