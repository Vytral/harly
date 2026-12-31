import { writeFileSync } from "node:fs";
import path from "node:path";

import { deriveClientNamespaces } from "../../src/i18n/derive-client-namespaces";

const { namespaces, unscoped, problems } = deriveClientNamespaces();
if (unscoped.length || problems.length) {
  console.error([...unscoped.map((page) => `${page}: no layout above it renders <ClientMessages>`), ...problems].join("\n"));
  process.exit(1);
}
writeFileSync(path.resolve(__dirname, "../../src/i18n/client-namespaces.json"), `${JSON.stringify(namespaces, null, 2)}\n`);
for (const [scope, list] of Object.entries(namespaces)) console.log(scope, list.length);
