import { createHmac, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, like } from "drizzle-orm";

const state = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({
  headers: async () => state.headers,
  cookies: async () => ({ set: () => {}, get: () => undefined }),
}));

import {
  account,
  db,
  member,
  organization,
  rateLimitBuckets,
  session,
  twoFactor,
  user,
  verification,
} from "@harly/db";

import { getWorkspaceContextOrNull } from "@/features/workspaces/context";
import { auth } from "@/lib/auth";
import { proxy } from "@/proxy";

const url = process.env.AUTOMATIONS_TEST_DATABASE_URL;
if (
  url &&
  (!new URL(url).pathname.startsWith("/harly_automations_verify_") ||
    !["localhost", "127.0.0.1"].includes(new URL(url).hostname))
) {
  throw new Error("Use an isolated local automations verification database");
}

const ORIGIN = process.env.HARLY_URL!;
const PASSWORD = "synthetic-second-factor-password";

function totp(uri: string): string {
  const encoded = new URL(uri).searchParams.get("secret")!.replace(/=+$/, "");
  const bits = [...encoded]
    .map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0"))
    .join("");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const mac = createHmac("sha1", key).update(counter).digest();
  const offset = mac[19]! & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

const wrong = (code: string) => String((Number(code) + 500_000) % 1_000_000).padStart(6, "0");

/** A browser's cookie jar, plus every value the server ever sent. */
class Jar {
  held = new Map<string, string>();
  everSent = new Map<string, string>();

  take(response: Response) {
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split(";");
      const at = pair!.indexOf("=");
      const name = pair!.slice(0, at);
      const value = pair!.slice(at + 1);
      if (value) this.everSent.set(name, value);
      if (!value || attributes.some((a) => a.trim().toLowerCase() === "max-age=0")) this.held.delete(name);
      else this.held.set(name, value);
    }
  }

  header(cookies = this.held) {
    return [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }
}

async function post(jar: Jar, path: string, body: unknown) {
  const response = await auth.handler(
    new Request(`${ORIGIN}/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, cookie: jar.header() },
      body: JSON.stringify(body),
    }),
  );
  jar.take(response);
  return { status: response.status, body: (await response.json().catch(() => null)) as Record<string, unknown> | null };
}

describe.skipIf(!url)("sign-in with a second factor", () => {
  const workspaceId = `second-${randomUUID()}`;
  const userId = `second-user-${randomUUID()}`;
  const email = `${userId}@example.test`;
  let uri = "";
  let backupCodes: string[] = [];

  beforeAll(async () => {
    const { hashPassword } = await import("better-auth/crypto");
    await db.insert(organization).values({ id: workspaceId, name: "Second factor", slug: workspaceId, createdAt: new Date() });
    await db.insert(user).values({ id: userId, name: "Second factor", email, createdAt: new Date(), updatedAt: new Date() });
    await db.insert(account).values({
      id: `account-${userId}`,
      accountId: userId,
      providerId: "credential",
      userId,
      password: await hashPassword(PASSWORD),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.insert(member).values({ id: `member-${userId}`, organizationId: workspaceId, userId, role: "owner", createdAt: new Date() });

    // Enrol the way the app does.
    const jar = new Jar();
    await post(jar, "/sign-in/email", { email, password: PASSWORD });
    const enabled = await post(jar, "/two-factor/enable", { password: PASSWORD });
    uri = enabled.body!.totpURI as string;
    backupCodes = enabled.body!.backupCodes as string[];
    expect((await post(jar, "/two-factor/verify-totp", { code: totp(uri) })).status).toBe(200);
  });

  afterAll(async () => {
    await db.delete(user).where(eq(user.id, userId));
    await db.delete(organization).where(eq(organization.id, workspaceId));
  });

  async function fresh() {
    await db.delete(session).where(eq(session.userId, userId));
    await db.update(twoFactor).set({ failedVerificationCount: 0, lockedUntil: null }).where(eq(twoFactor.userId, userId));
    await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.key, "auth:loginfail:%"));
  }

  async function passwordStep() {
    const jar = new Jar();
    const answer = await post(jar, "/sign-in/email", { email, password: PASSWORD });
    expect(answer.body).toMatchObject({ twoFactorRedirect: true });
    return jar;
  }

  const sessions = () => db.select({ id: session.id }).from(session).where(eq(session.userId, userId));

  it("enrolment hands out ten backup codes", () => {
    expect(new Set(backupCodes).size).toBe(10);
  });

  it("says nothing about the second factor until the password is right", async () => {
    await fresh();
    const known = await post(new Jar(), "/sign-in/email", { email, password: "not-the-password" });
    const unknown = await post(new Jar(), "/sign-in/email", { email: "nobody@example.test", password: "not-the-password" });
    expect(known).toEqual(unknown);
    expect(JSON.stringify(known.body)).not.toMatch(/two.?factor/i);
  });

  it("gives access to nothing between the password and the code", async () => {
    await fresh();
    const jar = await passwordStep();
    expect(await sessions()).toEqual([]);

    // Both what a browser keeps and everything that was ever sent to it.
    for (const cookie of [jar.header(), jar.header(jar.everSent)]) {
      state.headers = new Headers({ cookie });
      await expect(getWorkspaceContextOrNull()).resolves.toBeNull();
      for (const path of ["/dashboard", "/api/notifications", "/api/realtime"]) {
        const response = await proxy(new NextRequest(`${ORIGIN}${path}`, { headers: { cookie } }));
        if (response.headers.get("x-middleware-next") !== "1") continue;
        // Passed on to the route: it asks for the session itself.
        await expect(auth.api.getSession({ headers: state.headers }), path).resolves.toBeNull();
      }
    }
  });

  it("creates the session once the code is right", async () => {
    await fresh();
    const jar = await passwordStep();
    expect((await post(jar, "/two-factor/verify-totp", { code: totp(uri) })).status).toBe(200);
    expect(await sessions()).toHaveLength(1);
    await expect(auth.api.getSession({ headers: new Headers({ cookie: jar.header() }) })).resolves.toMatchObject({
      user: { id: userId },
    });
  });

  it("expires the half-finished attempt", async () => {
    await fresh();
    const jar = await passwordStep();
    await db.update(verification).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(verification.value, userId));
    const answer = await post(jar, "/two-factor/verify-totp", { code: totp(uri) });
    expect(answer.body).toMatchObject({ code: "INVALID_TWO_FACTOR_COOKIE" });
    expect(await sessions()).toEqual([]);
  });

  it("ends an attempt after five wrong codes", async () => {
    await fresh();
    const jar = await passwordStep();
    for (let i = 0; i < 5; i += 1) {
      expect((await post(jar, "/two-factor/verify-totp", { code: wrong(totp(uri)) })).body).toMatchObject({ code: "INVALID_CODE" });
    }
    const after = await post(jar, "/two-factor/verify-totp", { code: totp(uri) });
    expect(after.status).not.toBe(200);
    expect(await sessions()).toEqual([]);
  });

  it("does not forget wrong codes when the sign-in starts again", async () => {
    await fresh();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const jar = await passwordStep();
      for (let i = 0; i < 5; i += 1) await post(jar, "/two-factor/verify-totp", { code: wrong(totp(uri)) });
    }
    const jar = await passwordStep();
    const locked = await post(jar, "/two-factor/verify-totp", { code: totp(uri) });
    expect(locked.status).toBe(429);
    const backup = await post(jar, "/two-factor/verify-backup-code", { code: backupCodes[9] });
    expect(backup.status).toBe(429);
    expect(await sessions()).toEqual([]);
  });

  it("accepts each backup code once", async () => {
    await fresh();
    const first = await passwordStep();
    expect((await post(first, "/two-factor/verify-backup-code", { code: backupCodes[0] })).status).toBe(200);
    const second = await passwordStep();
    expect((await post(second, "/two-factor/verify-backup-code", { code: backupCodes[0] })).body).toMatchObject({
      code: "INVALID_BACKUP_CODE",
    });
  });

  describe("on a browser still holding the session of a kept-out member", () => {
    const keptOutId = `kept-out-${randomUUID()}`;
    const keptOutEmail = `${keptOutId}@example.test`;

    beforeAll(async () => {
      const { hashPassword } = await import("better-auth/crypto");
      await db.insert(user).values({ id: keptOutId, name: "Kept out", email: keptOutEmail, createdAt: new Date(), updatedAt: new Date() });
      await db.insert(account).values({ id: `account-${keptOutId}`, accountId: keptOutId, providerId: "credential", userId: keptOutId, password: await hashPassword(PASSWORD), createdAt: new Date(), updatedAt: new Date() });
      await db.insert(member).values({ id: `member-${keptOutId}`, organizationId: workspaceId, userId: keptOutId, role: "admin", status: "suspended", createdAt: new Date() });
    });
    afterAll(async () => {
      await db.delete(user).where(eq(user.id, keptOutId));
    });

    /** Through the proxy and then the endpoint, as a request does. */
    async function send(jar: Jar, path: string, body: unknown) {
      const passed = await proxy(
        new NextRequest(`${ORIGIN}/api/auth${path}`, { method: "POST", headers: { origin: ORIGIN, cookie: jar.header() } }),
      );
      if (passed.headers.get("x-middleware-next") !== "1") return { status: passed.status };
      return post(jar, path, body);
    }

    async function keptOutSession() {
      const jar = new Jar();
      await post(jar, "/sign-in/email", { email: keptOutEmail, password: PASSWORD });
      expect(jar.held.size).toBeGreaterThan(0);
      return jar;
    }

    it.each([
      ["the authenticator code", "/two-factor/verify-totp", () => totp(uri)],
      ["a backup code", "/two-factor/verify-backup-code", () => backupCodes[3]!],
    ])("lets somebody else finish with %s, signed in as themselves", async (_, path, code) => {
      await fresh();
      // Two tabs: the code is pending in one while the other signs in.
      const jar = await passwordStep();
      for (const [name, value] of (await keptOutSession()).held) jar.held.set(name, value);

      expect((await send(jar, path, { code: code() })).status).toBe(200);
      await expect(auth.api.getSession({ headers: new Headers({ cookie: jar.header() }) })).resolves.toMatchObject({
        user: { id: userId },
      });
    });

    it.each(["/two-factor/verify-totp", "/two-factor/verify-backup-code"])(
      "gives the kept-out member nothing at %s",
      async (path) => {
        await fresh();
        const alone = await keptOutSession();
        expect((await send(alone, path, { code: "000000" })).status).toBe(403);
        // A made-up pending attempt gets past the proxy and no further.
        alone.held.set("__Secure-better-auth.two_factor", "made-up");
        expect((await send(alone, path, { code: "000000" })).status).toBe(403);
      },
    );
  });

  it("still counts wrong passwords for the account", async () => {
    await fresh();
    for (let i = 0; i < 10; i += 1) await post(new Jar(), "/sign-in/email", { email, password: "not-the-password" });
    const refused = await post(new Jar(), "/sign-in/email", { email, password: PASSWORD });
    expect(refused.status).toBe(429);
  });
});
