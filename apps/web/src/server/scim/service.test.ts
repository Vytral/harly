import { describe, expect, it } from "vitest";
import {
  assertScimMayModifyMember,
  pickScimPatchFields,
  createScimTokenValue,
  hashScimToken,
  parseScimBoolean,
  parseScimFilter,
  ScimError,
} from "./service";

describe("SCIM credentials", () => {
  it("creates high-entropy, non-reversible bearer values", () => {
    const first = createScimTokenValue();
    const second = createScimTokenValue();
    expect(first.raw).toMatch(/^harly_scim_[A-Za-z0-9_-]{40,}$/);
    expect(first.raw).not.toBe(second.raw);
    expect(first.hash).toBe(hashScimToken(first.raw));
    expect(first.hash).not.toContain(first.raw);
    expect(first.prefix).toBe(first.raw.slice(0, 18));
  });
});

describe("parseScimFilter", () => {
  it("parses userName and externalId equality, case-insensitively on the keyword", () => {
    expect(parseScimFilter('userName eq "a@example.test"')).toEqual({
      attribute: "userName",
      value: "a@example.test",
    });
    expect(parseScimFilter('EXTERNALID EQ "ext-1"')).toEqual({
      attribute: "externalId",
      value: "ext-1",
    });
    expect(parseScimFilter(undefined)).toBeNull();
  });

  it("keeps wildcard characters literal and rejects unsupported filters", () => {
    expect(parseScimFilter('userName eq "%@example.test"')).toEqual({
      attribute: "userName",
      value: "%@example.test",
    });
    for (const bad of [
      'userName co "a"',
      'active eq "true"',
      'userName eq "a" and externalId eq "b"',
      "userName eq a",
    ]) {
      expect(() => parseScimFilter(bad)).toThrow(ScimError);
    }
    try {
      parseScimFilter('userName sw "a"');
    } catch (error) {
      expect((error as ScimError).scimType).toBe("invalidFilter");
      expect((error as ScimError).status).toBe(400);
    }
  });
});

describe("parseScimBoolean", () => {
  it("accepts booleans and True/False strings", () => {
    expect(parseScimBoolean(true)).toBe(true);
    expect(parseScimBoolean("False")).toBe(false);
    expect(parseScimBoolean("True")).toBe(true);
  });
  it("rejects anything else", () => {
    expect(() => parseScimBoolean("yes")).toThrow(ScimError);
    expect(() => parseScimBoolean(undefined)).toThrow(ScimError);
  });
});

describe("pickScimPatchFields", () => {
  it("keeps only whitelisted user attributes", () => {
    const picked = pickScimPatchFields(
      JSON.parse(
        '{"displayName":"A","title":"T","externalId":"x","id":"m1","meta":{},"schemas":[],"__proto__":{"role":"owner"},"roles":[{"value":"viewer"}]}',
      ),
    );
    expect(picked).toEqual({ displayName: "A", title: "T", roles: [{ value: "viewer" }] });
    expect(Object.getPrototypeOf(picked)).toBe(Object.prototype);
  });

  it("ignores non-object values", () => {
    expect(pickScimPatchFields(null)).toEqual({});
    expect(pickScimPatchFields([1, 2])).toEqual({});
    expect(pickScimPatchFields("x")).toEqual({});
  });
});

describe("assertScimMayModifyMember", () => {
  const owner = { role: "owner", email: "boss@example.test" };

  it("refuses to deactivate, demote or re-address an owner", () => {
    for (const input of [{ active: false }, { roles: [{ value: "viewer" }] }]) {
      expect(() => assertScimMayModifyMember(owner, input, "boss@example.test")).toThrow(ScimError);
    }
    expect(() => assertScimMayModifyMember(owner, {}, "other@example.test")).toThrow(ScimError);
    try {
      assertScimMayModifyMember(owner, { active: false }, "boss@example.test");
    } catch (error) {
      expect((error as ScimError).status).toBe(403);
    }
  });

  it("allows harmless owner syncs and unrestricted changes to other roles", () => {
    expect(() =>
      assertScimMayModifyMember(owner, { active: true, roles: [{ value: "owner" }] }, "BOSS@example.test".toLowerCase()),
    ).not.toThrow();
    expect(() =>
      assertScimMayModifyMember({ role: "recruiter", email: "a@example.test" }, { active: false }, "a@example.test"),
    ).not.toThrow();
  });
});
