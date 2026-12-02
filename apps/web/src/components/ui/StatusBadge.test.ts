import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/features/pipeline/use-labels", () => ({
  useApplicationStatusLabel: () => (status: string) => `label:${status}`,
}));

import { ApplicationStatusBadge } from "./StatusBadge";

const render = (props: { status: string; showActive?: boolean }) =>
  renderToStaticMarkup(createElement(ApplicationStatusBadge, props));

describe("ApplicationStatusBadge", () => {
  it("renders nothing for an active application: its stage says where it is", () => {
    expect(render({ status: "active" })).toBe("");
  });

  it("names the active state when the page asks for it", () => {
    expect(render({ status: "active", showActive: true })).toContain("label:active");
  });

  it("always shows a terminal outcome", () => {
    expect(render({ status: "rejected" })).toContain("label:rejected");
    expect(render({ status: "hired", showActive: true })).toContain("label:hired");
  });
});
