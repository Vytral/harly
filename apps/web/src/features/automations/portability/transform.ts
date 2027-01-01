/** Turns a graph into what a file can carry and back. No database, no session. */
import type { WorkflowGraphV2 } from "../definition/schema-v2";
import type { Directory, Entry } from "./directory";
import { isUnmatched, unmatched, UNMATCHED } from "./incomplete";
import type { Resource } from "./rules";
import { cleanName, scrubBody, scrubDeep, scrubHeaders, scrubText, scrubUrl } from "./scrub";
import type { FileRef, Mapping, PreviewRef } from "./types";
import { walkGraph } from "./walk";

export class ForeignReferenceError extends Error {}
export class UnsafeUrlError extends Error {}

const SECRET_USE = /\{\{\s*secrets\.([A-Za-z][A-Za-z0-9_-]{0,127})\s*\}\}/g;
const REF = /^\$ref:(\d{1,4})$/;

const each = (value: unknown, one: (item: unknown) => unknown): unknown =>
  Array.isArray(value) ? value.map(one) : one(value);

/** Empty settings mean "not set" and stay as they are. */
const unset = (value: unknown) => value === "" || value === null || value === undefined;

const offerTerm = () => unmatched("offerTerm");

export type ExportViewer = {
  offers: boolean;
  /** True when a text repeats a private criterion the viewer may not read. */
  hidden?: (text: string) => boolean;
};

export function toPortable(
  graph: WorkflowGraphV2,
  directory: Directory,
  viewer: ExportViewer,
): { graph: WorkflowGraphV2; refs: FileRef[]; withheldStepIds: string[] } {
  const refs: FileRef[] = [];
  const known = new Map<string, string>();
  const withheld = new Set<string>();

  const describe = (resource: Resource, id: string, fallback?: string): string => {
    const key = `${resource}\n${id}`;
    const existing = known.get(key);
    if (existing) return existing;
    const ref = `$ref:${refs.length}`;
    const entry = directory[resource].find((item) => item.id === id);
    const label = entry?.label ?? fallback;
    const described: FileRef = { ref, resource };
    if (resource === "member") {
      if (entry?.kind) described.role = entry.kind;
    } else if (resource === "secret") {
      described.label = id;
    } else {
      if (label) described.label = cleanName(scrubText(label)).slice(0, 300);
      if (entry?.kind) described.stageKind = entry.kind;
      if (entry?.job) described.job = cleanName(scrubText(entry.job)).slice(0, 300);
      if (resource === "rejectionReason") described.code = id;
    }
    refs.push(described);
    known.set(key, ref);
    return ref;
  };

  const out = walkGraph(graph, (value, { nodeId, key, rule }) => {
    const text = (input: string) => (viewer.hidden?.(input) ? unmatched("privateText") : scrubText(input));
    if (key === "name" && typeof value === "string") return cleanName(text(value)).slice(0, 120);
    const next = ((): unknown => {
      if (rule === "keep") return value;
      if (typeof rule === "object") {
        return each(value, (id) =>
          unset(id) || isUnmatched(id) ? id : describe(rule.ref, String(id)),
        );
      }
      if (unset(value)) return value;
      switch (rule) {
        case "text":
          return scrubDeep(value, text);
        case "email":
          return typeof value === "string" && value.includes("{{") ? scrubText(value) : unmatched("email");
        case "recipients":
          return unmatched("recipient");
        case "record":
          return unmatched("record");
        case "person":
          return unmatched("person");
        case "offerTerm":
          return viewer.offers ? scrubDeep(value, text) : offerTerm();
        case "url":
          return typeof value === "string" ? scrubUrl(value) : unmatched("url");
        case "headers":
          return scrubHeaders(scrubDeep(value, (input) => (viewer.hidden?.(input) ? unmatched("privateText") : input)));
        case "body":
          return typeof value === "string" ? scrubBody(value) : scrubDeep(value, text);
        case "path":
          return typeof value === "string" && !/[0-9a-f]{8}-[0-9a-f]{4}-/i.test(value)
            ? scrubText(value)
            : unmatched("record");
        case "secretNames":
          return each(value, (name) => (isUnmatched(name) ? name : describe("secret", String(name))));
        case "templateSnapshot": {
          const snapshot = value as { id?: unknown; name?: unknown };
          return typeof snapshot.id === "string"
            ? describe("documentTemplate", snapshot.id, typeof snapshot.name === "string" ? snapshot.name : undefined)
            : unmatched("documentTemplate");
        }
        case "attachments":
          return Array.isArray(value)
            ? value.map((item) => {
                const id = (item as { documentId?: unknown }).documentId;
                return typeof id === "string" && !isUnmatched(id) ? describe("document", id) : unmatched("document");
              })
            : [];
      }
    })();
    // A secret named only inside a header or body still has to be matched.
    if (rule === "headers" || rule === "body") {
      for (const match of JSON.stringify(value).matchAll(SECRET_USE)) describe("secret", match[1]!);
    }
    if (JSON.stringify(next)?.includes(UNMATCHED)) withheld.add(nodeId);
    return next;
  });

  return { graph: out, refs, withheldStepIds: [...withheld] };
}

