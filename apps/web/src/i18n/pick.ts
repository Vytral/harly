import type { AbstractIntlMessages } from "next-intl";

/** The part of a catalog under the given namespaces (`features.portal`, …). */
export function pickMessages(messages: AbstractIntlMessages, namespaces: readonly string[]): AbstractIntlMessages {
  const picked: AbstractIntlMessages = {};
  for (const namespace of namespaces) {
    const parts = namespace.split(".");
    let from: AbstractIntlMessages | string | undefined = messages;
    for (const part of parts) from = typeof from === "object" ? from[part] : undefined;
    if (from === undefined) continue;
    let into = picked;
    for (const part of parts.slice(0, -1)) into = (into[part] ??= {}) as AbstractIntlMessages;
    into[parts.at(-1)!] = from;
  }
  return picked;
}
