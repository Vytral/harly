import { describe, expect, it } from "vitest";

import { confirmationSignsIn, firstEntryWithoutEmail, isLocalAddress } from "./overview-model";

describe("what the portal question says", () => {
  it("warns about addresses candidates cannot open", () => {
    for (const local of ["http://localhost:3000", "http://127.0.0.1", "http://harly.local", "http://10.0.0.4", "http://172.20.1.1", "http://192.168.1.2", "http://[::1]:3000", "https://app.test"]) {
      expect(isLocalAddress(`${local}/portal`), local).toBe(true);
    }
    for (const public_ of ["https://jobs.example.com", "https://10tech.example", "https://172.40.1.1"]) {
      expect(isLocalAddress(`${public_}/portal`), public_).toBe(false);
    }
  });

  it("states how a candidate without a password gets in when nothing can be emailed", () => {
    expect(firstEntryWithoutEmail(["password", "accessCode"])).toBe("access_code");
    expect(firstEntryWithoutEmail(["password", "github"])).toBe("provider");
    expect(firstEntryWithoutEmail(["password"])).toBe("none");
  });

  it("promises the sign-in button only where the confirmation email will carry it", () => {
    expect(confirmationSignsIn({ emailReady: true, methods: ["password"] })).toBe(true);
    expect(confirmationSignsIn({ emailReady: true, methods: ["accessCode", "google"] })).toBe(false);
    expect(confirmationSignsIn({ emailReady: false, methods: ["password", "magicLink"] })).toBe(false);
  });
});
