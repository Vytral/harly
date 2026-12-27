import { describe, expect, it } from "vitest";

import emailsDe from "../../../../packages/emails/messages/de.json";
import emailsNl from "../../../../packages/emails/messages/nl-NL.json";
import de from "../../messages/de.json";
import nl from "../../messages/nl-NL.json";

// German speaks to everyone as "du" and Dutch as "je", candidates included.
const FORMAL = {
  de: /\b(Sie|Ihr|Ihre|Ihrem|Ihren|Ihrer|Ihres|Ihnen)\b/,
  "nl-NL": /\b(u|U|uw|Uw)\b/,
};

// The same words that are not a form of address: the third person at the start
// of a sentence ("it", "they", "their"), and Dutch "u" for hours. Add a key only
// after reading the string.
const THIRD_PERSON: Record<keyof typeof FORMAL, string[]> = {
  de: [
    "candidates.editInterview.notesHint",
    "candidates.table.emptyDescription",
    "features.aiUsage.reservedNote",
    "features.applications.applyForm.selfId.intro",
    "features.applications.applyForm.selfId.pointAggregate",
    "features.applications.drafts.pending.body",
    "features.automations.ConditionPanel.unsupplied.never",
    "features.automations.secrets.deleteInUse",
    "features.candidates.candidatesTable.trashDescription",
    "features.candidates.requestFeedback.description",
    "features.candidates.scheduleDialog.notesHint",
    "features.candidates.scheduleDrawer.notesHint",
    "features.comms.candidateEmails.sender.memberHelp",
    "features.criteriaEditor.discardBody",
    "features.criteriaEditor.publish.first",
    "features.criteriaEditor.versions.restoreBody",
    "features.developers.embedSection.reactHelp",
    "features.documents.documentsHub.deleteDescription",
    "features.emailOutbox.deliveryLog.cancelNotice",
    "features.emailOutbox.rejectionDelay.helpDeferred",
    "features.emailTemplates.templateEditorPage.unknownVariables",
    "features.evaluationSupport.reasons.second_check_agrees",
    "features.importRuns.setup.resumesHelp",
    "features.pipeline.StageDialogs.archiveDescription",
    "features.portalSetup.getApplications",
    "features.portalSetup.getSelfService",
    "features.reviewSession.card.evaluationNote",
    "features.reviewSession.email.notifyMove",
    "features.savedViews.deleteSharedDescription",
    "features.tasks.tasksView.archiveDescription",
    "features.workspaces.inviteTeammatesSheet.pasteHelp",
    "features.workspaces.portalAuthMethodsSection.disableWarning.password",
    "features.workspaces.savedSignaturesCard.description",
    "labels.pipeline.confirmation.reactivateSingleDescription",
    "labels.pipeline.stageEditor.kindChangeNeedsMerge",
    "oauthConsent.app.unverified_write_warning",
    "pages.sign.nativeSigningPage.copyUnavailable",
    "pages.sign.nativeSigningPage.signatureHelp",
    "portal.offer.verifying",
    "portal.signDialog.instructions",
    "server.emailDelivery.offerRetryQueued",
    "server.interviews.actions.emailUnconfirmed",
    "server.pipeline.actions.delayWithSentOffer",
    "server.pipeline.actions.scheduledEmailGone",
    "server.pipeline.emails.unconfirmed",
    "shell.notificationIsland.demoNotice",
  ],
  "nl-NL": [
    "labels.ai.modelSource.updatedHoursAgo",
  ],
};

function formalKeys(node: unknown, pattern: RegExp, path = ""): string[] {
  if (typeof node === "string") return pattern.test(node) ? [path] : [];
  return Object.entries(node as Record<string, unknown>).flatMap(([key, value]) =>
    formalKeys(value, pattern, path ? `${path}.${key}` : key),
  );
}

describe("informal address", () => {
  it.each([
    ["de", de],
    ["nl-NL", nl],
  ] as const)("%s never addresses the reader formally", (locale, catalog) => {
    expect(formalKeys(catalog, FORMAL[locale]).sort()).toEqual([...THIRD_PERSON[locale]].sort());
  });

  it.each([
    ["de", emailsDe],
    ["nl-NL", emailsNl],
  ] as const)("%s emails never address the reader formally", (locale, catalog) => {
    expect(formalKeys(catalog, FORMAL[locale])).toEqual([]);
  });
});
