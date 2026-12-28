import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({
  facts: [] as unknown[],
  fail: false,
}));

function chain(result: unknown[]) {
  const handler: ProxyHandler<object> = {
    get(_t, prop) {
      if (prop === "then") {
        return (resolve: (v: unknown) => unknown) => resolve(result);
      }
      return () => new Proxy({}, handler);
    },
  };
  return new Proxy({}, handler);
}

vi.mock("@harly/auth/cookies", () => ({ getSessionCookie: () => "session-token" }));
vi.mock("@harly/auth", () => ({
  auth: {
    api: {
      getSession: async () => ({
        user: { id: "user-1", email: "member@example.test" },
        session: { id: "sess-1", activeOrganizationId: "org-1" },
      }),
    },
  },
}));
vi.mock("@harly/db", () => {
  const table = new Proxy({}, { get: (_t, p) => String(p) });
  return {
    db: {
      select: () => {
        if (state.fail) throw new Error("db unavailable");
        return chain(state.facts);
      },
      delete: () => chain([]),
    },
    workspaceSettings: table,
    member: table,
    organization: table,
    user: table,
    passkeys: table,
    session: table,
  };
});

import { proxy } from "./proxy";

function setLookups(opts: {
  require2fa?: boolean;
  requirePasskey?: boolean;
  mustChangePassword?: boolean;
  hasTwoFactor?: boolean;
  ipAllowlist?: string[];
}) {
  state.facts = [
    {
      require2fa: opts.require2fa ?? false,
      ipAllowlist: opts.ipAllowlist ?? [],
      allowedDomains: [],
      requirePasskey: opts.requirePasskey ?? false,
      riskDetectionEnabled: false,
      twoFactorEnabled: opts.hasTwoFactor ?? false,
      mustChangePassword: opts.mustChangePassword ?? false,
      passkeyId: null,
      status: "active",
      sessionId: "sess-1",
      sessionIp: null,
      sessionUserAgent: null,
    },
  ];
}

function request(path: string, init?: { headers?: Record<string, string>; method?: string }) {
  return new NextRequest(new URL(path, "http://localhost:3000"), init);
}

function redirectPath(response: Response) {
  const location = response.headers.get("location");
  return location ? new URL(location).pathname : null;
}

describe("proxy: setup gates on the security pages", () => {
  beforeEach(() => {
    vi.stubEnv("HARLY_URL", "https://ats.example.test");
  });

  it("lets a GET of /settings/security through while 2FA setup is pending", async () => {
    setLookups({ require2fa: true });
    const response = await proxy(request("/settings/security"));
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
  });

  it("does not exempt a server action posted from /settings/security (forced 2FA)", async () => {
    setLookups({ require2fa: true });
    const response = await proxy(
      request("/settings/security", {
        method: "POST",
        headers: { "next-action": "abc123" },
      }),
    );
    expect(redirectPath(response)).toBe("/setup-2fa");
  });

  it("does not exempt a server action when a passkey is required", async () => {
    setLookups({ requirePasskey: true });
    const response = await proxy(
      request("/settings/security", {
        method: "POST",
        headers: { "next-action": "abc123" },
      }),
    );
    expect(redirectPath(response)).toBe("/setup-2fa");
  });

  it("does not exempt a server action while a password change is pending", async () => {
    setLookups({ mustChangePassword: true });
    const response = await proxy(
      request("/settings/security", {
        method: "POST",
        headers: { "next-action": "abc123" },
      }),
    );
    expect(redirectPath(response)).toBe("/change-password");
  });

  it("applies the IP allowlist to the security page too", async () => {
    setLookups({ ipAllowlist: ["10.0.0.0/8"] });
    const response = await proxy(
      request("/settings/security", {
        headers: { "x-forwarded-for": "203.0.113.5" },
      }),
    );
    expect(response.status).toBe(403);
  });

  it("still gates ordinary dashboard pages", async () => {
    setLookups({ require2fa: true });
    const response = await proxy(request("/dashboard"));
    expect(redirectPath(response)).toBe("/setup-2fa");
  });

  it("does not exempt a form posted from /account without the action header", async () => {
    setLookups({ require2fa: true });
    const response = await proxy(request("/account", { method: "POST" }));
    expect(redirectPath(response)).toBe("/setup-2fa");
  });

  it("marks only reads of the security pages as exempt, whatever the client sends", async () => {
    setLookups({});
    const forwarded = (response: Response) => response.headers.get("x-middleware-request-x-harly-setup-waiver");
    const spoofed = { headers: { "x-harly-setup-waiver": "1" } };
    expect(forwarded(await proxy(request("/settings/security")))).toBe("1");
    for (const path of ["/dashboard", "/", "/jobs", "/portal/login"]) {
      expect(forwarded(await proxy(request(path, spoofed))), path).toBeNull();
    }
  });

  it("answers an API request with 503 when the policy lookup errors", async () => {
    setLookups({});
    state.fail = true;
    try {
      const response = await proxy(request("/api/notifications"));
      expect(response.status).toBe(503);
    } finally {
      state.fail = false;
    }
  });

  it("keeps sign-out and the recovery screens reachable when the lookup errors", async () => {
    setLookups({});
    state.fail = true;
    try {
      for (const path of ["/api/auth/sign-out", "/setup-2fa", "/change-password", "/login", "/api/health/live"]) {
        const response = await proxy(request(path, { method: "GET" }));
        expect(response.headers.get("x-middleware-next"), path).toBe("1");
      }
    } finally {
      state.fail = false;
    }
  });

  it.each([{ nope: true }, "10.0.0.0/8", [1]])("fails closed on an unreadable allowlist %j", async (value) => {
    setLookups({ ipAllowlist: value as never });
    const response = await proxy(request("/api/notifications"));
    expect(response.status).toBe(503);
  });

  it.each(["/dashboard/candidates/import/run-1/results.csv", "/dashboard/review/card?application=a"])(
    "refuses %s with a code instead of redirecting",
    async (path) => {
      setLookups({ require2fa: true });
      const response = await proxy(request(path));
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "two_factor_required" });
    },
  );

  it("fails closed (503) when the policy lookup errors", async () => {
    setLookups({});
    state.fail = true;
    try {
      const response = await proxy(request("/dashboard"));
      expect(response.status).toBe(503);
    } finally {
      state.fail = false;
    }
  });
});
