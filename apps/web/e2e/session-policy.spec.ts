/**
 * The workspace security policy against a running production build, with raw
 * HTTP: the exact Cookie header and path reach the server, which no browser or
 * client library would let a test write.
 */
import { randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import { eq, inArray } from "drizzle-orm";

import { account, createDatabaseClient, invitation, member, organization, user, workspaceSettings } from "@harly/db";

import { E2E_BASE_URL, E2E_DATABASE_URL } from "./constants";
import { expect, test } from "./test-fixtures";

const PASSWORD = "HarlyE2E!Policy2026";
const AGENT = "harly-e2e-policy/1";
const run = randomUUID().slice(0, 8);

// A later worker must not reuse the addresses an earlier one spent its sign-in budget on.
let address = Math.floor(Math.random() * 65_536);
/** A new client address for each request, outside the allowlist used below. */
const nextAddress = () => `198.51.${(address >> 8) & 255}.${address++ & 255}`;

type Answer = { status: number; body: string; cookies: string[] };

type Headers = Record<string, string | string[]>;

function send(method: string, path: string, headers: Headers = {}, body?: string): Promise<Answer> {
  const { hostname, port } = new URL(E2E_BASE_URL);
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      // `path` goes out as written: no normalising of dots, slashes or escapes.
      {
        hostname,
        port,
        method,
        path,
        // A flat list, so a header named twice is sent as two lines.
        headers: Object.entries({
          host: `${hostname}:${port}`,
          "user-agent": AGENT,
          "x-forwarded-for": nextAddress(),
          origin: E2E_BASE_URL,
          ...(body ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) } : {}),
          ...headers,
        }).flatMap(([name, value]) => [value].flat().flatMap((line) => [name, line])),
      },
      (response) => {
        const done = (text: string) =>
          resolve({ status: response.statusCode ?? 0, body: text, cookies: response.headers["set-cookie"] ?? [] });
        // A stream never ends; its status is all that matters.
        if (response.headers["content-type"]?.startsWith("text/event-stream")) {
          done("(stream)");
          response.destroy();
          return;
        }
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => (text += chunk));
        response.on("end", () => done(text));
      },
    );
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

type Person = { id: string; email: string; organizationId: string; token: string; data: string };

const organizations = ["open", "closed", "suspended"].map((name) => `e2e-policy-${name}-${run}`);
const people: Person[] = [];
let allowed: Person;
let excluded: Person;
let suspended: Person;

async function withDatabase<T>(work: (db: ReturnType<typeof createDatabaseClient>["db"]) => Promise<T>) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    return await work(db);
  } finally {
    await sql.end({ timeout: 1 });
  }
}

