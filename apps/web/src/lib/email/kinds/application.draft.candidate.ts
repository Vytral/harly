import { createElement } from "react";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { resolveEmailLocale } from "@harly/config/email-locale";
import { candidateLinks } from "@harly/db";
import { CandidatePortalNotice, candidatePortalNoticeSubject } from "@harly/emails";

import { DRAFT_LINK_PURPOSE, findDraft } from "@/features/applications/drafts/server";
import { emailBinding, issueCandidateLink } from "@/features/candidate-links/service";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";

import { defineOutboxKind } from "./define";
import { optional, required } from "./payload";

/**
 * The link to a saved application draft, asked for by whoever typed the address.
 * The text is fixed: nothing they typed is repeated to the address.
 */
export default defineOutboxKind({
  kind: "application.draft.candidate",
  suppression: "transactional",
  payload: z.looseObject({
    draftId: required("Missing draftId in payload."),
    candidateEmail: required("Missing candidateEmail in payload."),
    jobTitle: optional(),
    workspaceName: optional(),
    recipientLocale: optional<string | null>(),
  }),
  async check({ row, cancel }, payload) {
    const draft = await findDraft(row.workspaceId, payload.draftId);
    if (!draft || draft.email !== payload.candidateEmail) {
      return { done: await cancel("Cancelled: the draft was deleted or has expired.") };
    }
    return { data: draft };
  },
  async deliver({ row, database, send, markSent, fail, candidateOptions }, payload, draft) {
    // Only the newest email of a draft works.
    await database
      .update(candidateLinks)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(candidateLinks.workspaceId, row.workspaceId),
          eq(candidateLinks.purpose, DRAFT_LINK_PURPOSE),
          sql`${candidateLinks.data}->>'draftId' = ${draft.id}`,
          isNull(candidateLinks.usedAt),
          isNull(candidateLinks.revokedAt),
        ),
      );
    const link = await issueCandidateLink(database, {
      workspaceId: row.workspaceId,
      purpose: DRAFT_LINK_PURPOSE,
      data: { draftId: draft.id, emailHash: emailBinding(draft.email) },
      ttlMs: draft.expiresAt.getTime() - Date.now(),
    });
    const branding = await getWorkspaceEmailBranding(row.workspaceId);
    const locale = resolveEmailLocale(payload.recipientLocale);
    const content = {
      variant: "resumeDraft" as const,
      locale,
      jobTitle: payload.jobTitle ?? "",
      companyName: payload.workspaceName ?? "",
    };
    const delivered = await send({
      to: draft.email,
      subject: candidatePortalNoticeSubject(content),
      react: createElement(CandidatePortalNotice, {
        ...content,
        url: link.url,
        expiresOn: new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(draft.expiresAt),
        companyLogoUrl: branding.logoUrl ?? undefined,
        hideBranding: branding.hideBranding,
        accentColor: branding.primaryColor ?? undefined,
        socialLinks: branding.socialLinks,
      }),
      ...(await candidateOptions({ email: draft.email })),
    });
    if (!delivered) return fail("Email provider did not accept the draft link.");
    await markSent(delivered);
    return true;
  },
});
