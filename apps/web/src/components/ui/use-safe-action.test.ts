import { notFound, redirect } from "next/navigation";
import { describe, expect, it } from "vitest";

import { classifyActionError } from "./use-safe-action";

function thrown(fn: () => never): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
}

describe("classifyActionError", () => {
  it("separates a lost connection from a failed request", () => {
    expect(classifyActionError(new Error("boom"), false)).toBe("offline");
    expect(classifyActionError(new TypeError("Failed to fetch"))).toBe("offline");
    expect(classifyActionError(new TypeError("Load failed"))).toBe("offline");
    expect(classifyActionError(new Error("An error occurred in the Server Components render"))).toBe("failed");
    expect(classifyActionError(new TypeError("x is undefined"))).toBe("failed");
  });

  it("never swallows Next's redirect and notFound", () => {
    const redirection = thrown(() => redirect("/login"));
    const missing = thrown(() => notFound());
    expect(() => classifyActionError(redirection)).toThrow();
    expect(() => classifyActionError(missing, false)).toThrow();
  });
});