const same = (a: string | undefined | null, b: string | undefined | null) =>
  (a ?? "").normalize("NFC") === (b ?? "").normalize("NFC");

/**
 * The one record that means exactly what the file says, if there is exactly one.
 * Nothing similar counts, people are never guessed, and a stage must also be of
 * the same kind.
 */
export function certainMatch(ref: FileRef, entries: readonly Entry[]): string | null {
  if (ref.resource === "member" || !ref.label) return null;
  const found = entries.filter((entry) => {
    if (!same(cleanName(scrubText(entry.label)), ref.label)) return false;
    if (ref.resource === "stage") {
      return entry.kind === ref.stageKind && same(entry.job && cleanName(scrubText(entry.job)), ref.job);
    }
    if (ref.resource === "stageName") return Boolean(ref.stageKind) && entry.kind === ref.stageKind;
    if (ref.resource === "rejectionReason") return entry.id === ref.code;
    return true;
  });
  return found.length === 1 ? found[0]!.id : null;
}

/** Each ref with what could stand for it here, likeliest kind first. */
export function previewRefs(graph: WorkflowGraphV2, refs: FileRef[], directory: Directory): PreviewRef[] {
  const uses = new Map<string, Set<string>>();
  walkGraph(graph, (value, { nodeId }) => {
    for (const match of JSON.stringify(value)?.matchAll(/\$ref:\d+/g) ?? []) {
      uses.set(match[0], (uses.get(match[0]) ?? new Set()).add(nodeId));
    }
    return value;
  });
  return refs.map((ref) => {
    const entries = directory[ref.resource];
    const rank = (entry: Entry) => (ref.stageKind && entry.kind === ref.stageKind ? 0 : 1);
    return {
      ...ref,
      stepIds: [...(uses.get(ref.ref) ?? [])],
      certain: certainMatch(ref, entries),
      options: [...entries]
        .sort((a, b) => rank(a) - rank(b))
        .map((entry) => ({
          id: entry.id,
          label: entry.label,
          ...(entry.job ? { hint: entry.job } : {}),
          ...(entry.kind ? { kind: entry.kind } : {}),
        })),
    };
  });
}

/**
 * The choice for every ref: what the person picked, or else the certain match.
 * A pick that is not one of this workspace's records is refused.
 */
export function resolveChoices(refs: FileRef[], mapping: Mapping, directory: Directory): Map<string, Entry | null> {
  return new Map(
    refs.map((ref) => {
      const chosen = Object.hasOwn(mapping, ref.ref) ? mapping[ref.ref] : certainMatch(ref, directory[ref.resource]);
      if (chosen === null || chosen === undefined) return [ref.ref, null];
      const entry = directory[ref.resource].find((item) => item.id === chosen);
      if (!entry) throw new ForeignReferenceError(ref.ref);
      return [ref.ref, entry];
    }),
  );
}