async function adminOf(organizationId: string): Promise<Person> {
  const { hashPassword } = await import("better-auth/crypto");
  const id = `e2e-policy-${randomUUID()}`;
  const email = `${id}@harly-e2e.test`;
  const now = new Date();
  await withDatabase(async (db) => {
    await db.insert(organization).values({ id: organizationId, name: organizationId, slug: organizationId, createdAt: now });
    await db.insert(user).values({ id, name: "Policy", email, emailVerified: true, createdAt: now, updatedAt: now });
    await db.insert(account).values({
      id: `account-${id}`,
      accountId: id,
      providerId: "credential",
      userId: id,
      password: await hashPassword(PASSWORD),
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(member).values({ id: `member-${id}`, organizationId, userId: id, role: "admin", createdAt: now });
    await db.insert(workspaceSettings).values({ organizationId });
  });
  const signedIn = await send("POST", "/api/auth/sign-in/email", {}, JSON.stringify({ email, password: PASSWORD }));
  expect(signedIn.status).toBe(200);
  const value = (answer: Answer, name: string) =>
    // The last one set is the one a browser keeps.
    answer.cookies.map((line) => line.split(";")[0]!).findLast((pair) => pair.startsWith(`${name}=`))!.slice(name.length + 1);
  const token = value(signedIn, "better-auth.session_token");
  const active = await send(
    "POST",
    "/api/auth/organization/set-active",
    { cookie: `better-auth.session_token=${token}` },
    JSON.stringify({ organizationId }),
  );
  expect(active.status).toBe(200);
  // The cached session that names the workspace.
  const person = { id, email, organizationId, token, data: value(active, "better-auth.session_data") };
  people.push(person);
  return person;
}

/** Ways to write the Cookie header that two parsers might read differently. */
function variants({ token, data }: Person): Record<string, Headers> {
  const name = "better-auth.session_token";
  const both = `${name}=${token}; better-auth.session_data=${data}`;
  const only = `${name}=${token}`;
  return {
    "as a browser sends it": { cookie: both },
    "token only": { cookie: only },
    "non-breaking space before the name": { cookie: `\u00a0${only}` },
    "non-breaking space, both cookies": { cookie: `\u00a0${name}=${token}; better-auth.session_data=${data}` },
    "two Cookie headers": { cookie: [only, `${name}=`] },
    "two Cookie headers, empty first": { cookie: [`${name}=`, only] },
    "empty __Secure- and the real one": { cookie: `__Secure-${name}=""; ${both}` },
    "empty repeat after": { cookie: `${both}; ${name}=` },
    "empty repeat before": { cookie: `${name}=; ${both}` },
    "quoted empty repeat": { cookie: `${both}; ${name}=""` },
    "other value repeated": { cookie: `${both}; ${name}=other` },
    "empty __Secure- after": { cookie: `${both}; __Secure-${name}=` },
    "empty __Secure- before": { cookie: `__Secure-${name}=; ${both}` },
    "empty __Host- beside": { cookie: `${both}; __Host-${name}=` },
    "empty dashed name": { cookie: `${both}; better-auth-session_token=` },
    "other case": { cookie: `${both}; Better-Auth.Session_Token=` },
    "empty chunk": { cookie: `${both}; ${name}.0=` },
    "quoted value": { cookie: `${name}="${token}"` },
    "spaces around": { cookie: `  ${name} = ${token} ;  ${name}=` },
    "decoded value": { cookie: `${name}=${decodeURIComponent(token)}; ${name}=` },
    "part without a value": { cookie: `flag; ${both}; ${name}=` },
    "cached session repeated": { cookie: `${both}; better-auth.session_data=; ${name}=` },
    "with a bearer header": { cookie: `${both}; ${name}=`, authorization: `Bearer ${decodeURIComponent(token)}` },
  };
}

function requests(person: Person): Array<[string, string, string?]> {
  const org = person.organizationId;
  return [
    ["GET", `/api/auth/organization/list-members?organizationId=${org}`],
    ["GET", `/api/auth/organization/get-full-organization?organizationId=${org}`],
    ["POST", "/api/auth/organization/invite-member", JSON.stringify({ email: `new-${run}@harly-e2e.test`, role: "admin", organizationId: org })],
    ["GET", "/api/auth/sso/providers"],
    ["POST", "/api/auth/change-email", JSON.stringify({ newEmail: `moved-${run}@harly-e2e.test` })],
    ["POST", "/api/auth/two-factor/enable", JSON.stringify({ password: PASSWORD })],
    ["GET", "/api/notifications"],
    ["GET", "/api/security/audit-logs/export"],
    ["GET", "/api/documents/11111111-1111-4111-8111-111111111111"],
    ["GET", "/api/realtime"],
    ["GET", "/api/passkey/register"],
    ["GET", `/uploads/workspaces/${org}/resumes/cv.pdf`],
  ];
}

const REFUSED = [307, 401, 403];

/** A data route that saw no session at all may answer 404 or 500; it serves nothing either way. */
const refused = (path: string, status: number) =>
  REFUSED.includes(status) || (!path.startsWith("/api/auth/") && (status === 404 || status === 500));

test.describe("workspace security policy over HTTP", () => {
  test.describe.configure({ timeout: 180_000 });

  test.beforeAll(async () => {
    allowed = await adminOf(organizations[0]!);
    excluded = await adminOf(organizations[1]!);
    suspended = await adminOf(organizations[2]!);
    await withDatabase(async (db) => {
      await db
        .update(workspaceSettings)
        .set({ securityIpAllowlist: ["10.0.0.0/8"] })
        .where(eq(workspaceSettings.organizationId, excluded.organizationId));
      await db.update(member).set({ status: "suspended" }).where(eq(member.userId, suspended.id));
    });
  });

  test.afterAll(async () => {
    await withDatabase(async (db) => {
      await db.delete(user).where(inArray(user.id, people.map((person) => person.id)));
      await db.delete(organization).where(inArray(organization.id, organizations));
    });
  });

  test("serves a member the policy allows, however the cookie is repeated", async () => {
    const cases = variants(allowed);
    for (const label of ["as a browser sends it", "empty repeat after", "empty __Secure- after"]) {
      const members = `/api/auth/organization/list-members?organizationId=${allowed.organizationId}`;
      expect((await send("GET", members, cases[label])).status, label).toBe(200);
    }
    expect((await send("GET", "/api/notifications", cases["as a browser sends it"])).status).toBe(200);
  });

  for (const [who, person] of [
    ["excluded", () => excluded],
    ["suspended", () => suspended],
  ] as const) {
    test(`refuses an ${who} admin, however the cookie is written`, async () => {
      const served: string[] = [];
      for (const [label, headers] of Object.entries(variants(person()))) {
        for (const [method, path, body] of requests(person())) {
          const { status } = await send(method, path, headers, body);
          if (!refused(path, status)) served.push(`${label}: ${method} ${path} -> ${status}`);
        }
      }
      expect(served).toEqual([]);
    });
  }

  test("refuses other spellings of a protected path", async () => {
    const headers = variants(excluded)["as a browser sends it"]!;
    const served: string[] = [];
    for (const path of [
      "/api/auth//organization/list-members",
      "/api/auth/organization/list-members/",
      "/api/auth/organization%2Flist-members",
      "/api/auth/%6Frganization/list-members",
      "/api/auth/ORGANIZATION/list-members",
      "/api/public/../notifications",
      "/api/public/%2e%2e/notifications",
      "/api/v1%2F..%2Fnotifications",
      "//api/notifications",
      "/api/notifications/",
      "/API/notifications",
    ]) {
      const answer = await send("GET", path, headers);
      // Refused, not found, or redirected to the spelling that is then judged.
      if (answer.status < 300) served.push(`${path} -> ${answer.status}`);
    }
    const skipped = await send("GET", "/api/notifications", {
      ...headers,
      "x-middleware-subrequest": "src/proxy:src/proxy:src/proxy:src/proxy:src/proxy",
    });
    expect(REFUSED).toContain(skipped.status);
    expect(served).toEqual([]);
  });

  test("left nothing behind", async () => {
    const invited = await withDatabase((db) => db.select().from(invitation).where(inArray(invitation.organizationId, organizations)));
    expect(invited).toEqual([]);
  });
});
