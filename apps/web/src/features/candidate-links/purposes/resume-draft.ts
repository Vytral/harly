import { eq } from "drizzle-orm";

import { applicationDrafts, type CandidateLink, type db } from "@harly/db";

import { isJobOpenForApplications } from "@/features/jobs/visibility";
import { getLocale, getTranslations } from "@/i18n/server";

import { mayEmailAddress, queueDraftEmail } from "../../applications/drafts/mail";
import { DRAFT_COOKIE, DRAFT_COOKIE_SECONDS, signOpenTicket } from "../../applications/drafts/proof";
import { DRAFT_LINK_PURPOSE, draftJob, findDraft } from "../../applications/drafts/server";
import { emailBinding } from "../service";

import { defineLinkPurpose } from "./define";

type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The draft a link was sent for, with its job, only while the address still matches. */
async function target(link: CandidateLink, executor?: Executor) {
  const draft = await findDraft(link.workspaceId, link.data.draftId, executor);
  if (!draft || emailBinding(draft.email) !== link.data.emailHash) return null;
  const job = await draftJob(link.workspaceId, draft.jobId, executor);
  if (!job) return null;
  return { draft, job, open: !job.deletedAt && isJobOpenForApplications(job) };
}

const applyPath = (job: { workspaceSlug: string; slug: string }) =>
  `/board/${encodeURIComponent(job.workspaceSlug)}/apply/${encodeURIComponent(job.slug)}`;

export default defineLinkPurpose({
  purpose: DRAFT_LINK_PURPOSE,
  async describe(link, state) {
    const found = await target(link);
    if (!found) return null;
    const { draft, job, open } = found;
    const t = await getTranslations("pages.candidateLinks.resumeDraft");
    const date = new Intl.DateTimeFormat(await getLocale(), { dateStyle: "long" });
    const values = { job: job.title, company: job.workspaceName };
    if (!open) {
      return {
        title: t("closedTitle"),
        body: t("closedBody", { ...values, date: date.format(draft.expiresAt) }),
        ...(state === "valid" ? { submit: t("closedSubmit") } : {}),
      };
    }
    const form = { href: applyPath(job), label: t("openForm") };
    if (state === "valid") {
      return {
        title: t("validTitle"),
        body: t("validBody", { ...values, date: date.format(draft.updatedAt) }),
        note: t("validNote"),
        submit: t("submit"),
      };
    }
    return {
      title: t(state === "used" ? "usedTitle" : "expiredTitle"),
      body: t(state === "used" ? "usedBody" : "expiredBody"),
      submit: t("renew"),
      action: form,
    };
  },
  async prepare() {
    return {};
  },
  async redeem(tx, link) {
    const found = await target(link, tx);
    if (!found) return null;
    const { draft, job, open } = found;
    if (!open) {
      // Gone for every reader now; the daily purge removes the row and its file.
      await tx
        .update(applicationDrafts)
        .set({ expiresAt: new Date() })
        .where(eq(applicationDrafts.id, draft.id));
      return {};
    }
    await tx
      .update(applicationDrafts)
      .set({ data: { ...draft.data, openedAt: new Date().toISOString() } })
      .where(eq(applicationDrafts.id, draft.id));
    return {
      redirectTo: `${applyPath(job)}?draft=restore`,
      cookie: {
        name: DRAFT_COOKIE,
        value: signOpenTicket(draft.id, draft.jobId),
        maxAge: DRAFT_COOKIE_SECONDS,
      },
    };
  },
  async renew(link) {
    const found = await target(link);
    if (!found || !found.open) return;
    if (!(await mayEmailAddress(link.workspaceId, found.draft.email))) return;
    await queueDraftEmail(link.workspaceId, found.draft.id);
  },
});
