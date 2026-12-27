"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { resolveSearchActor } from "@/features/search/workspace-search";
import { getTranslations } from "@/i18n/server";
import { createLogger } from "@/lib/logger";

import { OFFER_REQUEST_ANSWER_MAX_LENGTH } from "./shared";
import { answerOfferRequest } from "./staff";

const log = createLogger("offer-request-actions");

const schema = z.object({
  id: z.uuid(),
  decision: z.enum(["approve", "decline"]),
  message: z.string().max(OFFER_REQUEST_ANSWER_MAX_LENGTH).nullable().optional(),
  day: z.iso.date().nullable().optional(),
});

/** Answer a candidate's request from the offer. */
export async function answerOfferRequestAction(
  input: z.input<typeof schema>,
): Promise<{ success: boolean; error?: string }> {
  const t = await getTranslations("server.offers.requests");
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { success: false, error: t("invalid") };
  try {
    const result = await answerOfferRequest(await resolveSearchActor(), parsed.data);
    if (!result.ok) {
      // A rule about the new date has its own words in the offer actions.
      if (result.reason === "refused" && result.code) {
        const terms = await getTranslations("server.offers.actions.terms");
        if (terms.has(result.code)) return { success: false, error: terms(result.code) };
      }
      return { success: false, error: t(result.reason) };
    }
    revalidatePath(`/dashboard/candidates/${result.request.candidateId}`);
    revalidatePath("/dashboard/offers");
    return { success: true };
  } catch (error) {
    log.error(error, "answerOfferRequestAction failed");
    return { success: false, error: t("invalid") };
  }
}
