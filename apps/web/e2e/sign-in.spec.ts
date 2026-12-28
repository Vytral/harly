import { expect, test } from "./test-fixtures";
import { FIXTURE } from "./constants";

test("a password sign-in loads the dashboard once, with the workspace chosen", async ({ page }) => {
  const steps: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname === "/api/auth/organization/set-active") steps.push("workspace");
    if (request.isNavigationRequest() && pathname === "/dashboard") steps.push("dashboard");
  });
  await page.goto("/login");
  await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
  await page.locator("input#password").fill(FIXTURE.recruiterPassword);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Main" }).first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(steps).toEqual(["workspace", "dashboard"]);
});
