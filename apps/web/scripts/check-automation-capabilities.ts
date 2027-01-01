import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { loadCatalog, type LoadedCatalog } from "../src/features/automations/catalog/generate";
import { toManifest } from "../src/features/automations/catalog/derive";

// Resolved from the script location, not process.cwd(), so the check works
// from any working directory (local pnpm, CI job, editor task).
const scriptDir = dirname(fileURLToPath(import.meta.url));
const webDir = resolve(scriptDir, "..");
const repoDir = resolve(webDir, "..");
const outputPath = resolve(
  repoDir,
  "docs/product/automation-capability-matrix.generated.mdx",
);
const toolsPath = resolve(webDir, "src/lib/ai/agent/tools.ts");
const routingPath = resolve(webDir, "src/lib/ai/agent/tool-routing.ts");
const aiFeaturesPath = resolve(repoDir, "docs/product/ai-features.mdx");

const LOCALES = ["en", "es", "de", "fr", "nl-NL", "pt-BR"];

const camelCase = (value: string) =>
  value.replace(/[._-]([a-z0-9])/g, (_, char: string) => char.toUpperCase());

/** Message keys under `labels.automations` that an entry's builder UI reads. */
function messageKeys(catalog: LoadedCatalog): string[] {
  const triggers = catalog.triggers.flatMap(({ id }) =>
    ["label", "blurb", "phrase"].map((key) => `catalog.triggers.${camelCase(id)}.${key}`),
  );
  const actions = catalog.actions.flatMap(({ id, definition }) => {
    const base = `catalog.actions.${camelCase(id)}`;
    const fields = definition.ui.config.flatMap((field) => [
      `${base}.fields.${field.key}`,
      ...(field.placeholder === true ? [`${base}.placeholders.${field.key}`] : []),
      ...(field.options ?? [])
        .filter((option) => !option.literal)
        .map((option) => `${base}.options.${field.key}.${option.value}`),
    ]);
    const outputs = definition.ui.bindings?.map((binding) => binding.labelKey) ?? [];
    return [`${base}.label`, `${base}.blurb`, ...fields, ...outputs];
  });
  const groups = catalog.actions.map(
    ({ definition }) => `catalog.groups.${definition.ui.group.toLowerCase()}`,
  );
  const fields = catalog.fields.flatMap(({ id, definition }) =>
    definition.bindOnly ? [] : [`catalog.fields.${camelCase(id)}`],
  );
  return [...new Set([...triggers, ...actions, ...groups, ...fields])];
}

function checkMessages(catalog: LoadedCatalog) {
  const keys = messageKeys(catalog);
  for (const locale of LOCALES) {
    const messages = JSON.parse(readFileSync(resolve(webDir, `messages/${locale}.json`), "utf8"));
    const missing = keys.filter((key) => {
      let node: unknown = messages.labels?.automations;
      for (const part of key.split(".")) node = (node as Record<string, unknown> | undefined)?.[part];
      return typeof node !== "string";
    });
    if (missing.length > 0) {
      throw new Error(`messages/${locale}.json lacks labels.automations: ${missing.join(", ")}`);
    }
  }
}

