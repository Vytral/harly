import { describe, expect, it } from "vitest";

import { stageMoveOffersEmail } from "@/features/pipeline/stage-email-offer";

describe("stageMoveOffersEmail", () => {
  const to = { order: 3, candidateUpdatesEnabled: true };

  it("offers the email for a forward move into a stage with candidate updates on", () => {
    expect(stageMoveOffersEmail({ fromOrder: 1, toStage: to })).toBe(true);
  });

  it("does not offer it for a backward or same-position move", () => {
    expect(stageMoveOffersEmail({ fromOrder: 4, toStage: to })).toBe(false);
    expect(stageMoveOffersEmail({ fromOrder: 3, toStage: to })).toBe(false);
  });

  it("does not offer it when the stage has updates off, or is unknown", () => {
    expect(stageMoveOffersEmail({ fromOrder: 1, toStage: { order: 3, candidateUpdatesEnabled: false } })).toBe(false);
    expect(stageMoveOffersEmail({ fromOrder: 1, toStage: { order: 3 } })).toBe(false);
  });

  it("does not offer it when the origin is unknown", () => {
    expect(stageMoveOffersEmail({ fromOrder: null, toStage: to })).toBe(false);
  });
});
