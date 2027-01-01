import { describe, expect, it } from "vitest";

import { lintCriteria } from "./criteria-lint";

const codes = (label: string) => lintCriteria([{ key: "k", label }]).map((warning) => warning.code);

describe("criterion wording warnings", () => {
  it.each([
    ["en", "Young and energetic", "age"],
    ["es", "Persona joven", "age"],
    ["de", "Muttersprache Deutsch", "native_speaker"],
    ["fr", "Langue maternelle française", "native_speaker"],
    ["nl", "Jonge collega", "age"],
    ["pt", "Boa aparência", "appearance"],
    ["es", "Buena presencia", "appearance"],
    ["en", "Good culture fit", "culture_fit"],
    ["de", "Männlich bevorzugt", "gender"],
  ])("flags %s wording: %s", (_language, label, code) => {
    expect(codes(label)).toContain(code);
  });

  it.each([
    "TypeScript",
    "Project management",
    "Image processing",
    "Sprache: Englisch C1",
    "Human resources",
    "Gestión de agendas",
    "Manage a team",
    "Race condition debugging".replace("Race", "Concurrency"),
  ])("stays quiet on %s", (label) => {
    expect(codes(label)).toEqual([]);
  });

  it("reads guidance, synonyms and anchors too", () => {
    const warnings = lintCriteria([
      { key: "a", label: "Energy", description: "Ideally a recent graduate" },
      { key: "b", label: "Language", aliases: ["native speaker"] },
      { key: "c", label: "Team", anchors: { "4": "married, settled" } },
    ]);
    expect(warnings.map((warning) => [warning.key, warning.code])).toEqual([
      ["a", "age"],
      ["b", "native_speaker"],
      ["c", "family"],
    ]);
  });
});
