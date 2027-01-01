import { NextResponse, type NextRequest, after } from "next/server";

import { linkPurposeHandler } from "@/features/candidate-links/purposes";
import { CandidateLinkBusy } from "@/features/candidate-links/purposes/define";
import { redeemCandidateLink } from "@/features/candidate-links/redeem";
import { readCandidateLink } from "@/features/candidate-links/service";
import { createLogger } from "@/lib/logger";
import { auditPortalEvent } from "@/lib/portal-credentials";
import { isSameOriginFormPost } from "@/lib/portal-form-origin";
import { currentOriginHash, passesPortalRateLimit } from "@/lib/portal-rate-limit";
import { establishPortalSession } from "@/lib/portal-session";
import { getHarlyPublicOrigin } from "@/lib/public-origin";

export const runtime = "nodejs";

const log = createLogger("candidate-links");

function redirectTo(path: string): NextResponse {
  const response = NextResponse.redirect(new URL(path, getHarlyPublicOrigin()), 303);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

/**
 * The buttons of `/c/<token>`. Opening a link never gets here, so mail scanners
 * and previews spend nothing. The token travels in the body, and every refusal
 * answers alike: back to the link's page, which says what it may.
 */
export async function POST(request: NextRequest) {
  let token = "";
  let renew = false;
  let form = new FormData();
  try {
    form = await request.formData();
    const value = form.get("token");
    // Only the characters of a token may reach the redirect.
    if (typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value)) token = value;
    renew = form.get("intent") === "renew";
  } catch {
    token = "";
  }
  const page = `/c/${token || "invalid"}`;
  if (!isSameOriginFormPost(request)) return redirectTo(page);

  try {
    const origin = await currentOriginHash();
    if (renew) {
      const allowed = await passesPortalRateLimit(`link-renew:${origin}`, [{ limit: 10, windowMs: 60 * 60_000 }]);
      // After the response, so it takes the same time whether or not mail goes out.
      after(async () => {
        if (!allowed) return;
        try {
          const found = await readCandidateLink(token);
          if (found && found.state !== "valid") {
            await linkPurposeHandler(found.link.purpose)?.renew?.(found.link);
          }
        } catch (error) {
          log.error({ error }, "candidate link renewal failed");
        }
      });
      return redirectTo(`${page}?sent=1`);
    }

    if (!(await passesPortalRateLimit(`link:${origin}`, [{ limit: 30, windowMs: 10 * 60_000 }]))) {
      return redirectTo(page);
    }
    const outcome = await redeemCandidateLink(token, form);
    if (!outcome) return redirectTo(page);
    if (outcome.signIn) {
      const { candidateId, workspaceId } = outcome.signIn;
      await establishPortalSession(candidateId, workspaceId, request.headers.get("user-agent")?.slice(0, 300));
      await auditPortalEvent({
        workspaceId,
        candidateId,
        action: "portal.login",
        metadata: { method: "first_entry_link" },
      });
    }
    const response = redirectTo(outcome.redirectTo ?? page);
    if (outcome.cookie) {
      const { name, value, maxAge } = outcome.cookie;
      response.cookies.set(name, value, {
        maxAge,
        httpOnly: true,
        sameSite: "lax",
        secure: getHarlyPublicOrigin().startsWith("https:"),
        path: "/",
      });
    }
    return response;
  } catch (error) {
    if (error instanceof CandidateLinkBusy) return redirectTo(`${page}?retry=1`);
    log.error({ error }, "candidate link could not be redeemed");
    return redirectTo(page);
  }
}
