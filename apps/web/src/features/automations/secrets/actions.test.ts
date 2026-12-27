import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);

describe("secret action arguments", () => {
  it("stay out of the Next.js development log", () => {
    const { formatArgs } = require("next/dist/server/dev/server-action-logger") as {
      formatArgs: (args: unknown[]) => string;
    };
    const form = new FormData();
    form.set("value", "canary-value");
    expect(formatArgs([form])).not.toContain("canary");
    expect(formatArgs([{ value: "canary-value" }])).toContain("canary");
  });
});
