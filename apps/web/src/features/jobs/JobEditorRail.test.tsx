import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));

import { JobEditorMobileNav, JobEditorRail } from "./JobEditorRail";

const sections = [{ key: "basics", label: "Basics" }];
const rail = (criteriaHref?: string) =>
  renderToStaticMarkup(
    createElement(JobEditorRail, {
      sections,
      scrollRootRef: { current: null },
      pinnedRef: { current: false },
      active: "basics",
      onActiveChange: () => {},
      onSelect: () => {},
      criteriaHref,
    }),
  );

describe("the criteria row in the job editor", () => {
  it("is there for a saved job, on the rail and on a phone", () => {
    expect(rail("/dashboard/jobs/j/criteria")).toContain('href="/dashboard/jobs/j/criteria"');
    expect(
      renderToStaticMarkup(
        createElement(JobEditorMobileNav, { sections, active: "basics", onSelect: () => {}, criteriaHref: "/dashboard/jobs/j/criteria" }),
      ),
    ).toContain('href="/dashboard/jobs/j/criteria"');
  });

  it("is not there before the job exists", () => {
    expect(rail()).not.toContain("<a ");
  });
});
