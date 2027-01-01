import { createHash } from "node:crypto";
import { expect, test as base, type Page } from "@playwright/test";

export { expect, type Page } from "@playwright/test";

// React swaps streamed sections in after `load`. Until it has, a section is
// also in a hidden copy, and a locator finds it twice. A not found page leaves
// an empty one behind for good, which doubles nothing.
function waitForStreamedSections(page: Page) {
  const settled = () => page.waitForFunction(() => !document.querySelector('div[hidden][id^="S:"] > :not(template)'));
  const goto = page.goto.bind(page);
  page.goto = async (url, options) => {
    const response = await goto(url, options);
    if (options?.waitUntil !== "commit") await settled();
    return response;
  };
  const reload = page.reload.bind(page);
  page.reload = async (options) => {
    const response = await reload(options);
    if (options?.waitUntil !== "commit") await settled();
    return response;
  };
}

// Each part of the app sends the browser only the messages it reads
// (src/i18n/client-namespaces.json). One that is missing shows its key instead
// of a text and is reported in the console, in whatever language: no story may
// pass over it.
const MISSING_TEXT = /MISSING_MESSAGE|INSUFFICIENT_PATH|INVALID_NAMESPACE/;
// The server drew one thing and the browser another: React drops the page's
// markup and draws it again (#418 and its relatives). No story may pass over it.
export const HYDRATION = /Minified React error #(418|419|421|422|423|425)\b|Hydration failed|hydration mismatch/i;

export const test = base.extend<{ streamedPages: void }>({
  extraHTTPHeaders: async ({ extraHTTPHeaders }, runWithHeaders, testInfo) => {
    // Independent browser stories are independent clients. Keep production
    // auth throttling enabled without sharing one loopback IP's login budget.
    const hash = createHash("sha256").update(testInfo.testId).digest();
    await runWithHeaders({
      ...extraHTTPHeaders,
      "x-forwarded-for": `198.18.${hash[0]}.${hash[1]}`,
    });
  },
  // Every context a test opens, its own and the ones it creates for a second person.
  streamedPages: [
    async ({ browser }, run) => {
      const newContext = browser.newContext.bind(browser);
      const missing: string[] = [];
      const redrawn: string[] = [];
      browser.newContext = async (options) => {
        const context = await newContext(options);
        context.on("page", waitForStreamedSections);
        context.on("console", (message) => {
          if (MISSING_TEXT.test(message.text())) missing.push(`${message.page()?.url()} ${message.text().split("\n")[0]}`);
          if (HYDRATION.test(message.text())) redrawn.push(`${message.page()?.url()} ${message.text().split("\n")[0]}`);
        });
        context.on("weberror", (failure) => {
          const { message } = failure.error();
          if (HYDRATION.test(message)) redrawn.push(`${failure.page()?.url()} ${message.split("\n")[0]}`);
        });
        return context;
      };
      await run();
      browser.newContext = newContext;
      expect([...new Set(missing)], "texts missing in the browser").toEqual([]);
      expect([...new Set(redrawn)], "pages the browser had to draw again").toEqual([]);
    },
    { auto: true, box: true },
  ],
});
