import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";

import en from "../../../messages/en.json";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/features/portal/actions", () => ({
  createOfferSigningViewAction: vi.fn(),
  checkOfferSignatureAction: vi.fn(),
}));
vi.mock("@/features/portal/offer-actions", () => ({ declineOfferFromPortal: vi.fn() }));
vi.mock("@/features/portal/native-sign-actions", () => ({ signOfferNatively: vi.fn() }));

import { PortalOfferSignCard } from "./PortalOfferSignCard";

const offer = {
  id: "offer-1",
  status: "sent" as const,
  title: "Engineer",
  signing: "docuseal" as const,
  esignSubmissionId: "42",
  expiresAt: null,
  salaryAmount: null,
  currency: null,
  salaryPeriod: null,
  equity: null,
  startDate: null,
  notes: null,
};

function render(props: { signedPending: boolean; isExpired?: boolean }) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en}>
      <PortalOfferSignCard applicationId="app-1" offer={offer} isExpired={false} {...props} />
    </NextIntlClientProvider>,
  );
}

describe("portal offer card while a DocuSeal signature is being verified", () => {
  it("offers neither signing nor declining", () => {
    const html = render({ signedPending: true });
    expect(html).toContain("Verifying with DocuSeal");
    expect(html).not.toContain("Review &amp; sign");
    expect(html).not.toContain("Decline offer");
  });

  it("does not call a signed offer expired while the webhook is late", () => {
    const html = render({ signedPending: true, isExpired: true });
    expect(html).toContain("Verifying with DocuSeal");
  });

  it("offers both actions when nothing is pending", () => {
    const html = render({ signedPending: false });
    expect(html).toContain("Review &amp; sign");
    expect(html).toContain("Decline offer");
  });
});
