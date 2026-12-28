// The image copies .next/standalone as it is, and CI rejects toolchain and
// TypeScript sources in it. Fail here, right after `next build`, instead.
//
// A source file usually lands there when the server only ever reaches it through
// `import()`: Next then traces it as a file to ship. Import it statically.
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// A Workers build is bundled from this output and never copied into an image; it
// traces the Node modules that the Workers variants replace.
if (process.env.HARLY_WORKERS_BUILD === "1") process.exit(0);

const root = path.resolve(process.argv[2] ?? fileURLToPath(new URL("../.next/standalone", import.meta.url)));

function find(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.name.endsWith(".ts") || entry.name === "drizzle-kit" || entry.name === "tsx") return [full];
    return entry.isDirectory() ? find(full) : [];
  });
}

const found = find(root);
if (found.length > 0) {
  console.error(`Toolchain or TypeScript sources in the standalone output:\n${found.map((file) => `  ${path.relative(root, file)}`).join("\n")}`);
  process.exit(1);
}

// The message catalogues are read from disk at runtime (src/i18n/catalogs.ts),
// so a server without them would fail on its first page.
const app = path.join(root, "apps/web");
const missing = readdirSync(fileURLToPath(new URL("../messages", import.meta.url)))
  .filter((file) => file.endsWith(".json") && !file.endsWith(".d.json.ts"))
  .filter((file) => !existsSync(path.join(app, "messages", file)));
if (missing.length > 0) {
  console.error(`Message catalogues missing from the standalone output: ${missing.join(", ")}`);
  process.exit(1);
}
