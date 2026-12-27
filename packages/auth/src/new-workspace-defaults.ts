import type { workspaceSettings } from "@harly/db";

/**
 * The settings a workspace starts with, applied only when it is created (setup
 * and demo sandbox). Set them here, never as a column default: settings rows are
 * also created lazily for older workspaces, which must keep behaving as before.
 */
export const NEW_WORKSPACE_SETTINGS = {
  // The candidate can sign an offer in the portal with no provider and no email
  // configured. Older workspaces keep sending offers by email.
  offerSignatureChannel: "native",
  // New applications reach the team in hourly batches rather than one by one.
  teamNotificationDefaults: { new_applications: { email: "batch" } },
  // Stage emails are asked about on every surface, never sent by default.
  // Older workspaces keep the behaviour that depends on where the move is made.
  stageEmailPolicy: "ask",
  // Candidates can ask the team questions from the portal, once it is on.
  candidateMessagesEnabled: true,
  // Candidates can withdraw their own application from the portal.
  candidateWithdrawEnabled: true,
  // Nobody who owes feedback sees the others' or the automatic score first,
  // decision makers included.
  blindFeedbackStrict: true,
} as const satisfies Omit<Partial<typeof workspaceSettings.$inferInsert>, "organizationId">;
