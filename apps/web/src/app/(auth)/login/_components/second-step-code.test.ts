import { describe, expect, it } from "vitest";

import { cleanCode, isCompleteCode, secondStepRefusal } from "./second-step-code";

describe("sign-in code step", () => {
  it("takes a pasted authenticator code with spaces or a dash", () => {
    for (const pasted of ["123456", "123 456", " 123-456\n", "123456789"]) {
      expect(cleanCode("totp", pasted), pasted).toBe("123456");
    }
    expect(isCompleteCode("totp", "12345")).toBe(false);
    expect(isCompleteCode("totp", "123456")).toBe(true);
  });

  it("writes a backup code as two groups of five, keeping its case", () => {
    for (const typed of ["aB3dEfG7h9", "aB3dE-fG7h9", " aB3dE fG7h9 "]) {
      expect(cleanCode("backup", typed), typed).toBe("aB3dE-fG7h9");
    }
    expect(cleanCode("backup", "aB3")).toBe("aB3");
    expect(isCompleteCode("backup", "aB3dE-fG7h9")).toBe(true);
    expect(isCompleteCode("backup", "aB3dE")).toBe(false);
  });

  it("says the same for a wrong and an expired code, and sends a spent attempt back", () => {
    expect(secondStepRefusal({ code: "INVALID_CODE", status: 401 })).toBe("rejected");
    expect(secondStepRefusal({ code: "INVALID_BACKUP_CODE", status: 401 })).toBe("rejected");
    expect(secondStepRefusal({ code: "INVALID_TWO_FACTOR_COOKIE", status: 401 })).toBe("startAgain");
    expect(secondStepRefusal({ code: "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE", status: 400 })).toBe("startAgain");
    expect(secondStepRefusal({ code: "ACCOUNT_TEMPORARILY_LOCKED", status: 429 })).toBe("throttled");
    expect(secondStepRefusal({ status: 429 })).toBe("throttled");
    expect(secondStepRefusal({ status: 500 })).toBe("failed");
  });
});
