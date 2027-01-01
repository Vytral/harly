import { describe, expect, it } from "vitest";

import { canonicalJson } from "../definition/hash";
import type { WorkflowGraphV2 } from "../definition/schema-v2";
import type { Directory } from "./directory";
import { FORMAT, FORMAT_VERSION, parseAutomationFile } from "./format";
import { incompleteStepIssues } from "./incomplete";
import { ALL_ACTIONS, ALL_TRIGGERS, counterpart, directoryOf, graphWith } from "./round-trip-fixtures";
import { fromPortable, previewRefs, resolveChoices, toPortable } from "./transform";
import type { AutomationFile, Mapping } from "./types";

const home = directoryOf("a");

function fileOf(graph: WorkflowGraphV2, directory: Directory): AutomationFile {
  const portable = toPortable(graph, directory, { offers: true });
  return {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    harlyVersion: "0.7.0",
    name: "Round trip",
    graph: portable.graph,
    requires: [],
    refs: portable.refs,
  };
}

/** Exports, reads the file back and imports it, picking by hand what is never guessed. */
function carry(graph: WorkflowGraphV2, to: Directory) {
  const content = JSON.stringify(fileOf(graph, home));
  // Nothing of the workspace it left is in the file.
  expect(content).not.toMatch(/"a-[a-z-]+"/);
  expect(content).not.toContain("a Ana");
  const file = parseAutomationFile(content);
  const mapping: Mapping = {};
  for (const ref of previewRefs(file.graph, file.refs, to)) {
    if (ref.certain !== null) continue;
    expect(ref.resource, `${ref.label} should match by itself`).toBe("member");
    const source = home.member.find((entry) => entry.kind === ref.role)!;
    mapping[ref.ref] = counterpart(home, to, "member", source.id);
  }
  return fromPortable(file.graph, file.refs, resolveChoices(file.refs, mapping, to));
}

/** The same automation as written for the other workspace. */
const expected = (types: (typeof ALL_ACTIONS), event: string, to: Directory, keep?: (key: string) => boolean) =>
  canonicalJson(graphWith(event, types, to, keep));

/** A deterministic stream, so a failure names a case that can be run again. */
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

describe("export then import", () => {
  it.each(ALL_ACTIONS)("keeps %s in the same and in another workspace", (type) => {
    for (const to of [home, directoryOf("b")]) {
      const out = carry(graphWith("application.stage_changed", [type], home), to);
      expect(canonicalJson(out)).toBe(expected([type], "application.stage_changed", to));
      expect(incompleteStepIssues(out)).toEqual([]);
    }
  });

  it.each(ALL_TRIGGERS)("keeps an automation on %s", (event) => {
    const to = directoryOf("b");
    expect(canonicalJson(carry(graphWith(event, ["add_note"], home), to))).toBe(expected(["add_note"], event, to));
  });

  it("keeps any mix of steps and settings", () => {
    const to = directoryOf("b");
    for (let seed = 1; seed <= 150; seed += 1) {
      const next = random(seed);
      const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
      const types = Array.from({ length: 1 + Math.floor(next() * 4) }, () => pick(ALL_ACTIONS));
      const event = pick(ALL_TRIGGERS);
      const dropped = new Set<string>();
      const coin = random(seed * 7919);
      const seen = new Map<string, boolean>();
      const keep = (key: string) => {
        if (!seen.has(key)) seen.set(key, coin() > 0.4);
        // A frozen template goes with its id or not at all.
        if (key.startsWith("template")) return true;
        return seen.get(key)! && !dropped.has(key);
      };
      const out = carry(graphWith(event, types, home, keep), to);
      expect(canonicalJson(out), `seed ${seed}`).toBe(expected(types, event, to, keep));
    }
  });
});

