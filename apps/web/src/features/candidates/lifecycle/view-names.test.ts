import { describe, expect, it } from "vitest";

import { withoutPersonInName } from "./view-names";

const ada = { emails: ["ada@x.test"], names: [{ firstName: "Ada", lastName: "Lovelace" }] };

describe("a person inside a view name", () => {
  it("is taken out by full name or address, whatever the case, accents or order", () => {
    expect(withoutPersonInName("Follow up Ada Lovelace", ada)).toBe("Follow up Redacted");
    expect(withoutPersonInName("LOVELACE, ADA and Áda-Lovelace", ada)).toBe("Redacted and Redacted");
    expect(withoutPersonInName("Reply to Ada@X.test.", ada)).toBe("Reply to Redacted.");
  });

  it("leaves a single name, a longer word and another address alone", () => {
    for (const name of ["Ada", "Lovelace shortlist", "Adamant Lovelaces", "Ada or Lovelace", "nada@x.test", "ada@x.testing"]) {
      expect(withoutPersonInName(name, ada), name).toBeNull();
    }
    expect(withoutPersonInName("Ada", { emails: [], names: [{ firstName: "Ada", lastName: null }] })).toBeNull();
  });

  it("needs capitals when the whole name is made of ordinary words", () => {
    const person = { emails: [], names: [{ firstName: "Will", lastName: "Hope" }] };
    expect(withoutPersonInName("Who will hope for more", person)).toBeNull();
    expect(withoutPersonInName("Call Will Hope", person)).toBe("Call Redacted");
  });
});
