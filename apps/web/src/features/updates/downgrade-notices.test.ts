import { readFileSync } from "node:fs";
import path from "node:path";

import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";

import { DOWNGRADE_NOTICES, workflowProblem, type DowngradeNotice } from "@harly/db/downgrade";

import de from "../../../messages/de.json";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import fr from "../../../messages/fr.json";
import nl from "../../../messages/nl-NL.json";
import pt from "../../../messages/pt-BR.json";

const catalogs = { en, es, de, fr, "nl-NL": nl, "pt-BR": pt };
const codes = Object.keys(DOWNGRADE_NOTICES) as DowngradeNotice["code"][];
const kinds = ["trigger", "reentryLimit", "step", "action", "actionVersion", "waitMode", "waitKind", "waitEvent", "operator", "field"];

function render(locale: keyof typeof catalogs, code: string, values: DowngradeNotice["values"]) {
  const t = createTranslator({
    locale,
    messages: catalogs[locale],
    onError: (error) => {
      throw error;
    },
  });
  return t(`features.updates.downgradeCard.notices.${code}` as never, values as never) as string;
}

const samples = (code: DowngradeNotice["code"]) =>
  code === "automationPaused"
    ? kinds.map((kind) => ({ name: "Follow up", kind, detail: "x.y" }))
    : [1, 2].map((count) => ({ count, days: 180, record: "email_outbox 1 (emails_held)" }));

describe("downgrade notices", () => {
  it.each(codes)("%s reads the same in the web app in English as in the CLI", (code) => {
    for (const values of samples(code)) {
      expect(render("en", code, values)).toBe(DOWNGRADE_NOTICES[code](values));
    }
  });

  it.each(Object.keys(catalogs) as (keyof typeof catalogs)[])("%s has every notice", (locale) => {
    for (const code of codes) {
      for (const values of samples(code)) expect(render(locale, code, values)).not.toContain("{");
    }
  });

  it("names what 0.6 lacks by kind, not by an English sentence", () => {
    expect(workflowProblem({ triggerEvent: "stage.stale", reentryPolicy: null, conditions: [], actions: [], graph: null }))
      .toEqual({ kind: "trigger", detail: "stage.stale" });
  });

  // The card names each rule by its key; a missing label shows the key itself.
  it.each(Object.keys(catalogs) as (keyof typeof catalogs)[])("%s names every rule prepare counts", (locale) => {
    const source = readFileSync(path.resolve(process.cwd(), "../../packages/db/src/downgrade.ts"), "utf8");
    const rules = [...source.matchAll(/(?:change|hold|count)\((?:tx, )?out, "([a-z_]+)"/g)].map((match) => match[1]!);
    expect(rules).toContain("feedback_reminders_off");
    const labels = catalogs[locale].features.updates.downgradeCard.rules;
    expect([...new Set(rules)].filter((rule) => !(rule in labels))).toEqual([]);
  });
});
