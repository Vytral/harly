import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { loadCatalog, renderCatalog } from "../src/features/automations/catalog/generate";

const catalogDir = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../src/features/automations/catalog",
);
const generatedDir = join(catalogDir, "generated");

async function main() {
  const files = renderCatalog(await loadCatalog([catalogDir]), generatedDir);
  const checkOnly = process.argv.includes("--check");
  mkdirSync(generatedDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const path = join(generatedDir, name);
    if (!checkOnly) writeFileSync(path, content, "utf8");
    else if (!existsSync(path) || readFileSync(path, "utf8") !== content) {
      throw new Error(
        `Automation catalogue is stale (generated/${name}). Run pnpm --filter web generate:automation-capabilities.`,
      );
    }
  }
  console.log(`Automation catalogue ${checkOnly ? "verified" : "generated"}.`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
