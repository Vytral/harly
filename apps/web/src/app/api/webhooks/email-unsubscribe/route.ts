import { NextResponse, type NextRequest } from "next/server";

import { addSuppression } from "@/lib/email/suppression";
import { verifyUnsubscribeToken } from "@/lib/email/unsubscribe-token";
import { createLogger } from "@/lib/logger";

const log = createLogger("api-email-unsubscribe");

export const runtime = "nodejs";

function page(title: string, body: string, form?: { token: string }) {
  const escape = (value: string) =>
    value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>body{font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem;color:#1b1b1b}button{font:inherit;padding:.6rem 1rem;border:0;border-radius:.4rem;background:#1b1b1b;color:#fff;cursor:pointer}</style></head><body><h1>${escape(title)}</h1><p>${escape(body)}</p>${form ? `<form method="post" action="?token=${escape(form.token)}"><button type="submit">Unsubscribe</button></form>` : ""}</body></html>`;
  return new NextResponse(html, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

/**
 * The page a recipient reaches from an email's unsubscribe link. It only asks
 * for confirmation: mail scanners follow links, and a GET must not unsubscribe
 * anyone. Mail apps that support one-click unsubscribe (RFC 8058) POST instead.
 */
export function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token") ?? "";
  if (!verifyUnsubscribeToken(token)) {
    return page("Link not valid", "This unsubscribe link is not valid or has been altered.");
  }
  return page(
    "Unsubscribe",
    "Stop receiving bulk and automated messages from this company. You will still receive messages about your own application.",
    { token },
  );
}

export async function POST(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token") ?? "";
  const verified = verifyUnsubscribeToken(token);
  if (!verified) {
    return page("Link not valid", "This unsubscribe link is not valid or has been altered.");
  }
  try {
    await addSuppression({
      workspaceId: verified.workspaceId,
      email: verified.email,
      reason: "unsubscribe",
    });
  } catch (error) {
    log.error(error, "unsubscribe could not be saved");
    return new NextResponse("Temporarily unavailable.", { status: 500 });
  }
  return page("You are unsubscribed", "You will no longer receive bulk or automated messages from this company.");
}
