import { describe, expect, it } from "vitest";

import { NOTICE_KINDS } from "./config";
import {
  CANADA_NOTICE_TEMPLATES,
  canadianNoticeTemplate,
  canadianTemplateChoices,
  canadianTemplateKinds,
} from "./canada-notice-templates";

describe("Canadian notice templates", () => {
  it("only covers known notice kinds and never leaves a placeholder behind", () => {
    for (const kind of canadianTemplateKinds()) expect(NOTICE_KINDS).toContain(kind);
    for (const kind of canadianTemplateKinds()) {
      for (const choice of canadianTemplateChoices(kind)) {
        const text = canadianNoticeTemplate(kind, choice.value, "Acme Labs");
        expect(text).toBeTruthy();
        expect(text).not.toMatch(/\{|\}|\[/);
      }
    }
  });

  it("offers Québec templates in French", () => {
    const values = canadianTemplateChoices("privacy").map((choice) => choice.value);
    expect(values).toContain("QC:fr");
    expect(canadianNoticeTemplate("privacy", "QC:fr", "Acme Labs")).toMatch(/rectifier/);
  });

  it("says what Ontario's AI rule asks for", () => {
    expect(canadianNoticeTemplate("aiInHiring", "ON:en", "Acme Labs")).toMatch(/screen, assess or select/);
  });

  it("states the pay history promise only where a ban was verified", () => {
    expect(canadianNoticeTemplate("payTransparency", "ON:en", "Acme")).not.toMatch(/pay history/);
    for (const province of ["BC", "PE", "NB"]) {
      expect(canadianNoticeTemplate("payTransparency", `${province}:en`, "Acme")).toMatch(/pay history/);
    }
  });

  it("returns null for a missing template and falls back for an empty company", () => {
    expect(canadianNoticeTemplate("eeo", "ON:en", "Acme")).toBeNull();
    expect(canadianNoticeTemplate("privacy", "CA:en", "  ")).toMatch(/^Our company/);
    expect(CANADA_NOTICE_TEMPLATES.accommodation?.ON?.en).toBeTruthy();
  });
});