function generateMatrix(catalog: LoadedCatalog): string {
  checkMessages(catalog);
  const executable = catalog.actions.flatMap(({ definition }) =>
    "reserved" in definition ? [] : [definition],
  );
  const v2 = executable
    .map((entry) => toManifest(entry))
    .sort((a, b) => `${a.type}:${a.version}`.localeCompare(`${b.type}:${b.version}`));
  if (v2.length === 0) {
    throw new Error("No automation actions found; refusing vacuous check.");
  }
  const badFixtures = executable.filter(
    (entry) => !entry.output.safeParse(entry.simulation.fixture).success,
  );
  if (badFixtures.length > 0) {
    throw new Error(
      `Simulation fixtures do not match the output contract: ${badFixtures.map((entry) => entry.id).join(", ")}`,
    );
  }

  // Every V2 manifest must carry a real contract, not just names: inputs with
  // types, outputs with paths, simulation evidence, and at least one example.
  // This is what lets Harly describe inputs/outputs without inventing them.
  const thinManifests = v2.filter(
    (manifest) =>
      manifest.inputs.length === 0 ||
      manifest.outputs.length === 0 ||
      manifest.simulation.scenarios.length === 0 ||
      manifest.examples.length === 0 ||
      manifest.inputs.some((field) => !field.type) ||
      manifest.outputs.some((field) => !field.path || !field.type),
  );
  if (thinManifests.length > 0) {
    throw new Error(
      `Manifest contracts incomplete (need inputs/outputs/simulation/examples): ${thinManifests
        .map((manifest) => `${manifest.type}@${manifest.version}`)
        .join(", ")}`,
    );
  }

  // The automation tool surface (model-facing tools + routing group) must
  // mention the durable/subgraph operations; otherwise a manifest claims a
  // capability the agent can never invoke.
  const requiredAgentTools = [
    "listAutomationTools",
    "getAutomationContext",
    "getAutomationSubgraph",
    "resolveAutomationResources",
    "prepareAutomationPlan",
    "prepareAutomationPatch",
    "rebaseAutomationPatch",
    "simulateAutomationProposal",
    "queueAutomationSimulation",
    "getAutomationJob",
    "diagnoseWorkflowRun",
    "prepareAutomationRepair",
    "applyAutomationProposal",
  ];
  const toolsSource = readFileSync(toolsPath, "utf8");
  const routingSource = readFileSync(routingPath, "utf8");
  const missingAgentTools = requiredAgentTools.filter(
    (name) => !toolsSource.includes(name) || !routingSource.includes(`"${name}"`),
  );
  if (missingAgentTools.length > 0) {
    throw new Error(
      `Automation agent surface incomplete (tools.ts + tool-routing.ts must list): ${missingAgentTools.join(", ")}`,
    );
  }

  // The generated matrix must stay linked from the user-facing docs, or it
  // rots unread.
  const aiFeatures = readFileSync(aiFeaturesPath, "utf8");
  if (!aiFeatures.includes("automation-capability-matrix.generated")) {
    throw new Error(
      `ai-features.mdx no longer links the generated capability matrix; restore the link instead of orphaning the artifact.`,
    );
  }

  const rows = v2
    .map(
      (manifest) =>
        `| \`${manifest.type}@${manifest.version}\` | ${manifest.label} | ${manifest.effect} | ${manifest.requiredPermissions.join(", ") || "—"} | ${manifest.integrationRequirements.join(", ") || "—"} | ${manifest.simulation.mode} | ${manifest.simulation.scenarios.join(", ")} |`,
    )
    .join("\n");
  const triggerRows = catalog.triggers
    .map(({ definition }) => `| \`${definition.id}\` | ${definition.provides.join(", ") || "—"} |`)
    .join("\n");
  const fieldRows = catalog.fields
    .map(({ id, definition }) => {
      // Which triggers can ever give the field a value.
      const needs = definition.requires;
      const supplied = definition.triggers
        ? definition.triggers.map((trigger) => `\`${trigger}\``).join(", ")
        : needs
          ? `triggers with ${needs === "job" ? "a job or an application" : needs === "candidate" ? "a candidate or an application" : `an ${needs}`}`
          : "";
      const operators = definition.bindOnly
        ? "binding only"
        : definition.operators.join(", ");
      return `| \`${id}\` | ${definition.type} | ${operators} | ${definition.options ?? "—"} | ${supplied || "—"} | \`${definition.example.op} ${JSON.stringify(definition.example.value)}\` |`;
    })
    .join("\n");
  return `---
title: "Automation capability matrix"
description: "Generated parity matrix for Harly AI automation tools."
---

{/* This file is generated by apps/web/scripts/check-automation-capabilities.ts. Do not edit manually. */}

This matrix is generated from the automation catalogue (one file per action,
trigger and condition field) and checked in CI. It is intentionally boring: if a tool is
not present here, Harly AI must not claim it can build or run that capability.

| Tool | Label | Effect | Permissions | Integrations | Simulation | Scenarios |
| --- | --- | --- | --- | --- | --- | --- |
${rows}

## Triggers

| Trigger | Records it guarantees |
| --- | --- |
${triggerRows}

## Condition fields

| Field | Type | Operators | Value picker | Supplied by | Example |
| --- | --- | --- | --- | --- | --- |
${fieldRows}

## Contract checks

- Every action, trigger and field comes from one catalogue file; generated code is current.
- Every entry has its labels in all six interface languages.
- Every simulation fixture matches the action's output contract.
- Every row has explicit permissions, integration requirements, and simulation evidence.
- Every V2 manifest carries typed inputs, output paths, simulation scenarios, and examples.
- The automation agent surface (tools + routing) exposes the durable/subgraph operations.
- This matrix stays linked from ai-features.mdx.
- Generated output must match the checked-in artifact in CI.
`;
}

async function main() {
  const catalog = await loadCatalog([resolve(webDir, "src/features/automations/catalog")]);
  const generated = generateMatrix(catalog);
  const checkOnly = process.argv.includes("--check");
  if (checkOnly) {
    if (!existsSync(outputPath) || readFileSync(outputPath, "utf8") !== generated) {
      throw new Error(
        "Automation capability matrix is stale. Run pnpm --filter web generate:automation-capabilities.",
      );
    }
  } else {
    writeFileSync(outputPath, generated, "utf8");
  }

  console.log(`Automation capability matrix ${checkOnly ? "verified" : "generated"}.`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
