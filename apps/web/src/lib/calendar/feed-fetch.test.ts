import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { fetchFeed, MAX_FEED_BYTES, normalizeFeedUrl } from "./feed-fetch";

const SECRET = "private-feed-token-8842";

describe("private calendar addresses", () => {
  let server: Server;
  let base: string;
  const seen: Array<{ path: string; headers: Record<string, unknown> }> = [];
  let answer: (path: string, response: import("node:http").ServerResponse) => void;

  beforeAll(async () => {
    server = createServer((request, response) => {
      seen.push({ path: request.url!, headers: request.headers });
      answer(request.url!, response);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    seen.length = 0;
    vi.stubEnv("HARLY_ALLOW_PRIVATE_CALENDAR_FEEDS", "true");
  });

  const code = async (url: string) => {
    const error = await fetchFeed(url).then(
      () => null,
      (failure: Error & { code?: string }) => failure,
    );
    // Neither the address nor the host travels in the failure.
    expect(`${error?.message} ${error?.stack}`).not.toContain(SECRET);
    return error?.code;
  };

  it("takes https and webcal, and nothing else unless private servers are allowed", () => {
    vi.stubEnv("HARLY_ALLOW_PRIVATE_CALENDAR_FEEDS", "");
    expect(normalizeFeedUrl(" webcal://calendar.example.test/a.ics ")).toBe("https://calendar.example.test/a.ics");
    for (const bad of ["http://calendar.example.test/a.ics", "file:///etc/passwd", "ftp://x.test/a", "nonsense",
      "https://user:password@calendar.example.test/a.ics", `https://calendar.example.test/${"a".repeat(2100)}`]) {
      expect(() => normalizeFeedUrl(bad)).toThrow("invalid_url");
    }
  });

  it("refuses private and metadata addresses", async () => {
    vi.stubEnv("HARLY_ALLOW_PRIVATE_CALENDAR_FEEDS", "");
    for (const host of ["127.0.0.1", "169.254.169.254", "10.0.0.8", "[::1]", "localhost", "intranet"]) {
      expect(await code(`https://${host}/${SECRET}`)).toBe("blocked_address");
    }
    expect(seen).toEqual([]);
  });

  it("follows redirects, checking every hop", async () => {
    answer = (path, response) => {
      if (path === "/moved") return void response.writeHead(302, { location: "/here" }).end();
      if (path === "/loop") return void response.writeHead(302, { location: "/loop" }).end();
      if (path === "/away") return void response.writeHead(302, { location: "file:///etc/passwd" }).end();
      response.writeHead(200, { etag: '"v1"' }).end("calendar");
    };
    await expect(fetchFeed(`${base}/moved`)).resolves.toEqual({
      status: "ok",
      text: "calendar",
      validators: { etag: '"v1"', lastModified: null },
    });
    expect(await code(`${base}/loop`)).toBe("rejected");
    expect(await code(`${base}/away`)).toBe("invalid_url");
  });

  it("asks only for what changed", async () => {
    answer = (_, response) => void response.writeHead(304).end();
    await expect(fetchFeed(`${base}/a`, { etag: '"v1"', lastModified: "Mon, 01 Jan 2030 00:00:00 GMT" }))
      .resolves.toEqual({ status: "not_modified" });
    expect(seen[0]!.headers).toMatchObject({
      "if-none-match": '"v1"',
      "if-modified-since": "Mon, 01 Jan 2030 00:00:00 GMT",
    });
    // A 304 nobody asked for is no answer.
    expect(await code(`${base}/a`)).toBe("rejected");
  });

  it("names a refusal apart from an outage", async () => {
    answer = (path, response) => void response.writeHead(path === "/gone" ? 404 : 503).end();
    expect(await code(`${base}/gone`)).toBe("rejected");
    expect(await code(`${base}/down`)).toBe("unreachable");
    expect(await code(`http://127.0.0.1:1/${SECRET}`)).toBe("unreachable");
  });

  it("stops at the size cap, declared or not", async () => {
    answer = (path, response) => {
      if (path === "/declared") {
        response.writeHead(200, { "content-length": String(MAX_FEED_BYTES + 1) });
        return void response.write("x");
      }
      const chunk = Buffer.alloc(1024 * 1024, "x");
      response.writeHead(200);
      for (let index = 0; index < 8; index += 1) response.write(chunk);
      response.end();
    };
    expect(await code(`${base}/declared`)).toBe("too_large");
    expect(await code(`${base}/streamed`)).toBe("too_large");
  });

  it("gives up on a server that never finishes", { timeout: 15_000 }, async () => {
    answer = (path, response) => {
      if (path === "/half") {
        response.writeHead(200);
        response.write("BEGIN:VCALENDAR");
      }
    };
    const started = Date.now();
    expect(await Promise.all([code(`${base}/silent`), code(`${base}/half`)])).toEqual(["unreachable", "unreachable"]);
    expect(Date.now() - started).toBeLessThan(8_000);
  });

  it("is off on Workers, which cannot pin an address", async () => {
    vi.stubEnv("HARLY_WORKERS_RUNTIME", "1");
    expect(await code(`${base}/a`)).toBe("unreachable");
    expect(seen).toEqual([]);
    vi.stubEnv("HARLY_WORKERS_RUNTIME", "");
  });
});
