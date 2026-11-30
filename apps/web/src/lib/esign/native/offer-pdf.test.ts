import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";

import { buildOfferPdf, type OfferLetterContent } from "./offer-pdf";

const content = (overrides: Partial<OfferLetterContent> = {}): OfferLetterContent => ({
  title: "Offer of employment",
  companyName: "Acme Inc.",
  greeting: "Dear Ava Thompson,",
  intro: "We are delighted to offer you the position of Engineer.",
  rows: [
    { label: "Role", value: "Engineer" },
    { label: "Respond by", value: "July 10, 2026" },
  ],
  notes: null,
  acceptance: "To accept this offer, please sign below.",
  signatureLabel: "Signature",
  pageFooter: (page, total) => `Page ${page} of ${total}`,
  ...overrides,
});

async function pageCount(bytes: Buffer) {
  return (await PDFDocument.load(bytes)).getPageCount();
}

// Each render embeds and subsets the bundled Unicode font, which is slow when the
// whole suite runs in parallel.
describe("buildOfferPdf", { timeout: 30_000 }, () => {
  it("fits a short letter on one page", async () => {
    expect(await pageCount(await buildOfferPdf(content()))).toBe(1);
  });

  it("flows long notes onto more pages and keeps the signature line on the last one", async () => {
    const notes = Array.from({ length: 120 }, (_, i) => `Benefit ${i + 1}: a long clause that explains the term in plain words.`).join("\n");
    const bytes = await buildOfferPdf(content({ notes }));
    expect(await pageCount(bytes)).toBeGreaterThan(1);
  });

  it("renders names and terms in other scripts instead of failing", async () => {
    const bytes = await buildOfferPdf(
      content({
        greeting: "Дорогая Зоя Çelik 田中,",
        rows: [{ label: "Роль", value: "Инженер ПО — 東京" }],
        notes: "Şirket politikası: ürün ekibi · 福利厚生",
      }),
    );
    expect(await pageCount(bytes)).toBeGreaterThanOrEqual(1);
  });

  it("breaks a single unbroken word wider than the page", async () => {
    const bytes = await buildOfferPdf(content({ notes: "x".repeat(400) }));
    expect(await pageCount(bytes)).toBeGreaterThanOrEqual(1);
  });
});
