import { APICallError } from "ai";
import { describe, expect, it } from "vitest";

import { redactTestError } from "./test-error";

describe("redactTestError", () => {
  it("shows only the status for upstream API errors", () => {
    const error = new APICallError({
      message: "internal secret body 10.0.0.5",
      url: "https://llm.example.com/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 401,
      responseBody: "internal secret body 10.0.0.5",
    });
    expect(redactTestError(error, "key", "failed")).toBe("HTTP 401");
  });

  it("redacts the key and truncates other errors", () => {
    const out = redactTestError(new Error(`bad ${"x".repeat(400)} sk-abcdef123456 mykey`), "mykey", "failed");
    expect(out.length).toBeLessThanOrEqual(160);
    expect(out).not.toContain("mykey");
  });
});
