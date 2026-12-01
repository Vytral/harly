import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";

import en from "../../../messages/en.json";
import { CAREER_PRESETS, type CareerPageConfig } from "@/features/career-page/config";
import { PortalFooter } from "@/features/portal/PortalFooter";

import { CareerFooter } from "./CareerFooter";

vi.mock("@/components/CookiePreferencesButton", () => ({
  CookiePreferencesButton: () => null,
}));

function withIntl(element: React.ReactElement) {
  return (
    <NextIntlClientProvider locale="en" messages={en}>
      {element}
    </NextIntlClientProvider>
  );
}

function careerFooter(config: CareerPageConfig, hideHarlyBranding?: boolean) {
  return renderToStaticMarkup(
    withIntl(
      createElement(CareerFooter, {
        config,
        workspaceName: "Acme",
        hideHarlyBranding,
      }),
    ),
  );
}

function withSocials(config: CareerPageConfig): CareerPageConfig {
  return {
    ...config,
    footer: {
      ...config.footer,
      socials: [{ platform: "linkedin", url: "https://linkedin.example/acme" }],
    },
  };
}

describe("Remove Harly branding on candidate-facing footers", () => {
  const config = CAREER_PRESETS.showcase();

  it("shows Powered by Harly on the careers footer by default", () => {
    const markup = careerFooter(withSocials(config));
    expect(markup).toContain("Powered by");
    expect(markup).toContain("harly-wordmark-black.svg");
  });

  it("removes the credit from the careers footer and keeps the socials", () => {
    const markup = careerFooter(withSocials(config), true);
    expect(markup).not.toContain("Powered by");
    expect(markup).not.toContain("harly-full");
    expect(markup).toContain("linkedin.example/acme");
    expect(markup).toContain("Acme");
  });

  it("drops the empty top tier when there is neither credit nor socials", () => {
    const markup = careerFooter(
      { ...config, footer: { ...config.footer, socials: [] } },
      true,
    );
    expect(markup).not.toContain("Powered by");
    expect(markup).not.toContain("mb-6");
    // The page footer draws the divider; no second line above the copyright.
    expect(markup).not.toContain("border-t");
  });

  it("removes the credit from the candidate portal footer", () => {
    const render = (hideHarlyBranding: boolean) =>
      renderToStaticMarkup(
        withIntl(
          createElement(PortalFooter, {
            orgName: "Acme",
            orgLogo: null,
            orgFullLogoUrl: null,
            orgFullLogoDarkUrl: null,
            orgColor: null,
            socials: [],
            legalLinks: [],
            year: 2026,
            hideHarlyBranding,
          }),
        ),
      );
    expect(render(false)).toContain("Powered by");
    expect(render(true)).not.toContain("Powered by");
  });
});
