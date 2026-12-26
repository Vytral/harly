import { describe, expect, it, vi } from "vitest";

import { changedLanguages, saveTemplate, type SaveActions, type TemplateDraft } from "./save-template";

const text = (subject: string) => ({ subject, body: `<p>${subject}</p>` });
const ok = { success: true } as const;

function fakeServer(overrides: Partial<Record<string, string | Error>> = {}) {
  const calls: string[] = [];
  const answer = (key: string) => {
    calls.push(key);
    const outcome = overrides[key];
    if (outcome instanceof Error) throw outcome;
    return outcome ? { success: false, error: outcome } : ok;
  };
  const actions: SaveActions = {
    create: vi.fn(async () => {
      const result = answer("create");
      return result.success ? { success: true, templateId: "new-1" } : result;
    }),
    update: vi.fn(async () => answer("update")),
    saveVariant: vi.fn(async ({ locale }) => answer(locale)),
  };
  return { actions, calls };
}

const draft = (over: Partial<TemplateDraft> = {}): TemplateDraft => ({
  templateId: "tpl-1",
  name: "Invite",
  type: "general",
  base: text("Hello"),
  variants: [
    { locale: "es", ...text("Hola") },
    { locale: "de", ...text("Hallo") },
  ],
  ...over,
});

describe("saveTemplate", () => {
  it("saves the default text and every changed language in one go", async () => {
    const { actions, calls } = fakeServer();
    const result = await saveTemplate(draft(), actions, "generic");
    expect(calls).toEqual(["update", "es", "de"]);
    expect(actions.saveVariant).toHaveBeenCalledWith({ templateId: "tpl-1", locale: "es", ...text("Hola") });
    expect(result).toEqual({ templateId: "tpl-1", saved: [null, "es", "de"], failed: [], skipped: [] });
  });

  it("saves changed languages when the default text did not change", async () => {
    const { actions, calls } = fakeServer();
    const result = await saveTemplate(draft({ base: null }), actions, "generic");
    expect(calls).toEqual(["es", "de"]);
    expect(result.saved).toEqual(["es", "de"]);
  });

  it("creates a new template before writing its languages to it", async () => {
    const { actions, calls } = fakeServer();
    const result = await saveTemplate(draft({ templateId: null }), actions, "generic");
    expect(calls).toEqual(["create", "es", "de"]);
    expect(actions.saveVariant).toHaveBeenCalledWith(expect.objectContaining({ templateId: "new-1" }));
    expect(result.templateId).toBe("new-1");
  });

  it("names the language that failed and still saves the others", async () => {
    const { actions, calls } = fakeServer({ es: "Enter a subject." });
    const result = await saveTemplate(draft(), actions, "generic");
    expect(calls).toEqual(["update", "es", "de"]);
    expect(result).toEqual({
      templateId: "tpl-1",
      saved: [null, "de"],
      failed: [{ locale: "es", error: "Enter a subject." }],
      skipped: [],
    });
  });

  it("keeps the id of a template it created when a language then fails, so saving again does not create a second one", async () => {
    const first = fakeServer({ es: "Try again." });
    const result = await saveTemplate(draft({ templateId: null }), first.actions, "generic");
    expect(result.templateId).toBe("new-1");
    const second = fakeServer();
    await saveTemplate(draft({ templateId: result.templateId, base: null }), second.actions, "generic");
    expect(second.calls).not.toContain("create");
  });

  it("does not write languages when the default text is refused, and says they are pending", async () => {
    const { actions, calls } = fakeServer({ update: "A template with that name already exists." });
    const result = await saveTemplate(draft(), actions, "generic");
    expect(calls).toEqual(["update"]);
    expect(result).toEqual({
      templateId: "tpl-1",
      saved: [],
      failed: [{ locale: null, error: "A template with that name already exists." }],
      skipped: ["es", "de"],
    });
  });

  it("reports a request that never came back instead of throwing the editor away", async () => {
    const { actions } = fakeServer({ es: new Error("fetch failed") });
    const result = await saveTemplate(draft(), actions, "Could not save the template.");
    expect(result.saved).toEqual([null, "de"]);
    expect(result.failed).toEqual([{ locale: "es", error: "Could not save the template." }]);
  });
});

describe("changedLanguages", () => {
  it("lists edited and newly added languages only, in order", () => {
    const saved = { es: text("Hola"), de: text("Hallo") };
    const current = { es: text("Hola"), de: { ...text("Hallo"), body: "<p>Neu</p>" }, fr: text("Bonjour") };
    expect(changedLanguages(["es", "de", "fr"], current, saved)).toEqual([
      { locale: "de", subject: "Hallo", body: "<p>Neu</p>" },
      { locale: "fr", ...text("Bonjour") },
    ]);
  });
});
