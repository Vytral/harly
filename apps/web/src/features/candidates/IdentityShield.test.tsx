import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { StickyBarProvider } from "@/components/dashboard/StickyBarContext";
import messages from "../../../messages/en.json";

import { CandidateStickyHeader } from "./CandidateStickyHeader";
import { IdentityRevealProvider, IdentityShield } from "./IdentityShield";

function render(anonymize: boolean) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={messages as never}>
      <StickyBarProvider>
        <IdentityRevealProvider anonymize={anonymize}>
          <CandidateStickyHeader
            name="Sample Person"
            avatarUrl={null}
            stageName={null}
            phone="+1 555 0100"
            actions={null}
          >
            <IdentityShield anonymize={anonymize}>content</IdentityShield>
          </CandidateStickyHeader>
        </IdentityRevealProvider>
      </StickyBarProvider>
    </NextIntlClientProvider>,
  );
}

describe("the pinned candidate header", () => {
  it("masks the name and withholds the phone link while identities are hidden", () => {
    const html = render(true);
    expect(html).toMatch(/<span[^>]*blur-\[6px\][^>]*aria-hidden="true"[^>]*>Sample Person</);
    expect(html).not.toContain("tel:");
  });

  it("shows both when identities are not hidden", () => {
    const html = render(false);
    expect(html).not.toContain("blur-[6px]");
    expect(html).toContain("tel:+1 555 0100");
  });
});
