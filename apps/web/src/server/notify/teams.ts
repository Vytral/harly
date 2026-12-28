import "server-only";

import { isTeamsWebhookUrl } from "@/lib/notify/teams-url";
import { safeFetchHttp } from "@/lib/ssrf";

/**
 * Posting to a Teams channel through a Workflows webhook. The address carries
 * its own signature, so no error from here repeats it or the host.
 */

/** Teams refuses a message above 28 KB. */
const MAX = { title: 200, detail: 300, message: 4000, field: 200 } as const;

function clean(value: string, max: number): string {
  const text = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").toWellFormed();
  return text.length > max ? `${text.slice(0, max - 1).toWellFormed()}…` : text;
}

/**
 * A `TextRun` is shown as written. A `TextBlock` or a fact would read Markdown,
 * and names and job titles can come from anyone who fills in the public form.
 */
function line(text: string, style: Record<string, unknown> = {}) {
  return { type: "RichTextBlock", inlines: [{ type: "TextRun", text, ...style }] };
}

export function teamsPayload(input: {
  title: string;
  detail: string | null;
  message?: string | null;
  fields: { name: string; value: string }[];
  href: string;
  footer: string;
}) {
  const body = [
    line(clean(input.title, MAX.title), { weight: "Bolder", size: "Medium" }),
    ...(input.detail ? [line(clean(input.detail, MAX.detail))] : []),
    ...(input.message ? [line(clean(input.message, MAX.message))] : []),
    ...input.fields.map((field) => line(clean(`${field.name}: ${field.value}`, MAX.field), { isSubtle: true })),
    line(clean(input.footer, MAX.title), { isSubtle: true, size: "Small" }),
  ];
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body,
          actions: [{ type: "Action.OpenUrl", title: "Open in Harly", url: input.href }],
        },
      },
    ],
  };
}

/** A request the flow accepts and that posts no card: the check of the Test button. */
export const TEAMS_EMPTY_MESSAGE = { type: "message", attachments: [] };

export async function postTeams(
  webhookUrl: string,
  payload: unknown,
  options: { signal?: AbortSignal; headers?: Record<string, string> } = {},
): Promise<Response> {
  if (!isTeamsWebhookUrl(webhookUrl)) throw new Error("Blocked host: not a Teams webhook address.");
  const body = JSON.stringify(payload);
  const response = await safeFetchHttp(webhookUrl, {
    method: "POST",
    headers: {
      ...options.headers,
      "Content-Type": "application/json",
      "Content-Length": String(Buffer.byteLength(body)),
    },
    body,
    signal: options.signal ?? AbortSignal.timeout(8000),
  });
  await response.body?.cancel();
  return response;
}
