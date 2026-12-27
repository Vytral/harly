import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";

import en from "../../../../messages/en.json";
import type { ConditionNode } from "../schema";
import { ConditionPanel } from "./ConditionPanel";

const render = (value: ConditionNode[]) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en}>
      <ConditionPanel
        value={value}
        onChange={() => {}}
      />
    </NextIntlClientProvider>,
  );

describe("ConditionPanel", () => {
  it("marks a condition that can never match and offers the replacement", () => {
    const html = render([
      { type: "leaf", field: { kind: "candidate", path: "tags" }, op: "includes", value: "vip" },
    ]);
    expect(html).toContain("candidate.tags does not exist, so this condition can never match.");
    expect(html).toContain("Use candidate.tagLabels instead");
  });

  it("shows the stage picker for a working condition, with no warning", () => {
    const html = render([
      { type: "leaf", field: { kind: "application", path: "stageKind" }, op: "eq", value: "interview" },
    ]);
    expect(html).toContain('aria-label="Stage condition value"');
    expect(html).not.toContain("does not exist");
  });
});
