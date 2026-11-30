import "server-only";

import { PDFDocument, rgb } from "pdf-lib";

import { embedNativeUnicodeFont } from "./bake";

/** Localised content of the built-in offer letter. */
export type OfferLetterContent = {
  title: string;
  companyName: string;
  greeting: string;
  intro: string;
  rows: Array<{ label: string; value: string }>;
  notes: string | null;
  acceptance: string;
  signatureLabel: string;
  /** Footer for each page, e.g. "Page 1 of 2". */
  pageFooter: (page: number, total: number) => string;
};

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const MARGIN = 56;
const LABEL_WIDTH = 150;
const SIGNATURE_BLOCK_HEIGHT = 72;

type PdfFont = Awaited<ReturnType<typeof embedNativeUnicodeFont>>;

/** Wrap on spaces; a single word wider than the line is split by characters. */
function wrapText(value: string, font: PdfFont, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of value.split(/\r?\n/)) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push("");
      continue;
    }
    let current = "";
    const push = () => {
      if (current) lines.push(current);
      current = "";
    };
    for (const word of words) {
      let remaining = word;
      while (font.widthOfTextAtSize(remaining, size) > maxWidth) {
        let end = remaining.length;
        while (end > 1 && font.widthOfTextAtSize(remaining.slice(0, end), size) > maxWidth) end -= 1;
        push();
        lines.push(remaining.slice(0, end));
        remaining = remaining.slice(end);
      }
      const candidate = current ? `${current} ${remaining}` : remaining;
      if (current && font.widthOfTextAtSize(candidate, size) > maxWidth) {
        push();
        current = remaining;
      } else {
        current = candidate;
      }
    }
    push();
  }
  return lines;
}

/**
 * Render the built-in offer letter. Text is drawn with the bundled Unicode font
 * so names and terms in any script render, and flows onto as many pages as the
 * content needs. The signature line always sits at the end of the last page.
 */
export async function buildOfferPdf(content: OfferLetterContent): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await embedNativeUnicodeFont(doc);
  const textWidth = PAGE_WIDTH - MARGIN * 2;
  let page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  let y = PAGE_HEIGHT - MARGIN;

  const ensureSpace = (height: number) => {
    if (y - height < MARGIN) {
      page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
      y = PAGE_HEIGHT - MARGIN;
    }
  };

  function paragraph(
    value: string,
    options: { size?: number; bold?: boolean; gap?: number; color?: [number, number, number] } = {},
  ) {
    const size = options.size ?? 11;
    const color = rgb(...(options.color ?? [0.09, 0.09, 0.09]));
    for (const line of wrapText(value, font, size, textWidth)) {
      ensureSpace(size * 1.45);
      if (line) {
        page.drawText(line, { x: MARGIN, y, size, font, color });
        // The bundled font is a single weight; a tiny offset gives a bold face.
        if (options.bold) page.drawText(line, { x: MARGIN + 0.4, y, size, font, color });
      }
      y -= size * 1.45;
    }
    y -= options.gap ?? 6;
  }

  paragraph(content.title, { size: 22, bold: true, gap: 4 });
  paragraph(content.companyName, { color: [0.35, 0.35, 0.38], gap: 18 });
  paragraph(content.greeting, { gap: 10 });
  paragraph(content.intro, { gap: 18 });

  for (const row of content.rows) {
    const valueLines = wrapText(row.value, font, 10, textWidth - LABEL_WIDTH);
    ensureSpace(valueLines.length * 14 + 6);
    page.drawText(row.label, { x: MARGIN, y, size: 10, font, color: rgb(0.4, 0.4, 0.42) });
    for (const line of valueLines) {
      page.drawText(line, { x: MARGIN + LABEL_WIDTH, y, size: 10, font, color: rgb(0.09, 0.09, 0.09) });
      page.drawText(line, { x: MARGIN + LABEL_WIDTH + 0.35, y, size: 10, font, color: rgb(0.09, 0.09, 0.09) });
      y -= 14;
    }
    y -= 6;
  }
  y -= 14;

  if (content.notes) paragraph(content.notes, { gap: 18 });
  paragraph(content.acceptance, { gap: 36 });

  ensureSpace(SIGNATURE_BLOCK_HEIGHT);
  page.drawLine({
    start: { x: MARGIN, y: y - 4 },
    end: { x: MARGIN + 260, y: y - 4 },
    thickness: 1,
    color: rgb(0.75, 0.75, 0.75),
  });
  page.drawText(content.signatureLabel, {
    x: MARGIN,
    y: y - 18,
    size: 9,
    font,
    color: rgb(0.45, 0.45, 0.48),
  });

  const pages = doc.getPages();
  pages.forEach((current, index) => {
    current.drawText(content.pageFooter(index + 1, pages.length), {
      x: MARGIN,
      y: 28,
      size: 8,
      font,
      color: rgb(0.45, 0.45, 0.48),
    });
  });

  return Buffer.from(await doc.save());
}
