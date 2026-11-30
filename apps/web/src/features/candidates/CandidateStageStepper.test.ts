import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join(",")}` : key,
}));
vi.mock("lucide-react", () => ({ Check: () => null }));
vi.mock("@/features/pipeline/use-labels", () => ({
  useStageLabel: () => (name: string) => name,
}));

import { CandidateStageStepper } from "./CandidateStageStepper";

const stages = [
  { id: "a", name: "Applied", kind: "applied" as const, order: 0 },
  { id: "b", name: "Entrevista técnica", kind: "interview" as const, order: 1 },
  { id: "c", name: "Propuesta", kind: "offer" as const, order: 2 },
  { id: "d", name: "Contratado", kind: "hired" as const, order: 3 },
  { id: "e", name: "Descartado", kind: "rejected" as const, order: 4 },
];

const render = (currentStageId: string | null) =>
  renderToStaticMarkup(createElement(CandidateStageStepper, { stages, currentStageId }));

describe("CandidateStageStepper", () => {
  it("is built from the job's own open stages, in order, without terminal ones", () => {
    const markup = render("b");
    expect(markup).toContain("Applied");
    expect(markup).toContain("Entrevista técnica");
    expect(markup).toContain("Propuesta");
    expect(markup).not.toContain("Contratado");
    expect(markup).not.toContain("Descartado");
    expect(markup.indexOf("Applied")).toBeLessThan(markup.indexOf("Propuesta"));
  });

  it("marks the current stage by id, whatever it is called", () => {
    expect(render("c")).toMatch(/aria-current="step"[^>]*>[^<]*Propuesta/);
  });

  it("renders nothing for a terminal or unknown stage", () => {
    expect(render("d")).toBe("");
    expect(render("e")).toBe("");
    expect(render(null)).toBe("");
  });
});
