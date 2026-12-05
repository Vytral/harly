import { NextResponse, type NextRequest } from "next/server";

import { parseResendDeliveryEvent, verifyResendSignature } from "@harly/emails";

import { applyDeliveryEvent } from "@/lib/email/delivery-events";
import { getWorkspaceInboundEmailConfig } from "@/lib/email/config";
import { createLogger } from "@/lib/logger";
import { BodyTooLargeError, rateLimitWebhookIp, readBodyWithLimit } from "@/lib/webhook-request";

const log = createLogger("api-email-events-webhook");

export const runtime = "nodejs";

/** Delivery events are small JSON documents. Anything larger is not from the provider. */
const MAX_EVENT_BYTES = 256 * 1024;

/**
 * Resend delivery events: `email.bounced` and `email.complained`. Subscribe a
 * Resend webhook to those two events and point it here. The signing secret is
 * either `RESEND_WEBHOOK_SECRET` (one webhook for the whole deployment) or,
 * with `?ws=<workspace id>`, the workspace's inbound-email webhook secret.
 * Every other event type is acknowledged and ignored.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ provider: string }> },
) {
  // Public and unauthenticated: throttle per caller before any work, like the
  // other provider webhooks.
  const throttled = await rateLimitWebhookIp(request, "email-events");
  if (throttled) return throttled;

  const { provider } = await params;
  if (provider !== "resend") {
    return NextResponse.json({ error: "Unknown provider." }, { status: 400 });
  }

  let rawBody: string;
  try {
    // Stops reading as soon as the body passes the limit, with or without a
    // Content-Length header.
    rawBody = await readBodyWithLimit(request, MAX_EVENT_BYTES);
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return NextResponse.json({ error: "Payload too large." }, { status: 413 });
    }
    return NextResponse.json({ error: "Could not read request." }, { status: 400 });
  }

  // An unknown workspace and a wrong signature answer identically.
  const rejected = () => NextResponse.json({ error: "Invalid signature." }, { status: 401 });

  const workspaceId = request.nextUrl.searchParams.get("ws");
  const secrets: string[] = [];
  if (process.env.RESEND_WEBHOOK_SECRET) secrets.push(process.env.RESEND_WEBHOOK_SECRET);
  if (workspaceId) {
    try {
      const config = await getWorkspaceInboundEmailConfig(workspaceId);
      if (config?.provider === "resend") secrets.push(config.webhookSecret);
    } catch (error) {
      log.error(error, "email events config lookup failed");
      return NextResponse.json({ error: "Temporarily unavailable." }, { status: 503 });
    }
  }
  if (!secrets.some((secret) => verifyResendSignature(rawBody, request.headers, secret))) {
    return rejected();
  }

  const event = parseResendDeliveryEvent(rawBody);
  if (!event) return NextResponse.json({ ok: true, ignored: true });

  try {
    const outcome = await applyDeliveryEvent(event, workspaceId);
    return NextResponse.json({ ok: true, handled: outcome.handled });
  } catch (error) {
    // Database trouble is transient and applying an event is idempotent, so ask for a redelivery.
    log.error(error, "email delivery event could not be applied");
    return NextResponse.json({ error: "Temporarily unavailable." }, { status: 500 });
  }
}
