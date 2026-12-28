import { describe, expect, it } from "vitest";

import de from "../../messages/de.json";
import en from "../../messages/en.json";
import es from "../../messages/es.json";
import fr from "../../messages/fr.json";
import nl from "../../messages/nl-NL.json";
import pt from "../../messages/pt-BR.json";
import committed from "./client-namespaces.json";
import { deriveClientNamespaces, readModule } from "./derive-client-namespaces";
import { pickMessages } from "./pick";

const derived = deriveClientNamespaces();
const read = (messages: unknown, namespace: string) =>
  namespace.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], messages);

describe("the messages sent to the browser", () => {
  it("reaches every page through a part of the app that declares what to send", () => {
    expect(derived.unscoped).toEqual([]);
  });

  it("can tell which namespace every client component reads", () => {
    expect(derived.problems).toEqual([]);
  });

  it("lists what each part reads. Fix with `pnpm --filter web generate:client-namespaces`", () => {
    expect(committed).toEqual(derived.namespaces);
  });

  it.each(Object.entries({ en, es, de, fr, "nl-NL": nl, "pt-BR": pt }))("holds everything listed, in %s", (_, messages) => {
    for (const list of Object.values(committed)) {
      const picked = pickMessages(messages, list);
      for (const namespace of list) {
        expect(read(messages, namespace), namespace).toBeDefined();
        expect(read(picked, namespace), namespace).toEqual(read(messages, namespace));
      }
    }
  });

  it("keeps the staff app's messages off candidates' pages", () => {
    for (const scope of ["public", "portal", "link"] as const) {
      const picked = pickMessages(en, committed[scope]) as Record<string, unknown>;
      expect(picked.server).toBeUndefined();
      expect(picked.shell).toBeUndefined();
      expect(JSON.stringify(picked).length).toBeLessThan(JSON.stringify(en).length / 10);
    }
  });

  it("sees a namespace however it is written, and says when it cannot", () => {
    const module = readModule(
      "Example.tsx",
      `"use client";
      import { useTranslations as useWords } from "next-intl";
      import type { Kind } from "./types";
      const NS = "features.one";
      const PANELS = { a: { namespace: "features.two" } };
      export function Example({ namespace, id, other }) {
        useWords("features.zero");
        useWords(NS);
        useWords(namespace);
        useWords(\`features.three.\${id}\`);
        useWords(other);
        useWords();
        return import("./Later");
      }`,
    );
    expect(module.imports).toEqual(["next-intl", "./Later"]);
    expect(module.namespaces).toEqual(["features.zero", "features.one", "features.two", "features.three"]);
    expect(module.problems).toHaveLength(2);
  });
});
