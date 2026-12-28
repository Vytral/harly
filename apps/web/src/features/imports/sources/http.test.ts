import { afterEach, describe, expect, it, vi } from "vitest";

const pinned = vi.hoisted(() => vi.fn<(url: string, init?: RequestInit) => Promise<Response>>());
vi.mock("@/lib/ssrf", () => ({ safeFetchHttp: pinned }));

import { createProviderHttp, MAX_RESPONSE_BYTES, readJson } from "./http";

describe("provider requests", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    pinned.mockReset();
  });

  it("go through the address check, asking for an uncompressed body", async () => {
    pinned.mockResolvedValue(new Response("{}"));
    await createProviderHttp("Lever")("https://api.lever.co/v1/opportunities", { headers: { Authorization: "Basic x" } });
    expect(pinned).toHaveBeenCalledTimes(1);
    expect(pinned.mock.calls[0]![1]).toMatchObject({
      redirect: "manual",
      headers: { Authorization: "Basic x", "accept-encoding": "identity" },
    });
  });

  it("use plain fetch on Workers, where an address cannot be pinned", async () => {
    vi.stubEnv("HARLY_WORKERS_RUNTIME", "1");
    const native = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", native);
    await createProviderHttp("Ashby")("https://api.ashbyhq.com/candidate.list");
    expect(native).toHaveBeenCalledTimes(1);
    expect(pinned).not.toHaveBeenCalled();
  });

  it.each([
    "https://evil.example/v1",
    "http://api.lever.co/v1",
    "https://api.lever.co.evil.example/v1",
    "https://user:pass@api.lever.co/v1",
    "https://api.lever.co:8443/v1",
    "https://127.0.0.1/latest/meta-data",
    "not a url",
  ])("never reach %s", async (url) => {
    vi.stubEnv("HARLY_WORKERS_RUNTIME", "1");
    const native = vi.fn();
    vi.stubGlobal("fetch", native);
    await expect(createProviderHttp("Lever")(url)).rejects.toThrow("Lever request failed.");
    expect(native).not.toHaveBeenCalled();
    expect(pinned).not.toHaveBeenCalled();
  });

  it.each(["0", "1"])("refuse a redirect instead of following it (Workers: %s)", async (workers) => {
    vi.stubEnv("HARLY_WORKERS_RUNTIME", workers);
    const redirect = new Response(null, { status: 302, headers: { location: "https://elsewhere.example.com" } });
    const native = vi.fn().mockResolvedValue(redirect);
    vi.stubGlobal("fetch", native);
    pinned.mockResolvedValue(redirect);
    await expect(createProviderHttp("Ashby")("https://api.ashbyhq.com/candidate.list")).rejects.toThrow("Ashby request failed.");
    expect(native.mock.calls.length + pinned.mock.calls.length).toBe(1);
  });

  it.each(["www", "help", "resources", "careers", "api", "apply", "jobs"])(
    "never send a token to %s.workable.com",
    async (name) => {
      vi.stubEnv("HARLY_WORKERS_RUNTIME", "1");
      const native = vi.fn();
      vi.stubGlobal("fetch", native);
      await expect(createProviderHttp("Workable")(`https://${name}.workable.com/spi/v3/jobs`)).rejects.toThrow("Workable request failed.");
      expect(native).not.toHaveBeenCalled();
      expect(pinned).not.toHaveBeenCalled();
    },
  );

  it("stop reading a body that is too large", async () => {
    let sent = 0;
    const chunk = new Uint8Array(1024 * 1024);
    const body = new ReadableStream({
      pull(controller) {
        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });
    await expect(readJson(new Response(body), "JOIN")).rejects.toThrow("JOIN sent a response that is too large.");
    expect(sent).toBeLessThan(MAX_RESPONSE_BYTES + 3 * chunk.byteLength);
  });

  it("treat an HTML page as worth another try", async () => {
    await expect(readJson(new Response("<html>"), "Ashby")).rejects.toMatchObject({ kind: "transient" });
  });
});
