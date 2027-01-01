import { createElement } from "react";
import { z } from "zod";

import { resolveEmailLocale } from "@harly/config/email-locale";
import {
  ApplicationReceivedRecruiter,
  applicationReceivedRecruiterSubject,
} from "@harly/emails";

import { teamEmailMask } from "@/features/comms/team-mask";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";

import { optional, required } from "./payload";
import { appBaseUrl, hasActiveCandidateRecipient, hasActiveCandidateRecipientById } from "./shared";
import { defineOutboxKind } from "./define";

export default defineOutboxKind({
  kind: "application.received.recruiter",
  silentFailure: true,
  payload: z.looseObject({
    ownerEmail: required("Missing ownerEmail in payload."),
    candidateEmail: optional(),
    candidateName: optional(),
    jobTitle: optional(),
    applicationId: optional(),
    /** Rows queued before it existed link to the list. */
    candidateId: optional(),
    recipientLocale: optional<string | null>(),
  }),
  async check({ row, fail }, payload) {
    // By id where the row has one: with names hidden it holds no address.
    const active = payload.candidateId
      ? await hasActiveCandidateRecipientById(row.workspaceId, payload.candidateId)
      : !payload.candidateEmail ||
        (await hasActiveCandidateRecipient(row.workspaceId, payload.candidateEmail));
    if (!active) {
      return { done: await fail("The candidate is no longer active.") };
    }
    return { data: undefined };
  },
  async deliver({ row, send, markSent, fail, options }, payload) {
    const branding = await getWorkspaceEmailBranding(row.workspaceId);
    const recipientLocale = resolveEmailLocale(payload.recipientLocale);
    const dashboardUrl =
      payload.candidateId && payload.applicationId
        ? `${appBaseUrl()}/dashboard/candidates/${encodeURIComponent(payload.candidateId)}?application=${encodeURIComponent(payload.applicationId)}`
        : `${appBaseUrl()}/dashboard/candidates`;
    const mask = await teamEmailMask({
      workspaceId: row.workspaceId,
      locale: recipientLocale,
      candidateId: payload.candidateId,
      name: payload.candidateName,
    });
    const candidateName = mask ? mask.hidden : (payload.candidateName ?? "");
    const delivered = await send({
      to: payload.ownerEmail,
      subject: applicationReceivedRecruiterSubject({
        candidateName,
        jobTitle: payload.jobTitle ?? "",
        locale: recipientLocale,
      }),
      react: createElement(ApplicationReceivedRecruiter, {
        candidateName,
        locale: recipientLocale,
        candidateEmail: mask ? "" : (payload.candidateEmail ?? ""),
        jobTitle: payload.jobTitle ?? "",
        dashboardUrl,
        branding,
      }),
      ...options(),
    });
    if (!delivered) {
      return fail("Email provider did not accept the recruiter notification.");
    }
    await markSent(delivered);
    return true;
  },
});
