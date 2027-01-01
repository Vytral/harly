import { expect, test } from "./test-fixtures";
import { FIXTURE } from "./constants";

// The side panel's promise: a panel with unsaved work asks before it closes,
// and closing puts focus back on what opened it.

for (const [device, viewport] of [
  ["desktop", { width: 1280, height: 800 }],
  ["phone", { width: 390, height: 844 }],
] as const) {
  test(`Escape on a changed panel asks first, and focus returns to the opener (${device})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/login");
    await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
    await page.getByPlaceholder("Your password").fill(FIXTURE.recruiterPassword);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.waitForURL("**/dashboard**");
    await page.goto("/dashboard/candidates");
    // Tapped before hydration, the panel would open wide and then turn into the sheet.
    await page.waitForLoadState("networkidle");

    const opener = page.getByRole("button", { name: "Add candidate" }).first();
    const panel = page.getByRole("dialog", { name: "Add candidate" });
    const question = page.getByRole("alertdialog");

    // Nothing typed: it just closes.
    await opener.click();
    await expect(panel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(opener).toBeFocused();

    await opener.click();
    await panel.getByLabel("First name").fill("Synthetic");
    await page.keyboard.press("Escape");
    await expect(question).toBeVisible();
    // A second Enter must not discard: the safe answer holds the focus.
    await page.keyboard.press("Enter");
    await expect(question).toBeHidden();
    await expect(panel.getByLabel("First name")).toHaveValue("Synthetic");

    await page.keyboard.press("Escape");
    await question.getByRole("button", { name: "Leave without saving" }).click();
    await expect(panel).toBeHidden();
    await expect(opener).toBeFocused();
  });
}
