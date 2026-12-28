import { readFileSync, statSync } from "node:fs";

import { simpleParser, type ParsedMail } from "mailparser";

import { E2E_SMTP_CAPTURE } from "./constants";

/** Where the capture ends now, to read only what arrives after. In bytes. */
export function captureSize() {
  try {
    return statSync(E2E_SMTP_CAPTURE).size;
  } catch {
    return 0;
  }
}

/**
 * The first link a message to `recipient` carries, among those captured after
 * `offset`. Each message is read on its own: other mail can arrive in between.
 */
export async function waitForMailedLink(offset: number, recipient: string, pattern: RegExp) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const messages = readFileSync(E2E_SMTP_CAPTURE)
        .subarray(offset)
        .toString("utf8")
        .split("---HARLY_E2E_MESSAGE---")
        .filter((message) => message.trim());
      for (const source of messages) {
        const message = await simpleParser(source.trimStart());
        if (!recipientsOf(message).includes(recipient.toLowerCase())) continue;
        const link = [message.text, message.html].filter(Boolean).join("\n").match(pattern)?.[0];
        if (link) return link.replaceAll("&amp;", "&");
      }
    } catch {
      // The SMTP process may not have written its first capture yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`No mail with that link was captured for ${recipient} in ${E2E_SMTP_CAPTURE}.`);
}

function recipientsOf({ to }: ParsedMail) {
  return [to ?? []].flat().flatMap((group) => group.value.map((entry) => entry.address?.toLowerCase() ?? ""));
}
