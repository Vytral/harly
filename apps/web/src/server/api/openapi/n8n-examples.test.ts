/**
 * The n8n workflows of the docs, tried without n8n or an account: every request
 * they make is evaluated with made-up data and checked against the API
 * description, and the signature check runs on a signed delivery.
 */
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import Ajv2020 from "ajv/dist/2020";
import { describe, expect, it } from "vitest";

import { signWebhookPayload } from "@harly/api";

import { sampleEnvelope } from "@/server/webhooks/catalog";

import { publishedOpenApiDocument } from "./published";

const WEB = path.resolve(import.meta.dirname, "../../../..");
const page = readFileSync(path.join(WEB, "../docs/integrations/n8n.mdx"), "utf8");

type Node = { name: string; type: string; parameters: Record<string, never> };
type Workflow = { name: string; nodes: Node[]; connections: Record<string, { main: { node: string }[][] }> };
type Pairs = { parameters: { name: string; value: string }[] };

const workflows = [...page.matchAll(/```json\n([\s\S]*?)\n```/g)].map((match) => JSON.parse(match[1]!) as Workflow);
const document = JSON.parse(JSON.stringify(await publishedOpenApiDocument(WEB))) as {
  paths: Record<string, Record<string, Operation>>;
  components: object;
};
type Operation = {
  "x-harly-required-scopes"?: string[];
  parameters: { name: string; in: string; schema: object }[];
  requestBody?: { content: Record<string, { schema: object }> };
};

const ajv = new Ajv2020({ strict: false, validateFormats: false });
ajv.addSchema({ $id: "doc", components: document.components });
const check = (schema: object, value: unknown, what: string) => {
  const validate = ajv.compile(JSON.parse(JSON.stringify(schema).replaceAll('"#/components/', '"doc#/components/')));
  expect(validate(value), `${what}: ${ajv.errorsText(validate.errors)}`).toBe(true);
};

const JOB_ID = "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0003";
const PERSON = { firstName: "Alex", lastName: "Example", email: "alex@example.com", jobId: JOB_ID };
/** What n8n would hand to an expression. */
const scope = ($json: unknown) => ({
  $json,
  $: () => ({ item: { json: PERSON } }),
  $execution: { id: "1" },
  $now: { minus: () => ({ toUTC: () => ({ toISO: () => "2027-03-01T07:00:00.000Z" }) }) },
});

/** `=text {{ expression }} text`, as n8n reads a parameter. */
function evaluate(value: string, $json: unknown): string {
  if (!value.startsWith("=")) return value;
  const names = scope($json);
  return value.slice(1).replace(/\{\{([\s\S]*)\}\}/g, (_, expression: string) =>
    String(new Function(...Object.keys(names), `return (${expression});`)(...Object.values(names))),
  );
}

const requests = workflows.flatMap((workflow) =>
  workflow.nodes
    .filter((node) => node.type === "n8n-nodes-base.httpRequest")
    .map((node) => ({ workflow: workflow.name, name: node.name, parameters: node.parameters as unknown as Record<string, unknown> })),
);

describe("n8n examples in the docs", () => {
  it("are three workflows whose connections lead to their own nodes", () => {
    expect(workflows).toHaveLength(3);
    for (const workflow of workflows) {
      const names = workflow.nodes.map((node) => node.name);
      expect(new Set(names).size, workflow.name).toBe(names.length);
      const targets = Object.values(workflow.connections).flatMap((c) => c.main.flat().map((target) => target.node));
      expect([...Object.keys(workflow.connections), ...targets].filter((name) => !names.includes(name))).toEqual([]);
      // Every node but the first is reached.
      expect(names.slice(1).filter((name) => !targets.includes(name))).toEqual([]);
    }
  });

  it.each(requests)("$workflow: '$name' is a request the API describes", ({ name, parameters }) => {
    const url = new URL(parameters.url as string);
    expect(url.origin).toBe("https://harly.example.com");
    const operation = document.paths[url.pathname]?.[(parameters.method as string).toLowerCase()];
    expect(operation, `${parameters.method} ${url.pathname}`).toBeDefined();
    for (const needed of operation!["x-harly-required-scopes"] ?? []) expect(page).toContain(`\`${needed}\``);
    expect(parameters).toMatchObject({ authentication: "genericCredentialType", genericAuthType: "httpHeaderAuth" });

    for (const query of (parameters.queryParameters as Pairs | undefined)?.parameters ?? []) {
      const described = operation!.parameters.find((p) => p.in === "query" && p.name === query.name);
      expect(described, `${name}: ?${query.name}`).toBeDefined();
      const value = evaluate(query.value, PERSON);
      check(described!.schema, query.name === "limit" ? Number(value) : value, query.name);
    }
    if (parameters.jsonBody) {
      // After a search that found the person, and after creating them.
      for (const before of [{ data: [{ id: JOB_ID }] }, { data: { id: JOB_ID } }]) {
        const body = JSON.parse(evaluate(parameters.jsonBody as string, before));
        check(operation!.requestBody!.content["application/json"]!.schema, body, name);
      }
    }
  });

  it("verifies a delivery signed by Harly and refuses any other", async () => {
    const code = (workflows[0]!.nodes.find((node) => node.name === "Verify signature")!.parameters as unknown as { jsCode: string }).jsCode;
    const AsyncFunction = (async () => {}).constructor as FunctionConstructor;
    const run = async (body: string, header: string) => {
      const fn = new AsyncFunction("require", "$input", code);
      const [result] = (await fn.call(
        { helpers: { getBinaryDataBuffer: async () => Buffer.from(body) } },
        createRequire(import.meta.url),
        { first: () => ({ json: { headers: { "x-harly-signature-256": header } } }) },
      )) as unknown as [{ json: { valid: boolean; delivery: { event: string } | null } }];
      return result.json;
    };
    const secret = "whsec_REPLACE_ME";
    const body = JSON.stringify(sampleEnvelope("application.created"));
    const now = Math.floor(Date.now() / 1000);
    const signed = signWebhookPayload({ secret, body, timestamp: now });

    expect(await run(body, signed)).toMatchObject({ valid: true, delivery: { event: "application.created" } });
    expect(await run(`${body} `, signed)).toEqual({ valid: false, delivery: null });
    expect((await run(body, signWebhookPayload({ secret: "whsec_other", body, timestamp: now }))).valid).toBe(false);
    expect((await run(body, signWebhookPayload({ secret, body, timestamp: now - 3600 }))).valid).toBe(false);
    expect((await run(body, `t=${now},v1=${createHmac("sha256", secret).digest("hex")}`)).valid).toBe(false);
    expect((await run(body, "")).valid).toBe(false);
  });
});
