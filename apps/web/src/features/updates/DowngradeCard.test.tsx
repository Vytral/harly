import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";

import en from "../../../messages/en.json";

vi.mock("./downgrade-actions", () => ({ downgradeAction: vi.fn() }));

import { DowngradeResult } from "./DowngradeCard";

const render = (report: Parameters<typeof DowngradeResult>[0]["report"], checked: boolean) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en}>
      <DowngradeResult report={report} checked={checked} />
    </NextIntlClientProvider>,
  );

describe("rollback check result", () => {
  const nothing = { changes: {}, notices: [] } as never;

  it("says so when a check finds nothing to change", () => {
    expect(render(nothing, true)).toContain(en.features.updates.downgradeCard.nothingToChange);
  });

  it("lists what would change, without that sentence", () => {
    const html = render({ changes: { webhooks_off: 2 }, notices: [] } as never, true);
    expect(html).toContain("Webhooks turned off: 2");
    expect(html).not.toContain(en.features.updates.downgradeCard.nothingToChange);
  });
});
