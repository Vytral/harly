import type { TemplateType } from "./shared";

export type TemplateText = { subject: string; body: string };

/** What the editor holds when Save is pressed. */
export type TemplateDraft = {
  /** Null until the template exists. */
  templateId: string | null;
  name: string;
  type: TemplateType;
  /** The default-language text, or null when nothing about the template itself changed. */
  base: TemplateText | null;
  /** The other languages that changed. */
  variants: Array<{ locale: string } & TemplateText>;
};

type Result = { success: boolean; error?: string };

/** The server actions a save uses. Each one checks permission and validates by itself. */
export type SaveActions = {
  create: (input: { name: string; type: TemplateType } & TemplateText) => Promise<Result & { templateId?: string }>;
  update: (input: { templateId: string; name: string; type: TemplateType } & TemplateText) => Promise<Result>;
  saveVariant: (input: { templateId: string; locale: string } & TemplateText) => Promise<Result>;
};

/** Languages are locale codes; null is the template's own default text. */
export type TemplateSaveOutcome = {
  templateId: string | null;
  saved: Array<string | null>;
  failed: Array<{ locale: string | null; error: string }>;
  /** Not attempted, because the default text has to be saved before them. */
  skipped: string[];
};

/** The languages whose text differs from what is stored, including ones never stored. */
export function changedLanguages(
  locales: readonly string[],
  current: Readonly<Record<string, TemplateText | undefined>>,
  saved: Readonly<Record<string, TemplateText | undefined>>,
): TemplateDraft["variants"] {
  return locales.flatMap((locale) => {
    const text = current[locale];
    const stored = saved[locale];
    if (!text || (stored && stored.subject === text.subject && stored.body === text.body)) return [];
    return [{ locale, subject: text.subject, body: text.body }];
  });
}

/**
 * Save everything that changed: the template first (a language needs it to
 * exist, and is checked against its type), then each language. One language
 * failing does not stop the others. Never throws, so the caller can always
 * keep the text on screen and say what is left.
 */
export async function saveTemplate(
  draft: TemplateDraft,
  actions: SaveActions,
  genericError: string,
): Promise<TemplateSaveOutcome> {
  const attempt = async <T extends Result>(run: () => Promise<T>): Promise<T | Result> => {
    try {
      return await run();
    } catch {
      return { success: false };
    }
  };
  const outcome: TemplateSaveOutcome = { templateId: draft.templateId, saved: [], failed: [], skipped: [] };

  if (draft.base) {
    const { name, type, base } = draft;
    const { templateId } = draft;
    const result: Result & { templateId?: string } = await attempt(() =>
      templateId ? actions.update({ templateId, name, type, ...base }) : actions.create({ name, type, ...base }),
    );
    if (result.success) {
      outcome.saved.push(null);
      outcome.templateId ??= result.templateId ?? null;
    } else {
      outcome.failed.push({ locale: null, error: result.error ?? genericError });
    }
  }
  if (outcome.failed.length > 0 || !outcome.templateId) {
    outcome.skipped = draft.variants.map((variant) => variant.locale);
    return outcome;
  }

  const templateId = outcome.templateId;
  for (const variant of draft.variants) {
    const result = await attempt(() => actions.saveVariant({ templateId, ...variant }));
    if (result.success) outcome.saved.push(variant.locale);
    else outcome.failed.push({ locale: variant.locale, error: result.error ?? genericError });
  }
  return outcome;
}
