import "server-only";

import fs from "node:fs/promises";
import path from "node:path";

import { buildOpenApiDocument } from "./document";

/**
 * The document as published with a release: the release's version, and no
 * address of whoever generated it.
 */
export async function publishedOpenApiDocument(webRoot: string) {
  const { version } = JSON.parse(await fs.readFile(path.join(webRoot, "package.json"), "utf8")) as { version: string };
  const document = buildOpenApiDocument({ serverUrl: "https://{instance}", version });
  return {
    ...document,
    servers: [
      {
        url: "https://{instance}",
        variables: {
          instance: { default: "app.harly.dev", description: "Hostname of your Harly installation" },
        },
      },
    ],
  };
}
