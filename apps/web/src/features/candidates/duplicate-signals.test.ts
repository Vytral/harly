import { describe, expect, it } from "vitest";

import {
  ACCENT_FROM,
  ACCENT_TO,
  containsPattern,
  escapeLikePattern,
  foldName,
  normalizeLinkedinUrl,
  assessDuplicate,
  describeReasons,
  fullNameKey,
  normalizeEmail,
  normalizeGithubUrl,
  normalizePhone,
  orderedPair,
  phoneKey,
  phonesMatch,
} from "./duplicate-signals";

describe("SQL accent translation table", () => {
  it("maps each accented character to a base letter", () => {
    expect(Array.from(ACCENT_FROM).length).toBe(Array.from(ACCENT_TO).length);
    Array.from(ACCENT_FROM).forEach((char, i) => {
      expect(foldName(char)).toBe(Array.from(ACCENT_TO)[i]);
    });
  });
});

describe("foldName", () => {
  it("is accent- and case-insensitive", () => {
    expect(foldName("José  Núñez")).toBe("jose nunez");
    expect(foldName("JOSE NUNEZ")).toBe(foldName("josé núñez"));
    expect(foldName("Zoë Müller")).toBe("zoe muller");
  });
  it("handles null", () => expect(foldName(null)).toBe(""));
});

describe("LIKE escaping", () => {
  it("escapes %, _ and backslash", () => {
    expect(escapeLikePattern("100%_a\\b")).toBe("100\\%\\_a\\\\b");
    expect(containsPattern("O_Brien")).toBe("%O\\_Brien%");
  });
});

describe("normalizePhone / phoneKey", () => {
  it("strips formatting", () => {
    expect(normalizePhone("+54 (11) 5555-1234")).toBe("541155551234");
    expect(normalizePhone("0054 11 5555 1234")).toBe("541155551234");
  });
  it("rejects too-short values", () => expect(normalizePhone("12345")).toBeNull());
  it("matches the same number written differently", () => {
    expect(phoneKey("+54 11 5555-1234")).toBe(phoneKey("(011) 5555 1234"));
  });
});

describe("normalizeLinkedinUrl", () => {
  it("extracts a lowercase slug regardless of scheme, www, query and trailing slash", () => {
    const expected = "ana-torres";
    for (const url of [
      "https://www.linkedin.com/in/Ana-Torres/",
      "http://linkedin.com/in/ana-torres?trk=public",
      "linkedin.com/in/ana-torres#about",
      "https://es.linkedin.com/in/ANA-TORRES/",
    ]) {
      expect(normalizeLinkedinUrl(url)).toBe(expected);
    }
  });
  it("decodes percent-encoded accents", () => {
    expect(normalizeLinkedinUrl("https://linkedin.com/in/jos%C3%A9-nu%C3%B1ez")).toBe("jose-nunez");
  });
  it("returns null for non-profile URLs", () => {
    expect(normalizeLinkedinUrl("https://example.com/in/ana")).toBeNull();
    expect(normalizeLinkedinUrl("")).toBeNull();
  });
});

describe("normalizeEmail", () => {
  it("ignores case and +tags", () => {
    expect(normalizeEmail(" Carlos.Rivera+jobs@Example.com ")).toBe("carlos.rivera@example.com");
  });
  it("ignores dots only for Gmail, and folds googlemail.com", () => {
    expect(normalizeEmail("carlos.rivera@gmail.com")).toBe(normalizeEmail("CarlosRivera+x@googlemail.com"));
    expect(normalizeEmail("carlos.rivera@example.com")).not.toBe(normalizeEmail("carlosrivera@example.com"));
  });
  it("rejects values that are not an address", () => {
    expect(normalizeEmail("nope")).toBeNull();
    expect(normalizeEmail("@example.com")).toBeNull();
    expect(normalizeEmail(null)).toBeNull();
  });
});

describe("phonesMatch", () => {
  it("matches the same number with and without country code", () => {
    expect(phonesMatch("+54 11 5555-1234", "(011) 5555 1234")).toBe(true);
    expect(phonesMatch("+1 415 555 0100", "415.555.0100")).toBe(true);
  });
  it("does not match different numbers or short fragments", () => {
    expect(phonesMatch("+1 415 555 0100", "+1 415 555 0199")).toBe(false);
    expect(phonesMatch("555-0100", "+1 415 555 0100")).toBe(false);
    expect(phonesMatch(null, "+1 415 555 0100")).toBe(false);
  });
});

