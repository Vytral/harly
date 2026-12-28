import { createHash } from "node:crypto";
import { test as base } from "@playwright/test";

export { expect, type Page } from "@playwright/test";

export const test = base.extend({
  extraHTTPHeaders: async ({ extraHTTPHeaders }, runWithHeaders, testInfo) => {
    // Independent browser stories are independent clients. Keep production
    // auth throttling enabled without sharing one loopback IP's login budget.
    const hash = createHash("sha256").update(testInfo.testId).digest();
    await runWithHeaders({
      ...extraHTTPHeaders,
      "x-forwarded-for": `198.18.${hash[0]}.${hash[1]}`,
    });
  },
  page: async ({ page }, runWithPage) => {
    const goto = page.goto.bind(page);
    page.goto = async (url, options) => {
      const response = await goto(url, options);
      // React swaps streamed sections in after `load`. Until it has, a section
      // is also in a hidden copy, and a locator finds every field twice. A not
      // found page leaves an empty one behind for good, which doubles nothing.
      if (options?.waitUntil !== "commit") {
        await page.waitForFunction(() => !document.querySelector('div[hidden][id^="S:"] > :not(template)'));
      }
      return response;
    };
    await runWithPage(page);
  },
});
