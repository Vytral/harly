import "server-only";

import { getTranslations } from "@/i18n/server";

import { translateProviderMessage } from "./provider-messages";

export async function providerText(message: string): Promise<string> {
  const t = await getTranslations("server.candidates");
  return translateProviderMessage(message, (key, values) => t(key as never, values as never));
}

/** A stored code, or a source's own English sentence. */
export async function itemMessage(namespace: "errors" | "reasons" | "runErrors" | "undoReasons", code: string): Promise<string> {
  if (!/^[A-Za-z_]+$/.test(code)) return providerText(code);
  const t = await getTranslations("server.imports");
  if (namespace === "reasons") {
    const validation = await getTranslations("server.candidates.validation");
    if (validation.has(code as never)) return validation(code as never);
  }
  return t.has(`${namespace}.${code}` as never) ? t(`${namespace}.${code}` as never) : t("errors.failed");
}
