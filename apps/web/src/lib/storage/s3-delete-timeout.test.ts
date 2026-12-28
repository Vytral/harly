import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createStorage } from "@harly/storage";

describe("deleting from S3 storage that never answers", () => {
  let server: Server;

  beforeAll(async () => {
    server = createServer(() => {});
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it("gives up after the time limit", async () => {
    const storage = createStorage({
      provider: "s3",
      bucket: "synthetic",
      region: "auto",
      accessKeyId: "synthetic",
      secretAccessKey: "synthetic",
      endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      deleteTimeoutMs: 200,
    });
    await expect(storage.delete("workspaces/w/file")).rejects.toThrow(/abort|timeout/i);
  }, 5_000);
});