export function fromPortable(
  graph: WorkflowGraphV2,
  refs: FileRef[],
  choices: ReadonlyMap<string, Entry | null>,
): WorkflowGraphV2 {
  const byRef = new Map(refs.map((ref) => [ref.ref, ref]));
  const secretNames = new Map(
    refs.filter((ref) => ref.resource === "secret").map((ref) => [ref.label, choices.get(ref.ref)?.id]),
  );
  const missingSecret = new Set<string>();

  /** The record a `$ref` stands for. Anything else in a ref field is refused. */
  const lookup = (value: unknown, resource: Resource): Entry | null => {
    const described = typeof value === "string" && REF.test(value) ? byRef.get(value) : undefined;
    if (described?.resource !== resource) throw new ForeignReferenceError(String(value).slice(0, 80));
    return choices.get(described.ref) ?? null;
  };

  const out = walkGraph(graph, (value, { nodeId, rule }) => {
    if (rule === "keep" || rule === "text" || rule === "offerTerm") return value;
    if (typeof rule === "object") {
      return each(value, (item) =>
        unset(item) || isUnmatched(item) ? item : (lookup(item, rule.ref)?.id ?? unmatched(rule.ref)),
      );
    }
    if (unset(value) || (typeof value === "string" && value.startsWith(UNMATCHED))) return value;
    const renameSecrets = (input: string) =>
      input.replace(SECRET_USE, (all, name: string) => {
        const chosen = secretNames.get(name);
        if (chosen) return `{{secrets.${chosen}}}`;
        missingSecret.add(nodeId);
        return all;
      });
    switch (rule) {
      // A file can be written by hand: what an export never carries is not taken from one.
      case "email":
        return typeof value === "string" && value.includes("{{") ? value : unmatched("email");
      case "recipients":
        return unmatched("recipient");
      case "record":
        return unmatched("record");
      case "person":
        return unmatched("person");
      case "path":
        return typeof value === "string" && /^\/(?![/\\])|^\{\{/.test(value) ? value : unmatched("record");
      case "url":
        if (typeof value !== "string" || !/^(https?:\/\/|\{\{)/i.test(value)) throw new UnsafeUrlError();
        return value;
      case "headers":
      case "body":
        return scrubDeep(value, renameSecrets);
      case "secretNames":
        return each(value, (item) =>
          isUnmatched(item) ? item : (lookup(item, "secret")?.id ?? unmatched("secret")),
        );
      case "templateSnapshot": {
        if (isUnmatched(value)) return undefined;
        return lookup(value, "documentTemplate")?.snapshot;
      }
      case "attachments":
        return Array.isArray(value)
          ? value.map((item) => {
              const entry = isUnmatched(item) ? null : lookup(item, "document");
              return entry
                ? { documentId: entry.id, name: entry.label, checksum: entry.checksum ?? "" }
                : { documentId: unmatched("document"), name: unmatched("document"), checksum: "0".repeat(64) };
            })
          : [];
    }
  });

  return {
    ...out,
    nodes: out.nodes.map((node, index) => {
      if (node.type !== "action") return node;
      const before = graph.nodes[index]!;
      let input = node.input;
      // A snapshot that found no template leaves the step asking for one.
      if (before.type === "action" && before.input.templateSnapshot && !input.templateSnapshot) {
        input = { ...input, templateId: { kind: "literal", value: unmatched("documentTemplate") } };
      }
      if (missingSecret.has(node.id)) {
        const listed = input.secretRefs?.kind === "literal" && Array.isArray(input.secretRefs.value) ? input.secretRefs.value : [];
        input = {
          ...input,
          secretRefs: { kind: "literal", value: [...listed.filter((name) => !isUnmatched(name)), unmatched("secret")] },
        };
      }
      return input === node.input ? node : { ...node, input };
    }),
  };
}
