import { getCloudflareContext } from "@opennextjs/cloudflare";
import en from "../../messages/en.json";
import type { Locale } from "./config";
import { mergeMessages } from "./messages";

export function messagesFor(locale: Locale) {
  // Next prerenders a few public pages under Node during the Worker build.
  if (!("Cloudflare" in globalThis)) return en;
  const { HARLY_CATALOGS } = getCloudflareContext().env as unknown as {
    HARLY_CATALOGS: Record<Locale, typeof en>;
  };
  return mergeMessages(HARLY_CATALOGS.en, HARLY_CATALOGS[locale]);
}
