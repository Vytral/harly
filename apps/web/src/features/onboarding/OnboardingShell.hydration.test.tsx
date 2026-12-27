import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const reduced = vi.hoisted(() => ({ value: false }));
vi.mock("motion/react", async (original) => ({
  ...(await original<typeof import("motion/react")>()),
  useReducedMotion: () => reduced.value,
}));

import { StepField, StepStagger } from "./OnboardingShell";

describe("onboarding steps with reduced motion", () => {
  // The server never knows the preference; the browser does on its first render.
  it("render the same markup either way", () => {
    const render = (value: boolean) => {
      reduced.value = value;
      return renderToStaticMarkup(
        <StepStagger>
          <StepField>Branding</StepField>
        </StepStagger>,
      );
    };
    expect(render(true)).toBe(render(false));
  });
});