describe("what cannot travel", () => {
  const to = directoryOf("b");
  const step = (input: Record<string, unknown>, actionType: (typeof ALL_ACTIONS)[number]): WorkflowGraphV2 => {
    const graph = graphWith("application.created", [actionType], home, () => false);
    const node = graph.nodes.find((entry) => entry.id === "step0")!;
    if (node.type === "action") {
      node.input = Object.fromEntries(
        Object.entries(input).map(([key, value]) => [key, { kind: "literal", value: value as string }]),
      );
    }
    return graph;
  };
  const inputOf = (graph: WorkflowGraphV2) => {
    const node = graph.nodes.find((entry) => entry.id === "step0")!;
    return node.type === "action"
      ? Object.fromEntries(Object.entries(node.input).map(([key, binding]) => [key, binding.kind === "literal" ? binding.value : binding]))
      : {};
  };

  it("leaves people, records and addresses out and the step incomplete", () => {
    const out = carry(
      step(
        {
          toEmail: "someone@example.com",
          candidateId: "a-candidate",
          subject: "Call +1 (555) 010-2030",
          body: "Write to hr@example.com",
        },
        "send_email",
      ),
      to,
    );
    expect(inputOf(out)).toEqual({
      toEmail: "[[unmatched:email]]",
      candidateId: "[[unmatched:record]]",
      subject: "Call [[unmatched:phone]]",
      body: "Write to [[unmatched:email]]",
    });
    expect(incompleteStepIssues(out).map((issue) => issue.nodeId)).toEqual(["step0"]);
  });

  it("never carries a credential written into an HTTP step", () => {
    const out = fileOf(
      step(
        {
          url: "https://user:hunter2pass@hooks.slack.com/services/T000/B000/XXXXXXXXXXXXXXXXXXXXXXXX",
          headers: "Authorization: Bearer abcdefgh12345678\nX-Api-Key: plainvalue",
          body: '{"password":"hunter2","token":"sk-abcdefghijklmnop"}',
        },
        "http_request",
      ),
      home,
    );
    const text = JSON.stringify(out);
    for (const secret of ["hunter2", "XXXXXXXX", "abcdefgh12345678", "plainvalue", "sk-abcdef"]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain("hooks.slack.com/services/[[unmatched:credential]]");
  });

  it("leaves offer terms out for someone who does not manage offers", () => {
    const graph = step({ title: "Engineer", salaryAmount: 98765, equity: "1%", notes: "confidential" }, "create_offer");
    const { graph: out, withheldStepIds } = toPortable(graph, home, { offers: false });
    expect(JSON.stringify(out)).not.toMatch(/98765|1%|confidential/);
    expect(withheldStepIds).toEqual(["step0"]);
  });

  it("does not name a record the exporter cannot reach", () => {
    const graph = step({ toStageId: "a-hidden-stage" }, "move_stage");
    const { refs } = toPortable(graph, home, { offers: true });
    expect(refs.filter((ref) => ref.resource === "stage" && !ref.label)).toHaveLength(1);
    expect(JSON.stringify(refs)).not.toContain("hidden");
  });

  it("never matches a stage by a similar name or another kind", () => {
    const content = JSON.stringify(fileOf(step({ toStageId: "a-screen" }, "move_stage"), home));
    const file = parseAutomationFile(content);
    const stageRef = file.refs.find((ref) => ref.resource === "stage" && ref.label === "Phone screen")!;
    const other: Directory = {
      ...to,
      stage: [
        { id: "x1", label: "Phone screen", kind: "interview", job: "Backend Engineer" },
        { id: "x2", label: "phone screen", kind: "screening", job: "Backend Engineer" },
        { id: "x3", label: "Phone screen", kind: "screening", job: "Designer" },
      ],
    };
    expect(previewRefs(file.graph, file.refs, other).find((ref) => ref.ref === stageRef.ref)!.certain).toBeNull();
    const twice: Directory = { ...to, stage: [to.stage[0]!, { ...to.stage[0]!, id: "x4" }] };
    expect(previewRefs(file.graph, file.refs, twice).find((ref) => ref.ref === stageRef.ref)!.certain).toBeNull();
  });

  it("marks what was left unmatched", () => {
    const content = JSON.stringify(fileOf(step({ members: ["a-ana"], title: "Hi", toOwner: false }, "notify_team"), home));
    const file = parseAutomationFile(content);
    const out = fromPortable(file.graph, file.refs, resolveChoices(file.refs, {}, to));
    expect(inputOf(out).members).toEqual(["[[unmatched:member]]"]);
    expect(incompleteStepIssues(out).map((issue) => issue.nodeId)).toContain("step0");
  });
});
