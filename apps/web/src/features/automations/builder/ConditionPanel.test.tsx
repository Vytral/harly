import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";

import en from "../../../../messages/en.json";
import type { ConditionNode } from "../schema";
import { ConditionPanel } from "./ConditionPanel";

const render = (value: ConditionNode[], trigger?: string) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en}>
      <ConditionPanel
        value={value}
        onChange={() => {}}
        trigger={trigger}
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

  const score: ConditionNode = { type: "leaf", field: { kind: "ai", path: "score" }, op: "gte", value: 50 };

  it("says why a condition cannot match this trigger and what to use", () => {
    expect(render([score], "candidate.created")).toContain(
      "“Candidate added” has no application. It never matches.",
    );
    const html = render(
      [{ type: "leaf", field: { kind: "trigger", path: "jobId" }, op: "eq", value: "j" }],
      "application.created",
    );
    expect(html).toContain("does not send “Job named by the event”");
    expect(html).toContain("Use Job applied for instead");
  });

  it("states what a candidate without a score does", () => {
    const html = render([score], "application.created");
    expect(html).toContain("No score is not zero");
    expect(html).not.toContain("cannot match");
    expect(render([{ type: "not", child: score }], "application.created")).toContain(
      "someone with no value does match",
    );
  });

  it("leaves an empty threshold empty", () => {
    expect(render([{ ...score, value: "" } as ConditionNode])).toContain('value=""');
  });
});
