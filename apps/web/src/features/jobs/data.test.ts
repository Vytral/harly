import { describe, expect, it } from "vitest";

import { formatJobStatus } from "@/lib/format";

describe("formatJobStatus", () => {
  it("formats draft", () => {
    expect(formatJobStatus("draft")).toBe("Draft");
  });

  it("formats open", () => {
    expect(formatJobStatus("open")).toBe("Open");
  });

  it("formats closed", () => {
    expect(formatJobStatus("closed")).toBe("Closed");
  });
});
