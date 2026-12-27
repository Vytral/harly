import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testIgnore: /e2e\/install\//,
  outputDir: "/private/tmp/claude-501/s/358454734099/scratchpad/ui5/e2e-results",
  workers: 1,
  reporter: [["line"]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://127.0.0.1:3495",
    launchOptions: {
      executablePath: `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-mac-arm64/chrome-headless-shell`,
    },
    screenshot: "only-on-failure",
    actionTimeout: 30_000,
  },
});
