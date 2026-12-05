import { describe, expect, it } from "vitest";

import {
  defaultHiringComplianceSettings,
  isSelfIdentificationEnabled,
  parseJobComplianceOverrides,
  readHiringComplianceSettings,
  resolveNotices,
} from "./config";

describe("hiring compliance settings", () => {
  it("is off by default and survives garbage", () => {
    expect(readHiringComplianceSettings(undefined).selfIdentification.enabled).toBe(false);
    expect(readHiringComplianceSettings({ compliance: "nope" })).toEqual(defaultHiringComplianceSettings);
    expect(readHiringComplianceSettings({ compliance: { selfIdentification: { region: "mars" } } }).selfIdentification.region).toBe("us");
  });

  it("lets a job override the workspace switch in both directions", () => {
    const off = readHiringComplianceSettings({});
    const on = readHiringComplianceSettings({ compliance: { selfIdentification: { enabled: true } } });
    expect(isSelfIdentificationEnabled(off, undefined)).toBe(false);
    expect(isSelfIdentificationEnabled(off, { selfIdentification: true })).toBe(true);
    expect(isSelfIdentificationEnabled(on, undefined)).toBe(true);
    expect(isSelfIdentificationEnabled(on, { selfIdentification: false })).toBe(false);
  });

  it("only keeps valid overrides", () => {
    expect(parseJobComplianceOverrides({ notices: { eeo: true, x: 1 } })).toEqual({ notices: { eeo: true } });
    expect(parseJobComplianceOverrides({ selfIdentification: "yes" })).toEqual({});
    expect(parseJobComplianceOverrides(null)).toEqual({});
  });

  it("resolves written, enabled notices for the place they are shown", () => {
    const settings = readHiringComplianceSettings({
      compliance: {
        notices: {
          eeo: { enabled: true, text: " We are an equal opportunity employer. ", placement: "both" },
          payTransparency: { enabled: true, text: "Pay note", placement: "job" },
          aiInHiring: { enabled: false, text: "AI note", placement: "form" },
        },
      },
    });
    expect(resolveNotices(settings, undefined, "form").map((n) => n.kind)).toEqual(["eeo"]);
    expect(resolveNotices(settings, undefined, "job").map((n) => n.kind)).toEqual(["eeo", "payTransparency"]);
    expect(resolveNotices(settings, { notices: { aiInHiring: true, eeo: false } }, "form").map((n) => n.kind)).toEqual(["aiInHiring"]);
  });

  it("skips a notice that is on but empty", () => {
    const settings = readHiringComplianceSettings({ compliance: { notices: { eeo: { enabled: true, text: "  " } } } });
    expect(resolveNotices(settings, undefined, "job")).toEqual([]);
  });

  it("keeps settings saved before the Canadian notices existed", () => {
    const saved = {
      compliance: {
        notices: { eeo: { enabled: true, text: "EEO", placement: "both" } },
      },
    };
    const settings = readHiringComplianceSettings(saved);
    expect(settings.notices.eeo.enabled).toBe(true);
    expect(settings.notices.accommodation).toEqual({ enabled: false, text: "", placement: "both" });
    expect(settings.notices.privacy).toEqual({ enabled: false, text: "", placement: "form" });
  });

  it("resolves the new notices and their job overrides", () => {
    const settings = readHiringComplianceSettings({
      compliance: {
        notices: {
          accommodation: { enabled: true, text: "Accommodation is available.", placement: "both" },
          privacy: { enabled: false, text: "Privacy notice", placement: "form" },
        },
      },
    });
    expect(resolveNotices(settings, undefined, "job").map((n) => n.kind)).toEqual(["accommodation"]);
    expect(resolveNotices(settings, { notices: { privacy: true } }, "form").map((n) => n.kind)).toEqual(["accommodation", "privacy"]);
    expect(parseJobComplianceOverrides({ notices: { privacy: false, accommodation: true } })).toEqual({
      notices: { privacy: false, accommodation: true },
    });
  });
});
