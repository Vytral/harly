import { describe, expect, it } from "vitest";

import config from "../../open-next.config";

describe("response headers on Workers", () => {
  it("lets the proxy's headers win over next.config's, as Node does", () => {
    expect(config.dangerous?.middlewareHeadersOverrideNextConfigHeaders).toBe(true);
  });
});
