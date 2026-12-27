import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";

const ai = vi.hoisted(() => ({ on: true }));
vi.mock("@/components/ai/AiAvailability", () => ({ useAiEnabled: () => ai.on }));
vi.mock("@/features/candidates/actions", () => ({}));
vi.mock("@/features/evaluations/scorecard-actions", () => ({}));

import en from "../../../../messages/en.json";

import { ScorecardForm, type ScorecardFormProps } from "./ScorecardForm";

const render = (props: Partial<ScorecardFormProps> = {}, copies = 1) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      {Array.from({ length: copies }, (_, index) => (
        <ScorecardForm key={index} candidateId="c" workspaceId="w" applicationId="a" {...props} />
      ))}
    </NextIntlClientProvider>,
  );
const copy = en.features.candidates.EvaluationDrawer;

describe("ScorecardForm outside a dialog", () => {
  it("has its own Save button and only native, focusable controls", () => {
    const html = render();
    expect(html).toContain(`>${copy.save}</button>`);
    expect(html).not.toContain(copy.cancel);
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(3);
    expect(html).toContain('role="group"');
    expect(html).not.toContain("tabindex=\"-1\"");
  });

  it("starts from the author's own saved scorecard", () => {
    const html = render({ initial: { rating: "weak", comment: "My earlier note" } });
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html).toContain("My earlier note</textarea>");
  });

  it("gives each form its own field ids", () => {
    const ids = [...render({}, 2).matchAll(/<textarea[^>]* id="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(2);
  });

  it("replaces the Save button with the container's footer", () => {
    const html = render({ footer: () => <i data-part="footer" /> });
    expect(html).toContain('data-part="footer"');
    expect(html).not.toContain(`>${copy.save}</button>`);
  });

  it("offers no AI helper when AI is off", () => {
    ai.on = false;
    expect(render()).not.toContain(copy.suggestAttributes);
    ai.on = true;
    expect(render()).toContain(copy.suggestAttributes);
  });
});