describe("normalizeGithubUrl", () => {
  it("extracts the user name", () => {
    expect(normalizeGithubUrl("https://github.com/Ana-Torres/some-repo")).toBe("ana-torres");
    expect(normalizeGithubUrl("https://example.com/ana")).toBeNull();
  });
});

describe("fullNameKey", () => {
  it("ignores case, accents, punctuation and word order", () => {
    expect(fullNameKey("José", "Núñez")).toBe(fullNameKey("NUNEZ", "jose"));
    expect(fullNameKey("Ana-María", "Torres")).toBe(fullNameKey("Torres", "Ana María"));
  });
  it("needs both a first and a last name", () => {
    expect(fullNameKey("Carlos", "")).toBeNull();
    expect(fullNameKey("", "Rivera")).toBeNull();
  });
});

describe("assessDuplicate", () => {
  const carlos = { firstName: "Carlos", lastName: "Rivera", email: "carlos.rivera@example.com" };

  it("does not match people who only share a last name", () => {
    expect(assessDuplicate(carlos, { firstName: "Ana", lastName: "Rivera", email: "ana.rivera@example.com" })).toBeNull();
  });
  it("does not match people who only share a first name", () => {
    expect(assessDuplicate(carlos, { firstName: "Carlos", lastName: "Mendez", email: "c.mendez@example.com" })).toBeNull();
  });
  it("does not match on shared location or headline alone", () => {
    expect(
      assessDuplicate(
        { ...carlos, location: "Lima", headline: "Designer" },
        { firstName: "Ana", lastName: "Rivera", email: "ana@example.com", location: "Lima", headline: "Designer" },
      ),
    ).toBeNull();
  });
  it("matches the same email written with different case, dots or tags", () => {
    expect(
      assessDuplicate(
        { firstName: "C", lastName: "R", email: "Carlos.Rivera@Gmail.com" },
        { firstName: "Charles", lastName: "Rivers", email: "carlosrivera+jobs@gmail.com" },
      ),
    ).toEqual({ confidence: "high", reasons: ["email"] });
  });
  it("matches the same phone", () => {
    expect(
      assessDuplicate(
        { firstName: "A", lastName: "B", email: "a@example.com", phone: "+54 11 5555-1234" },
        { firstName: "C", lastName: "D", email: "c@example.com", phone: "011 5555 1234" },
      ),
    ).toEqual({ confidence: "high", reasons: ["phone"] });
  });
  it("matches the same LinkedIn profile", () => {
    expect(
      assessDuplicate(
        { firstName: "A", lastName: "B", email: "a@example.com", linkedinUrl: "https://linkedin.com/in/ana-b/" },
        { firstName: "C", lastName: "D", email: "c@example.com", linkedinUrl: "linkedin.com/in/ANA-B" },
      )?.reasons,
    ).toEqual(["linkedin"]);
  });
  it("matches the same full name as a possible duplicate, with supporting signals", () => {
    expect(
      assessDuplicate(
        { ...carlos, location: "Lima, Peru", headline: "Backend Engineer" },
        { firstName: "Carlos", lastName: "Rivera", email: "other@example.com", location: "lima", headline: "backend engineer" },
      ),
    ).toEqual({ confidence: "medium", reasons: ["name", "location", "headline"] });
  });
  it("matches the same name in reversed order", () => {
    expect(assessDuplicate(carlos, { firstName: "Rivera", lastName: "Carlos", email: "x@example.com" })).toEqual({
      confidence: "medium",
      reasons: ["name"],
    });
  });
  it("combines strong and name reasons", () => {
    expect(assessDuplicate(carlos, { ...carlos, email: "CARLOS.RIVERA@example.com" })?.reasons).toEqual(["email", "name"]);
  });
});

describe("describeReasons", () => {
  it("reads as a sentence", () => {
    expect(describeReasons(["name", "location"])).toBe("Same name and same location");
    expect(describeReasons(["email", "phone", "name"])).toBe("Same email, same phone number and same name");
  });
});

describe("orderedPair", () => {
  it("is the same for either order", () => {
    const a = "11111111-1111-4111-8111-111111111111";
    const b = "22222222-2222-4222-8222-222222222222";
    expect(orderedPair(b, a)).toEqual([a, b]);
    expect(orderedPair(a, b)).toEqual([a, b]);
  });
});
