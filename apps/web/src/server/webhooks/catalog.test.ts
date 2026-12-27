import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { assertDomainEventPayload } from "@/server/events/registry";

import { catalogMarkdown, webhookCatalog, WEBHOOK_CATALOG } from "./catalog";
import { INTERNAL_ONLY_EVENTS, WEBHOOK_EVENTS } from "./events";

const SRC = path.resolve(import.meta.dirname, "../..");
const DOCS = path.resolve(SRC, "../../docs");
const MESSAGES = path.resolve(SRC, "../messages");

/** Source that can cause an event, so not the lists that only name it. */
function emitterSources(directory: string): string {
  return readdirSync(directory, { withFileTypes: true })
    .map((item) => {
      const file = path.join(directory, item.name);
      if (item.isDirectory()) return emitterSources(file);
      const listsOnly =
        !/\.tsx?$/.test(item.name) ||
        /\.test\./.test(item.name) ||
        /server\/(webhooks|notify)\/|server\/events\/registry|features\/comms\/|features\/automations\/(schema|catalog)|webhook-ui/.test(file);
      return listsOnly ? "" : readFileSync(file, "utf8");
    })
    .join("\n");
}

describe("webhook event catalogue", () => {
  it("describes exactly the events an endpoint can select", () => {
    expect(Object.keys(WEBHOOK_CATALOG).sort()).toEqual([...WEBHOOK_EVENTS].sort());
    for (const internal of INTERNAL_ONLY_EVENTS) expect(WEBHOOK_EVENTS).not.toContain(internal);
  });

  it("has example data that the payload schema of each event accepts", () => {
    for (const event of WEBHOOK_EVENTS) {
      // What is validated on emission; `eventId` is added for delivery.
      expect(() => assertDomainEventPayload(event, WEBHOOK_CATALOG[event].data)).not.toThrow();
    }
  });

  it("lists no event that nothing in the product emits", () => {
    const sources = emitterSources(SRC);
    const missing = WEBHOOK_EVENTS.filter((event) => {
      // Offers, jobs and interviews build some names from the new status.
      const [entity, action] = event.split(".");
      return !sources.includes(`"${event}"`) && !sources.includes(`\`${entity}.\${`) && !sources.includes(`"${action}"`);
    });
    expect(missing).toEqual([]);
  });

  it("is what the documentation page shows", () => {
    const file = path.join(DOCS, "developers/webhook-events.mdx");
    if (process.env.UPDATE_WEBHOOK_DOCS) writeFileSync(file, catalogMarkdown());
    expect(readFileSync(file, "utf8")).toBe(catalogMarkdown());
  });

  it("has a translated name and description for every event in every language", () => {
    for (const file of readdirSync(MESSAGES).filter((f) => f.endsWith(".json"))) {
      const { labels } = JSON.parse(readFileSync(path.join(MESSAGES, file), "utf8"));
      for (const { name } of webhookCatalog()) {
        const key = name.replace(/[._]([a-z])/g, (_m, letter: string) => letter.toUpperCase());
        expect(labels.webhooks.events[key], `${file} name of ${name}`).toBeTruthy();
        expect(labels.developers.webhooks.eventDescriptions[key], `${file} description of ${name}`).toBeTruthy();
      }
    }
  });
});
