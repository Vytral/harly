import { NextRequest, NextResponse } from "next/server";
import {
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import { eq, and } from "drizzle-orm";
import { db, member, passkeys } from "@harly/db";
import { auth } from "@/lib/auth";
import { refuseBlockedSession } from "@/server/security/refuse-blocked-session";
import { createLogger } from "@/lib/logger";
import { RP_ID, ORIGIN, storeChallenge, consumeChallenge } from "@/lib/passkey";
import { issueReauthToken } from "@/server/security/reauth";

const log = createLogger("api-passkey-authenticate");

// GET , generate authentication options for the authenticated user (for re-auth flows).
export async function GET(req: NextRequest) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const refusal = await refuseBlockedSession(session, req.headers);
  if (refusal) return refusal;

  const userPasskeys = await db
    .select({ credentialId: passkeys.credentialId, transports: passkeys.transports })
    .from(passkeys)
    .where(eq(passkeys.userId, session.user.id));

  if (userPasskeys.length === 0) {
    return NextResponse.json({ error: "No passkeys registered" }, { status: 400 });
  }

  const options = await generateAuthenticationOptions({
    rpID: RP_ID,
    userVerification: "preferred",
    allowCredentials: userPasskeys.map((p) => ({
      id: p.credentialId,
      transports: p.transports
        ? (JSON.parse(p.transports) as AuthenticatorTransport[])
        : undefined,
    })),
  });

  const challenge = await storeChallenge(session.user.id, options.challenge, "authentication");

  return NextResponse.json({ ...options, challengeId: challenge.id });
}

// POST , verify authentication response (used for passkey-as-2FA or re-auth).
export async function POST(req: NextRequest) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const refusal = await refuseBlockedSession(session, req.headers);
  if (refusal) return refusal;

  const body = await req.json();
  const { challengeId, ...authenticationResponse } = body;

  const expectedChallenge = typeof challengeId === "string"
    ? await consumeChallenge(challengeId, session.user.id, "authentication")
    : null;
  if (!expectedChallenge) {
    return NextResponse.json(
      { error: "Challenge expired or not found" },
      { status: 400 },
    );
  }

  const [storedPasskey] = await db
    .select()
    .from(passkeys)
    .where(
      and(
        eq(passkeys.credentialId, body.id),
        eq(passkeys.userId, session.user.id),
      ),
    )
    .limit(1);

  if (!storedPasskey) {
    return NextResponse.json({ error: "Passkey not found" }, { status: 400 });
  }

  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: authenticationResponse,
      expectedChallenge,
      expectedOrigin: ORIGIN,
      expectedRPID: RP_ID,
      credential: {
        id: storedPasskey.credentialId,
        publicKey: Buffer.from(storedPasskey.credentialPublicKey, "base64url"),
        counter: storedPasskey.counter,
        transports: storedPasskey.transports
          ? (JSON.parse(storedPasskey.transports) as AuthenticatorTransport[])
          : undefined,
      },
    });
  } catch (error) {
    log.error(error, "passkey authenticate verification failed");
    return NextResponse.json(
      { error: "Verification failed" },
      { status: 400 },
    );
  }

  if (!verification.verified) {
    return NextResponse.json({ error: "Verification failed" }, { status: 400 });
  }

  // Update counter and lastUsedAt.
  await db
    .update(passkeys)
    .set({
      counter: verification.authenticationInfo.newCounter,
      lastUsedAt: new Date(),
    })
    .where(eq(passkeys.id, storedPasskey.id));

  const activeOrganizationId = session.session.activeOrganizationId;
  const [membership] = await db.select({ organizationId: member.organizationId }).from(member).where(and(eq(member.userId, session.user.id), activeOrganizationId ? eq(member.organizationId, activeOrganizationId) : undefined)).limit(1);
  if (!membership) return NextResponse.json({ verified: true });
  const reauth = await issueReauthToken({ userId: session.user.id, workspaceId: membership.organizationId, purpose: "sensitive_action", minutes: 15 });
  const response = NextResponse.json({ verified: true, expiresAt: reauth.expiresAt.toISOString() });
  response.cookies.set(reauth.cookieName, reauth.raw, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", expires: reauth.expiresAt });
  return response;
}
