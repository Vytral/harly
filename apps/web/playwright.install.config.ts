import path from "node:path";

import { defineConfig } from "@playwright/test";

import { E2E_INSTALL_DATABASE_URL } from "./e2e/constants";
import base from "./playwright.config";

const server = base.webServer;
if (!server || Array.isArray(server)) throw new Error("Expected one E2E web server.");

/**
 * A new installation needs a server on an empty database, so it cannot share a
 * run with the suite that starts from a provisioned workspace. Same build,
 * same server command, its own database.
 */
export default defineConfig({
  ...base,
  testDir: path.join(__dirname, "e2e/install"),
  testIgnore: [],
  globalSetup: path.join(__dirname, "e2e/install/global-setup.ts"),
  outputDir: path.join(__dirname, "test-results/e2e-install"),
  // The hiring suite's HTML report must survive this run.
  reporter: [["list"]],
  webServer: {
    ...server,
    env: { ...server.env, DATABASE_URL: E2E_INSTALL_DATABASE_URL },
  },
});
