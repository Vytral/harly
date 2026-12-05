import { describe, expect, it, vi } from "vitest";

import { pinMailHost, privateMailHostsAllowed } from "./host-policy";

const env = (value?: string) => ({ HARLY_ALLOW_PRIVATE_MAIL_HOSTS: value }) as unknown as NodeJS.ProcessEnv;

describe("pinMailHost", () => {
  it("returns the validated address and keeps the name for TLS", async () => {
    const resolve = vi.fn(async () => ({ address: "203.0.113.5", family: 4 as const }));
    await expect(pinMailHost("imap.example.com", env(), resolve)).resolves.toEqual({
      host: "203.0.113.5",
      servername: "imap.example.com",
    });
    expect(resolve).toHaveBeenCalledWith("imap.example.com", false);
  });

  it("rejects private and loopback hosts with a generic message", async () => {
    for (const host of ["127.0.0.1", "10.0.0.5", "169.254.169.254", "localhost", "[::1]"]) {
      await expect(pinMailHost(host, env())).rejects.toThrow(/not allowed/);
    }
  });

  it("allows private hosts only with the explicit opt-in", async () => {
    expect(privateMailHostsAllowed(env("true"))).toBe(true);
    expect(privateMailHostsAllowed(env("1"))).toBe(false);
    await expect(pinMailHost("10.0.0.5", env("true"))).resolves.toEqual({
      host: "10.0.0.5",
      servername: "10.0.0.5",
    });
  });
});
