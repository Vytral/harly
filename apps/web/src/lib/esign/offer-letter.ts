import "server-only";

import type { Offer } from "@harly/db";
import { resolveEmailLocale } from "@harly/config/email-locale";

import { getOfferRecipient, getWorkspaceTimeZone } from "@/features/offers/core";
import { formatOfferComp } from "@/features/offers/shared";
import { renderTemplateForApplication } from "@/features/documents/generate-from-template";
import { renderWorkflowDocumentPdf } from "@/features/documents/workflow-generation";
import { translatorFor } from "@/i18n/translator";
import { createLogger } from "@/lib/logger";
import { buildOfferPdf, type OfferLetterContent } from "./native/offer-pdf";

const log = createLogger("offer-letter");

/** The submitter role and field name the DocuSeal signature tag is bound to. */
export const OFFER_SIGNER_ROLE = "Candidate";
const OFFER_SIGNATURE_FIELD = "Signature";

export type OfferLetter = {
  pdf: Buffer;
  /** The same letter as HTML, with a DocuSeal signature field at the end. */
  html: string;
  locale: string;
  candidateName: string;
  recipientEmail: string;
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const SIGNATURE_TAG = `<signature-field name="${OFFER_SIGNATURE_FIELD}" role="${OFFER_SIGNER_ROLE}" required="true" style="width:280px;height:64px;display:block"></signature-field>`;

const HTML_HEAD = `<!doctype html><html><head><meta charset="utf-8"><style>
  body{font-family:Onest,ui-sans-serif,system-ui,Helvetica,Arial,sans-serif;color:#171717;max-width:640px;margin:0 auto;padding:32px}
  h1{font-size:28px;font-weight:600;letter-spacing:-0.5px;margin:0 0 8px}
  .sub{color:#52525b;font-size:14px;margin-bottom:24px}
  table{width:100%;border-collapse:collapse;background:#eaf6c8;border-radius:12px;overflow:hidden;margin:16px 0 24px}
  p{font-size:14px;color:#3f3f46;line-height:1.6}
  .sig{margin-top:48px}
  .label{color:#52525b;font-size:12px;margin-top:6px}
</style></head><body>`;

/** The built-in letter as HTML for a DocuSeal submission. */
export function buildOfferHtml(content: OfferLetterContent): string {
  const rows = content.rows
    .map(
      (row) =>
        `<tr><td style="padding:10px 12px;color:#44520f;font-size:14px;border-bottom:1px solid rgba(68,82,15,0.12)">${escapeHtml(row.label)}</td><td style="padding:10px 12px;color:#171717;font-size:14px;font-weight:600;border-bottom:1px solid rgba(68,82,15,0.12)">${escapeHtml(row.value)}</td></tr>`,
    )
    .join("");
  const notes = content.notes
    ? `<p style="white-space:pre-wrap">${escapeHtml(content.notes)}</p>`
    : "";
  return `${HTML_HEAD}
  <h1>${escapeHtml(content.title)}</h1>
  <div class="sub">${escapeHtml(content.companyName)}</div>
  <p>${escapeHtml(content.greeting)}</p>
  <p>${escapeHtml(content.intro)}</p>
  <table><tbody>${rows}</tbody></table>
  ${notes}
  <p>${escapeHtml(content.acceptance)}</p>
  <div class="sig">${SIGNATURE_TAG}<div class="label">${escapeHtml(content.signatureLabel)}</div></div>
</body></html>`;
}

/**
 * Build the letter for an offer from its current terms: the workspace document
 * template chosen on the offer, or the built-in letter. Money and dates follow
 * the candidate's language; the respond-by deadline is read in the workspace
 * timezone.
 */
export async function buildOfferLetter(input: {
  workspaceId: string;
  offer: Offer;
}): Promise<OfferLetter | null> {
  const { workspaceId, offer } = input;
  const recipient = await getOfferRecipient(workspaceId, offer.candidateId);
  if (!recipient?.email) {
    log.warn({ offerId: offer.id }, "offer letter: candidate has no email");
    return null;
  }
  const candidateName =
    [recipient.firstName, recipient.lastName].filter(Boolean).join(" ") || recipient.email;
  const locale = resolveEmailLocale(recipient.preferredEmailLocale);
  const timeZone = await getWorkspaceTimeZone(workspaceId);
  const base = { locale, candidateName, recipientEmail: recipient.email };

  if (offer.letterTemplateId) {
    const rendered = await renderTemplateForApplication({
      workspaceId,
      actorId: offer.createdById,
      templateId: offer.letterTemplateId,
      applicationId: offer.applicationId,
      offerId: offer.id,
      locale,
    });
    if (rendered.ok) {
      const pdf = await renderWorkflowDocumentPdf({ title: rendered.title, body: rendered.body });
      const html = `${HTML_HEAD}<h1>${escapeHtml(rendered.title)}</h1>${rendered.body}<div class="sig">${SIGNATURE_TAG}</div></body></html>`;
      return { ...base, pdf, html };
    }
    // An archived or broken template must not block the offer: use the
    // built-in letter and leave a trace.
    log.warn(
      { offerId: offer.id, templateId: offer.letterTemplateId, error: rendered.error },
      "offer letter: template unavailable, using the built-in letter",
    );
  }

  const t = translatorFor(locale, "features.offers.letter");
  const date = (value: Date | null, zone: string) =>
    value ? new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: zone }).format(value) : null;
  const salary = formatOfferComp(offer, locale, { annual: t("perYear"), monthly: t("perMonth") });
  const startDate = date(offer.startDate, "UTC");
  const respondBy = date(offer.expiresAt, timeZone);
  const companyName = recipient.companyName ?? t("fallbackCompany");
  const content: OfferLetterContent = {
    title: t("title"),
    companyName,
    greeting: t("greeting", { name: candidateName }),
    intro: t("intro", { job: offer.title, company: companyName }),
    rows: [
      { label: t("role"), value: offer.title },
      ...(salary ? [{ label: t("compensation"), value: salary }] : []),
      ...(offer.equity ? [{ label: t("equity"), value: offer.equity }] : []),
      ...(startDate ? [{ label: t("startDate"), value: startDate }] : []),
      ...(respondBy ? [{ label: t("respondBy"), value: respondBy }] : []),
    ],
    notes: offer.notes,
    acceptance: t("acceptance"),
    signatureLabel: t("signature"),
    pageFooter: (page, total) => t("pageFooter", { page, total }),
  };
  return { ...base, pdf: await buildOfferPdf(content), html: buildOfferHtml(content) };
}
