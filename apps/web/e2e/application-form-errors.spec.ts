import { FIXTURE } from "./constants";
import { setFixtureApplicationConfig } from "./db";
import { expect, test } from "./test-fixtures";

test("an incomplete application shows every problem next to the button and leads to the first", async ({
  page,
}) => {
  const previous = await setFixtureApplicationConfig((current) => {
    const sections = current.sections as Record<string, Record<string, unknown>>;
    return {
      ...current,
      resumeRequired: true,
      sections: {
        ...sections,
        personal: { ...sections.personal, phone: { visibility: "required" } },
        profile: { ...sections.profile, resume: { visibility: "required" } },
      },
    };
  });

  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/apply/${FIXTURE.jobSlug}`);
    await page.locator('input[name="firstName"]').fill("Ada");
    await page.locator('input[name="lastName"]').fill("Lovelace");
    await page.locator('input[name="email"]').fill("not-an-email");
    await page.getByRole("button", { name: /submit application/i }).last().click();

    // All at once: resume, email format, phone and consent.
    const summary = page.getByRole("alert").filter({ hasText: "before submitting" });
    await expect(summary.getByRole("listitem")).toHaveCount(4);
    await expect(summary).toContainText("Resume is required.");
    await expect(summary).toContainText("Enter a valid email address.");
    await expect(summary).toContainText("You must agree to the privacy policy");

    // The first problem has the focus and its message is on screen.
    await expect(page.locator("#resumeFile")).toBeFocused();
    await expect(page.getByText("Resume is required.", { exact: true })).toBeInViewport();

    // Each item leads to its field, and leaves the list once fixed.
    await summary.getByRole("button", { name: /valid email/i }).click();
    await expect(page.locator('input[name="email"]')).toBeFocused();
    await page.locator('input[name="email"]').fill("ada@harly-e2e.test");
    await expect(summary.getByRole("listitem")).toHaveCount(3);
    await summary.getByRole("button", { name: /privacy policy/i }).click();
    await page.keyboard.press("Space");
    await expect(summary.getByRole("listitem")).toHaveCount(2);

    // The phone keeps its value in a hidden input: the number field gets the focus.
    await summary.getByRole("button", { name: /^Phone/ }).click();
    await expect(page.locator('input[type="tel"]')).toBeFocused();
  } finally {
    await setFixtureApplicationConfig(() => previous);
  }
});
