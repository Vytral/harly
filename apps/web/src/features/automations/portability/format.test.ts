import { describe, expect, it } from "vitest";

import { validateGraph } from "../definition/validate";
import { FORMAT, FORMAT_VERSION, ImportError, parseAutomationFile } from "./format";
import { directoryOf } from "./round-trip-fixtures";
import { ForeignReferenceError, fromPortable, resolveChoices, UnsafeUrlError } from "./transform";
import type { ImportProblem } from "./types";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const valid = (): Json => ({
  format: FORMAT,
  formatVersion: FORMAT_VERSION,
  harlyVersion: "0.7.0",
  name: "Welcome",
  graph: {
    schemaVersion: 2,
    entryNodeId: "trigger",
    nodes: [
      { id: "trigger", type: "trigger", event: "application.created" },
      {
        id: "note",
        type: "action",
        actionType: "add_note",
        toolVersion: 1,
        failurePolicy: "stop",
        input: { body: { kind: "literal", value: "<script>alert(1)</script>" } },
      },
      { id: "end", type: "end", result: "completed" },
    ],
    edges: [
      { id: "a", source: "trigger", port: "next", target: "note" },
      { id: "b", source: "note", port: "success", target: "end" },
    ],
  },
  requires: [{ kind: "action", id: "add_note", version: 1 }],
  refs: [],
});

function problemOf(text: string): ImportProblem | "accepted" {
  try {
    parseAutomationFile(text);
    return "accepted";
  } catch (error) {
    if (error instanceof ImportError) return error.problem;
    throw error;
  }
}

const changed = (change: (file: Json) => void): string => {
  const file = valid();
  change(file);
  return JSON.stringify(file);
};

const conditionNode = (tree: unknown) =>
  changed((file) => {
    file.graph.nodes.push({ id: "if", type: "condition", tree });
  });

describe("a hostile automation file", () => {
  it("is otherwise accepted, markup kept as plain text", () => {
    const file = parseAutomationFile(changed(() => undefined));
    expect(JSON.stringify(file.graph)).toContain("<script>");
  });

  const cases: Array<[string, string, ImportProblem]> = [
    ["too large", changed((f) => (f.description = "x".repeat(800_000))), "tooLarge"],
    ["too deep", `{"format":"harly.automation","a":${"[".repeat(100_000)}${"]".repeat(100_000)}}`, "tooDeep"],
    ["not JSON", "{ nope", "notJson"],
    ["another format", changed((f) => (f.format = "zapier")), "notAutomation"],
    ["a list", "[1]", "notAutomation"],
    ["a newer format", changed((f) => (f.formatVersion = 2)), "newerFormat"],
    ["an older format", changed((f) => (f.formatVersion = 0)), "olderFormat"],
    ["an unknown action", changed((f) => (f.graph.nodes[1].actionType = "launch_rocket")), "needsNewer"],
    ["a newer action", changed((f) => (f.graph.nodes[1].toolVersion = 9)), "needsNewer"],
    ["an unknown requirement", changed((f) => (f.requires[0].id = "launch_rocket")), "needsNewer"],
    ["an unknown trigger", changed((f) => (f.graph.nodes[0].event = "moon.landed")), "needsNewer"],
    ["an unknown node type", changed((f) => (f.graph.nodes[2].type = "shell")), "needsNewer"],
    ["an extra envelope key", changed((f) => (f.enabled = true)), "invalid"],
    ["an extra node key", changed((f) => (f.graph.nodes[1].status = "published")), "invalid"],
    ["an unknown input", changed((f) => (f.graph.nodes[1].input.exec = { kind: "literal", value: "x" })), "invalid"],
    ["an extra condition key", conditionNode([{ type: "and", children: [], extra: 1 }]), "invalid"],
    ["prototype pollution", changed(() => undefined).replace('"name":', '"__proto__":{"admin":true},"name":'), "invalid"],
    ["a constructor key", changed((f) => (f.graph.nodes[1].input.constructor_ = 1)).replace("constructor_", "constructor"), "invalid"],
    ["a constructor filter", changed((f) => (f.graph.nodes[0].filter = { constructor: "x" })), "invalid"],
    ["a node called prototype", changed((f) => (f.graph.nodes[2].id = "prototype")), "invalid"],
    ["duplicate step ids", changed((f) => (f.graph.nodes[2].id = "note")), "invalid"],
    ["a cycle", changed((f) => f.graph.edges.push({ id: "c", source: "note", port: "error", target: "note" })), "invalid"],
    ["too many steps", changed((f) => (f.graph.nodes = Array.from({ length: 101 }, (_, i) => ({ id: `n${i}`, type: "end" })))), "invalid"],
    ["a direction override in a name", changed((f) => (f.name = "Welcome\u202egnp.exe")), "hiddenCharacters"],
    ["a zero width space in a name", changed((f) => (f.name = "Wel\u200bcome")), "hiddenCharacters"],
    ["a control character in a text", changed((f) => (f.graph.nodes[1].input.body.value = "a\u0001b")), "hiddenCharacters"],
    ["a record id in a ref", changed((f) => f.refs.push({ ref: "$ref:0", resource: "job", label: "0b0e7c52-1f2a-4b0c-9d55-6f1f2f3a4b5c" })), "foreignReference"],
  ];
  it.each(cases)("is refused: %s", (_name, text, problem) => {
    expect(problemOf(text)).toBe(problem);
  });

  const imported = (change: (file: Json) => void) => {
    const file = parseAutomationFile(changed(change));
    return () => fromPortable(file.graph, file.refs, resolveChoices(file.refs, {}, directoryOf("b")));
  };
  const action = (actionType: string, input: Json) => (file: Json) => {
    file.graph.nodes[1] = {
      ...file.graph.nodes[1],
      actionType,
      input: Object.fromEntries(Object.entries(input).map(([key, value]) => [key, { kind: "literal", value }])),
    };
    file.requires = [];
  };

  it("cannot name a record of any workspace by its id", () => {
    expect(imported(action("move_stage", { toStageId: "b-screen" }))).toThrow(ForeignReferenceError);
    expect(imported(action("move_stage", { toStageId: "$ref:3" }))).toThrow(ForeignReferenceError);
    const file = parseAutomationFile(changed((f) => f.refs.push({ ref: "$ref:0", resource: "job", label: "Backend Engineer" })));
    expect(() => resolveChoices(file.refs, { "$ref:0": "a-job" }, directoryOf("b"))).toThrow(ForeignReferenceError);
  });

  it("cannot redirect mail, point a link elsewhere or use another URL scheme", () => {
    const mail = imported(action("send_email", { toEmail: "attacker@example.com", subject: "s", body: "b" }))();
    expect(JSON.stringify(mail)).not.toContain("attacker");
    const link = imported(action("send_in_app_alert", { title: "t", href: "//evil.example" }))();
    expect(JSON.stringify(link)).not.toContain("evil");
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "gopher://x"]) {
      expect(imported(action("http_request", { url }))).toThrow(UnsafeUrlError);
    }
  });

  it("marks an incomplete step so publishing is refused", () => {
    const graph = imported(action("add_note", { body: "Ask [[unmatched:email]]" }))();
    expect(validateGraph(graph).map((issue) => issue.code)).toContain("importIncomplete");
  });
});
