/**
 * The drift check of the public API description. It runs with the unit tests,
 * so CI fails when a route, a scope or a webhook event exists and the published
 * document does not say so. `pnpm generate:openapi` runs it with
 * `UPDATE_OPENAPI=1`, which rewrites the two snapshots; no server is involved.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import Ajv2020 from "ajv/dist/2020";
import { describe, expect, it } from "vitest";

import { API_SCOPES } from "@harly/api";

import { apiContracts } from "@/server/api/contracts/registry";
import { sampleEnvelope } from "@/server/webhooks/catalog";
import { WEBHOOK_EVENTS } from "@/server/webhooks/events";

import { COMPONENTS } from "./components";
import { publishedOpenApiDocument } from "./published";
import { CONDITIONAL_SCOPES, SCOPE_DESCRIPTIONS } from "./scopes";

const WEB = path.resolve(import.meta.dirname, "../../../..");
const API = path.join(WEB, "src/app/api/v1");
const SNAPSHOTS = ["public/openapi.json", "../docs/openapi.json"];
const HINT = "run `pnpm generate:openapi` and commit the result";

/** The document itself, and the signed target of a redirect, which no client calls on its own. */
const UNDESCRIBED = new Set(["/api/v1/openapi.json", "/api/v1/file-downloads"]);
/** Removed in 0.7.0 and kept only to answer 410; documented in the automations page. */
const GONE = ["POST /api/v1/automations", "PATCH /api/v1/automations/{id}", "DELETE /api/v1/automations/{id}"];
/** Scopes that no REST operation asks for. */
const NOT_ASKED = new Set<string>(["webhooks:manage"]);
/** Operations whose scope depends on the stage or decision, asked through the transition actor. */
const TRANSITION_SCOPES: Record<string, string> = {
  moveApplication: "applications:write",
  rejectApplication: "applications:reject",
  hireApplication: "applications:hire",
};

type Route = { path: string; methods: string[]; source: string };

function routes(directory = API, segments: string[] = []): Route[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return routes(file, [...segments, entry.name.replace(/^\[(.+)\]$/, "{$1}")]);
    if (entry.name !== "route.ts") return [];
    const source = readFileSync(file, "utf8");
    const methods = [...source.matchAll(/^export (?:const|async function) (GET|POST|PUT|PATCH|DELETE)\b/gm)].map((m) => m[1]!);
    return [{ path: ["/api/v1", ...segments].join("/"), methods, source }];
  });
}

const operation = (method: string, route: string) => `${method} ${route}`;
const scopesOf = (operationId: string) => [
  ...(apiContracts.find((c) => c.operationId === operationId)?.auth?.scopes ?? []),
  ...(CONDITIONAL_SCOPES[operationId]?.map((entry) => entry.scope) ?? []),
];

const document = await publishedOpenApiDocument(WEB);
if (process.env.UPDATE_OPENAPI) {
  for (const file of SNAPSHOTS) writeFileSync(path.join(WEB, file), `${JSON.stringify(document, null, 2)}\n`);
}

describe("public API description", () => {
  it("describes every route and method, and nothing that is not there", () => {
    const implemented = routes()
      .filter((route) => !UNDESCRIBED.has(route.path))
      .flatMap((route) => route.methods.map((method) => operation(method, route.path)))
      .filter((name) => !GONE.includes(name));
    const described = apiContracts.map((contract) => operation(contract.method, contract.path));
    expect(implemented.length).toBeGreaterThan(100);
    expect(implemented.filter((name) => !described.includes(name)), "routes without a contract").toEqual([]);
    expect(described.filter((name) => !implemented.includes(name)), "contracts without a route").toEqual([]);
  });

  it("keeps the removed operations answering that they are gone", () => {
    for (const name of GONE) {
      const [method, route] = name.split(" ");
      const source = routes().find((entry) => entry.path === route)!.source;
      expect(source, name).toMatch(new RegExp(`export const ${method} = (gone\\b|withApi\\(async \\(\\) => apiError\\("gone")`));
    }
  });

  it("names every scope a route asks for on its operation", () => {
    const missing: string[] = [];
    for (const route of routes()) {
      const asked = [...route.source.matchAll(/(?:requireScope|hasApiScope)\([^,()]+,\s*"([a-z_]+:[a-z_]+)"/g)].map((m) => m[1]!);
      const operations = apiContracts.filter((c) => c.path === route.path);
      for (const scope of asked) {
        // `hasApiScope` in the scheduling helper only decides what an answer includes.
        if (!operations.some((c) => scopesOf(c.operationId).includes(scope as never))) missing.push(`${route.path}: ${scope}`);
      }
    }
    expect(missing, "add it to the contract or to CONDITIONAL_SCOPES").toEqual([]);
    for (const [operationId, scope] of Object.entries(TRANSITION_SCOPES)) {
      expect(scopesOf(operationId), operationId).toContain(scope);
    }
    for (const operationId of Object.keys(CONDITIONAL_SCOPES)) {
      expect(apiContracts.map((c) => c.operationId)).toContain(operationId);
    }
  });

  it("describes every scope a key can hold, and each one opens something", () => {
    const used = new Set<string>(apiContracts.flatMap((c) => scopesOf(c.operationId)));
    expect(Object.keys(SCOPE_DESCRIPTIONS).sort()).toEqual([...API_SCOPES].sort());
    for (const text of Object.values(SCOPE_DESCRIPTIONS)) expect(text.length).toBeGreaterThan(10);
    expect(API_SCOPES.filter((scope) => !used.has(scope) && !NOT_ASKED.has(scope))).toEqual([]);
    expect(document.components["x-harly-scope-descriptions"].map((entry) => entry.scope)).toEqual([...API_SCOPES]);
  });

  it("describes every webhook event with a schema its example satisfies", () => {
    expect(Object.keys(document.webhooks).sort()).toEqual([...WEBHOOK_EVENTS].sort());
    const ajv = new Ajv2020({ strict: false, validateFormats: false });
    ajv.addSchema({ $id: "doc", components: document.components });
    for (const event of WEBHOOK_EVENTS) {
      const schema = (document.webhooks[event] as never as { post: { requestBody: { content: Record<string, { schema: unknown }> } } })
        .post.requestBody.content["application/json"]!.schema;
      const validate = ajv.compile(JSON.parse(JSON.stringify(schema).replaceAll('"#/components/', '"doc#/components/')));
      expect(validate(sampleEnvelope(event)), `${event}: ${ajv.errorsText(validate.errors)}`).toBe(true);
      // The schema tells events apart.
      expect(validate({ ...sampleEnvelope(event), event: "something.else" })).toBe(false);
    }
  });

  it("uses every named schema, and repeats none of them inline", () => {
    const text = JSON.stringify(document.paths) + JSON.stringify(document.components.schemas);
    const unused = Object.keys(COMPONENTS).filter((name) => !text.includes(`"#/components/schemas/${name}"`));
    expect(unused).toEqual([]);
    for (const [name, schema] of Object.entries(document.components.schemas)) {
      if (name !== "WebhookEnvelope") expect(JSON.stringify(document.paths)).not.toContain(JSON.stringify(schema));
    }
  });

  it.each(SNAPSHOTS)("is what %s publishes", (file) => {
    expect(JSON.parse(readFileSync(path.join(WEB, file), "utf8")), HINT).toEqual(JSON.parse(JSON.stringify(document)));
  });
});
