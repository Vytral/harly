import { describe, expect, it } from "vitest";

import { POST } from "./route";

describe("/api/v1/automations", () => {
  it("keeps creation out of the public API", async () => {
    const response = await POST(new Request("https://harly.dev"), undefined);
    expect(response.status).toBe(410);
    const body = await response.json();
    expect(body.error.code).toBe("gone");
    expect(body.error.message).toMatch(/withdrawn/i);
  });
});
