// Bundles the file reader (src/lib/reader/child.ts) into reader/reader.mjs, one
// file the app can start as a process of its own. See src/lib/reader/run.ts.
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));

await build({
  absWorkingDir: root,
  entryPoints: ["src/lib/reader/child.ts"],
  outfile: "reader/reader.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  tsconfig: "tsconfig.json",
  // The CommonJS libraries in it still call require.
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  logLevel: "warning",
});
