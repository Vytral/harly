import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { CONDITION_FIELD_GUIDE, deadFieldReplacement, fieldRef, isDeadField } from "../condition-fields";
import { getAutomationTool, registeredActionTypes } from "../registry";
import type { ActionDefinition } from "./define";
import { toClientAction, toDescriptor, toManifest } from "./derive";
import { loadCatalog, renderCatalog } from "./generate";
import { LEGACY_ORDER } from "./legacy-order";

const catalogDir = resolve(__dirname);
const generatedDir = join(catalogDir, "generated");
const read = (name: string) => readFileSync(join(generatedDir, name), "utf8");

describe("automation catalogue", () => {
  it("has generated files that match the entry files", async () => {
    const files = renderCatalog(await loadCatalog([catalogDir]), generatedDir);
    for (const [name, content] of Object.entries(files)) expect(read(name), name).toBe(content);
  });

  it("takes a new entry from one file, after the existing ones", async () => {
    const catalog = await loadCatalog([catalogDir, join(catalogDir, "__fixtures__")]);
    const files = renderCatalog(catalog, generatedDir);

    expect(files["ids.ts"]).toMatch(/"ai_decide",[^\]]*"test_ping"/);
    expect(files["ids.ts"]).toMatch(/"webhook.received",[^\]]*"test.pinged"/);
    expect(files["client.ts"]).toContain('"sim-ping-1"');
    expect(files["client.ts"]).toContain('"test.pinged"');
    expect(files["manifests.ts"]).toContain('"Test entry."');
    expect(files["index.ts"]).toContain('from "../__fixtures__/actions/test_ping"');

    const entry = catalog.actions.find(({ id }) => id === "test_ping")!.definition as ActionDefinition;
    const tool = toDescriptor(entry);
    expect(tool).toMatchObject({ type: "test_ping", targetPolicy: "trigger", requiresPermission: "collab:write" });
    expect(tool.outputSchema.safeParse(toClientAction(entry).fixture).success).toBe(true);
    expect(toManifest(entry).requiredPermissions).toEqual(["collab:write"]);
  });

  it("ships the client data without any runtime import", () => {
    for (const name of ["ids.ts", "client.ts", "manifests.ts"]) {
      expect(read(name).match(/^import (?!type ).*$/gm), name).toBeNull();
    }
  });
});

describe("candidateVisible", () => {
  const visible = (type: Parameters<typeof getAutomationTool>[0], input: unknown, candidateEmail: string | null) => {
    const declared = getAutomationTool(type, 1)!.candidateVisible;
    return typeof declared === "function" ? declared(input, { candidateEmail }) : declared;
  };

  it("is declared by every registered action", () => {
    for (const type of registeredActionTypes()) {
      expect(["boolean", "function"], type).toContain(typeof getAutomationTool(type, 1)!.candidateVisible);
    }
  });

  it("lists what the held-rejection guard defers", () => {
    const existing = registeredActionTypes().filter((type) =>
      (LEGACY_ORDER.manifests as readonly string[]).includes(type),
    );
    const always = existing.filter((type) => getAutomationTool(type, 1)!.candidateVisible === true);
    expect(always).toEqual([
      "move_stage",
      "set_status",
      "erase_candidate_data",
      "request_documents",
      "send_document_for_signature",
      "schedule_interview",
      "reschedule_interview",
      "cancel_interview",
      "send_offer",
      "http_request",
    ]);
    const byRecipient = existing.filter(
      (type) => typeof getAutomationTool(type, 1)!.candidateVisible === "function",
    );
    expect(byRecipient).toEqual(["send_email", "send_booking_link"]);
  });

  it.each(["send_email", "send_booking_link"] as const)("follows the recipient of %s", (type) => {
    const candidate = "cand@example.test";
    expect(visible(type, {}, candidate)).toBe(true);
    expect(visible(type, { toEmail: " CAND@example.test " }, candidate)).toBe(true);
    expect(visible(type, { toEmail: "manager@example.test" }, candidate)).toBe(false);
    // No candidate: a fixed recipient cannot be one, the default recipient would be.
    expect(visible(type, { toEmail: "manager@example.test" }, null)).toBe(false);
    expect(visible(type, {}, null)).toBe(true);
  });
});

describe("condition fields", () => {
  const ids = async () => (await loadCatalog([catalogDir])).fields.map(({ id }) => id);

  it("has an entry for every field offered to AI and MCP clients, and every replacement", async () => {
    const fields = await ids();
    for (const { field } of CONDITION_FIELD_GUIDE) expect(fields).toContain(field);
    for (const id of fields) {
      const replacement = deadFieldReplacement(fieldRef(id));
      if (replacement) expect(fields).toContain(replacement);
    }
  });

  it("offers no dead field, except the event value that can still be bound", async () => {
    const dead = (await ids()).filter((id) => isDeadField(fieldRef(id)));
    expect(dead).toEqual(["trigger.interview.id"]);
  });
});
