import { getCloudflareContext } from "@opennextjs/cloudflare";
import { readFileSync } from "node:fs";
import path from "node:path";
import type en from "../../messages/en.json";
import type { Locale } from "./config";
import { mergeMessages } from "./messages";

// No catalog is bundled, English included: they are static assets the Worker
// loads (cloudflare/worker.js). next.config.ts swaps every import of ./catalogs.
function loaded(): Record<Locale, typeof en> | null {
  // Next prerenders a few public pages under Node during the Worker build.
  if (!("Cloudflare" in globalThis)) return null;
  return (getCloudflareContext().env as unknown as { HARLY_CATALOGS: Record<Locale, typeof en> }).HARLY_CATALOGS;
}

let fromDisk: typeof en | undefined;
function english(): typeof en {
  return (fromDisk ??= JSON.parse(readFileSync(path.join(process.cwd(), "messages/en.json"), "utf8")) as typeof en);
}

export function catalogFor(locale: Locale) {
  return loaded()?.[locale] ?? english();
}

export function messagesFor(locale: Locale) {
  const catalogs = loaded();
  return catalogs ? mergeMessages(catalogs.en, catalogs[locale]) : english();
}
