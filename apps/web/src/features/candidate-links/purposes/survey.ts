import { eq, sql } from "drizzle-orm";
import { z } from "zod";

import { candidateLinks, candidateSurveyResponses, db, organization } from "@harly/db";

import { getTranslations } from "@/i18n/server";

import { surveyTarget } from "../../survey/service";

import { defineLinkPurpose } from "./define";

const answerSchema = z.object({
  rating: z.coerce.number().int().min(1).max(5),
  clarity: z.enum(["yes", "partly", "no"]).nullable(),
  comment: z.string().trim().max(1000),
});

export default defineLinkPurpose<z.infer<typeof answerSchema>>({
  purpose: "survey",
  keepSiblings: true,
  async describe(link, state) {
    if (state !== "valid" || !(await surveyTarget(link.workspaceId, link.applicationId))) return null;
    const t = await getTranslations("pages.candidateLinks.survey");
    const [workspace] = await db
      .select({ name: organization.name })
      .from(organization)
      .where(eq(organization.id, link.workspaceId))
      .limit(1);
    return {
      title: t("title"),
      body: t("body", { company: workspace?.name ?? "" }),
      submit: t("submit"),
      form: "survey",
    };
  },
  async prepare(_link, form) {
    const parsed = answerSchema.safeParse({
      rating: form.get("rating"),
      clarity: form.get("clarity"),
      comment: form.get("comment") ?? "",
    });
    return parsed.success ? parsed.data : null;
  },
  async redeem(tx, link, answer) {
    const target = await surveyTarget(link.workspaceId, link.applicationId, tx);
    if (!target) return null;
    await tx.insert(candidateSurveyResponses).values({
      workspaceId: link.workspaceId,
      jobId: target.jobId,
      outcome: target.status,
      rating: answer.rating,
      clarity: answer.clarity,
      comment: answer.comment || null,
      // The month is the only time kept.
      month: sql`date_trunc('month', now())::date`,
    });
    // The spent link holds the application and the second it was used. The
    // invitation is left untouched on purpose: a row written here would share
    // this transaction with the answer.
    await tx.delete(candidateLinks).where(eq(candidateLinks.id, link.id));
    return { redirectTo: "/c/done?thanks=answered" };
  },
});
