import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "server-only": path.resolve(__dirname, "./src/__mocks__/server-only.ts"),
    },
  },
  test: {
    globals: true,
    environment: "node",
    // Both do nothing unless the database tests ask for a database per worker.
    globalSetup: ["src/test-support/worker-databases.ts"],
    setupFiles: ["src/test-support/worker-database.ts"],
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
});
