import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn() }),
}));

import { FormSection, formSnapshot, type FormSectionProps } from "./form-section";
import { render } from "./render-for-test";

const section = (props: Partial<FormSectionProps>) =>
  render(
    <FormSection id="timezone" title="Time zone" dirty={false} saving={false} onDiscard={() => {}} {...props}>
      <input name="zone" defaultValue="UTC" />
    </FormSection>,
  );

describe("FormSection", () => {
  it("is an anchored, named region with a focusable title", () => {
    const html = section({ description: "Used by reports." });
    expect(html).toContain('id="timezone"');
    expect(html).toContain('aria-labelledby="timezone-title"');
    expect(html).toContain('id="timezone-title" tabindex="-1"');
    expect(html).toContain("Used by reports.");
    expect(html).toContain('type="submit" disabled=""');
  });

  it("enables saving when dirty and reports a failure above the footer", () => {
    const html = section({ dirty: true, error: "Couldn't save." });
    expect(html).not.toContain('type="submit" disabled');
    expect(html).toMatch(/role="alert"[^>]*>Couldn&#x27;t save\./);
    expect(html.indexOf('role="alert"')).toBeLessThan(html.indexOf('data-slot="form-footer"'));
  });

  it("has no footer and disabled controls when read only", () => {
    const html = section({ readOnly: true });
    expect(html).toContain("<fieldset disabled");
    expect(html).toContain("Only admins can change this.");
    expect(html).not.toContain('data-slot="form-footer"');
  });

  it("compares what would be sent, files by identity rather than content", () => {
    const file = new File(["abc"], "cv.pdf", { lastModified: 1 });
    expect(formSnapshot([["a", "1"], ["f", file]])).toBe(JSON.stringify([["a", "1"], ["f", "cv.pdf", 3, 1]]));
  });
});
