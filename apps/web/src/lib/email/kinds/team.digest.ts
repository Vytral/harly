import { createElement } from "react";
import { z } from "zod";

import { resolveEmailLocale } from "@harly/config/email-locale";
import { TeamDigest, teamDigestSubject } from "@harly/emails";

import { isSampleEmailAddress } from "@/features/sample-data/constants";
import { digestContent } from "@/features/comms/digest-content";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";
import { findBlockingSuppression } from "@/lib/email/suppression";

import { defineOutboxKind } from "./define";
import { required } from "./payload";
import { appBaseUrl, log } from "./shared";

/**
 * Batches, digests and queued notices for one member. The row holds only who it
 * is for: the address, the records and the names are read when it is sent.
 */
export default defineOutboxKind({
  kind: "team.digest",
  silentFailure: true,
  payload: z.looseObject({ userId: required("Missing userId in payload.") }),
  async check({ row, database, cancel, skipSampleRecipient, failSuppressed }, payload) {
    const content = await digestContent(
      { workspaceId: row.workspaceId, outboxId: row.id, userId: payload.userId },
      database,
    );
    if (!content) return { done: await cancel("Nothing left to tell.") };
    if (isSampleEmailAddress(content.to)) return { done: await skipSampleRecipient() };
    const blocked = await findBlockingSuppression(
      row.workspaceId,
      [content.to],
      "transactional",
      database,
    );
    if (blocked) return { done: await failSuppressed(blocked.reason) };
    return { data: content };
  },
  async deliver({ row, send, markSent, fail, options }, _payload, content) {
    const locale = resolveEmailLocale(content.locale);
    const branding = await getWorkspaceEmailBranding(row.workspaceId);
    const props = {
      locale,
      workspaceName: content.workspaceName,
      lines: content.lines.map(({ path, ...line }) => ({ ...line, url: `${appBaseUrl()}${path}` })),
      more: content.more,
      dashboardUrl: `${appBaseUrl()}/dashboard`,
      preferencesUrl: `${appBaseUrl()}/account#notifications`,
      branding,
    };
    let delivered: Awaited<ReturnType<typeof send>> = false;
    try {
      delivered = await send({
        to: content.to,
        subject: teamDigestSubject(props),
        react: createElement(TeamDigest, props),
        ...options(),
      });
    } catch (error) {
      log.error(error, "team digest render/send failed");
    }
    if (!delivered) return fail("Email provider did not accept the team digest.");
    await markSent(delivered);
    return true;
  },
});
