// Runs before each test file: see worker-databases.ts.
if (process.env.HARLY_TEST_DATABASE_PER_WORKER === "1" && process.env.DATABASE_URL) {
  const url = new URL(process.env.DATABASE_URL);
  const copy = `_w${process.env.VITEST_POOL_ID}`;
  if (!url.pathname.endsWith(copy)) {
    url.pathname += copy;
    process.env.DATABASE_URL = url.toString();
    if (process.env.AUTOMATIONS_TEST_DATABASE_URL) process.env.AUTOMATIONS_TEST_DATABASE_URL = url.toString();
  }
}
