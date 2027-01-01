import { readFileSync } from "node:fs";
import path from "node:path";

import type en from "../../messages/en.json";
import type { Locale } from "./config";
import { mergeMessages } from "./messages";

// Read from disk, not imported. As modules the six languages were compiled
// again into every server layer, and the image build ran out of memory.
// next.config.ts ships the files with the standalone server.
const loaded = new Map<Locale, typeof en>();

/** One language as written, without the English fill. */
export function catalogFor(locale: Locale): typeof en {
  let catalog = loaded.get(locale);
  if (!catalog) {
    catalog = JSON.parse(readFileSync(path.join(process.cwd(), "messages", `${locale}.json`), "utf8")) as typeof en;
    // A translation edited during `next dev` shows without a restart.
    if (process.env.NODE_ENV !== "development") loaded.set(locale, catalog);
  }
  return catalog;
}

/** Full messages for a language, with English filling any gap. */
export function messagesFor(locale: Locale) {
  return mergeMessages(catalogFor("en"), catalogFor(locale));
}
