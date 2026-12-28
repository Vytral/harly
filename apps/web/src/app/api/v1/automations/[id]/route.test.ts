import { describe, expect, it } from "vitest";

import { DELETE, PATCH } from "./route";

describe("/api/v1/automations/:id", () => {
  it("keeps editing and deleting out of the public API", async () => {
    for (const handler of [PATCH, DELETE]) {
      const response = await handler(new Request("https://harly.dev"), undefined);
      expect(response.status).toBe(410);
      const body = await response.json();
      expect(body.error.code).toBe("gone");
      expect(body.error.message).toMatch(/withdrawn/i);
    }
  });
});
