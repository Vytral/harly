/**
 * Turns what a surface returned into plain data, hides what legitimately
 * differs between twin worlds (ids, tokens, the clock of the test run) and
 * reports the exact path of every other difference.
 */

export type Difference = { path: string; active: unknown; rejected: unknown };

export type Normalisation = {
  /** Values known to name the same thing in both worlds: value to label. */
  labels: ReadonlyMap<string, string>;
  /** Moments the test itself produced. Anything older or later was seeded. */
  run: { from: number; to: number };
};

const ELEMENT = [Symbol.for("react.element"), Symbol.for("react.transitional.element")];
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const INSTANT = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)/g;

type Element = { $$typeof: symbol; type: unknown; key: unknown; props: Record<string, unknown> };

const componentName = (type: unknown): string => {
  if (typeof type === "string") return type;
  if (typeof type === "symbol") return "fragment";
  const named = type as { displayName?: string; name?: string; render?: unknown; type?: unknown };
  return named.displayName || named.name || componentName(named.render ?? named.type ?? "component");
};

/**
 * Plain data from anything a surface returns. A React tree is kept as
 * component names and props, which is what the candidate's page is made of;
 * async server components are run so what they read is compared too.
 */
export async function toData(value: unknown): Promise<unknown> {
  if (typeof value === "function") return "<function>";
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Date) return value;
  if (value instanceof Map) return toData([...value.entries()]);
  if (value instanceof Set) return toData([...value]);
  if (Array.isArray(value)) return Promise.all(value.map(toData));
  const element = value as Element;
  if (ELEMENT.includes(element.$$typeof)) {
    const { type, props } = element;
    if (typeof type === "function" && type.constructor.name === "AsyncFunction") {
      return { component: componentName(type), renders: await toData(await type(props)) };
    }
    return { component: componentName(type), key: element.key, props: await toData(props) };
  }
  const entries = await Promise.all(
    Object.entries(value).map(async ([key, entry]) => [key, await toData(entry)] as const),
  );
  return Object.fromEntries(entries);
}

export function normalise(data: unknown, { labels, run }: Normalisation): unknown {
  const unknown = new Map<string, string>();
  const known = [...labels].sort(([a], [b]) => b.length - a.length);
  const inRun = (time: number) => time >= run.from && time <= run.to;
  const text = (input: string) => {
    let output = input;
    for (const [value, label] of known) output = output.replaceAll(value, `<${label}>`);
    // A candidate link is a new secret every time: only that there is one, and where, is compared.
    output = output.replace(/\/c\/[\w-]{43}/g, "/c/<token>");
    // Signed from the workspace and the address, both of which differ between the twins by design.
    output = output.replace(/email-unsubscribe\?token=[\w.-]+/g, "email-unsubscribe?token=<token>");
    // Whether public links carry the board's name depends on which workspace is older.
    output = output.replace(/\/board\/<workspace slug>(\/?)/g, "/").replace(/(https?:\/\/[^/]+)\/$/, "$1");
    output = output.replace(INSTANT, (instant) => (inRun(Date.parse(instant)) ? "<now>" : instant));
    // An id nothing registered is numbered by first appearance, so order still shows.
    return output.replace(UUID, (id) => {
      if (!unknown.has(id)) unknown.set(id, `<uuid ${unknown.size + 1}>`);
      return unknown.get(id)!;
    });
  };
  const walk = (value: unknown): unknown => {
    if (typeof value === "string") return text(value);
    if (value instanceof Date) return inRun(value.getTime()) ? "<now>" : value.toISOString();
    if (Array.isArray(value)) return value.map(walk);
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [text(key), walk(entry)]));
  };
  return walk(data);
}

export function differences(active: unknown, rejected: unknown, path = "$"): Difference[] {
  if (Object.is(active, rejected)) return [];
  if (
    active === null ||
    rejected === null ||
    typeof active !== "object" ||
    typeof rejected !== "object" ||
    Array.isArray(active) !== Array.isArray(rejected)
  ) {
    return [{ path, active, rejected }];
  }
  const a = active as Record<string, unknown>;
  const b = rejected as Record<string, unknown>;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((key) =>
    differences(a[key], b[key], Array.isArray(active) ? `${path}[${key}]` : `${path}.${key}`),
  );
}

export function describeDifferences(found: readonly Difference[], limit = 8): string {
  const short = (value: unknown) => (JSON.stringify(value) ?? "missing").slice(0, 200);
  const lines = found
    .slice(0, limit)
    .map((d) => `  ${d.path}\n    active:   ${short(d.active)}\n    rejected: ${short(d.rejected)}`);
  if (found.length > limit) lines.push(`  and ${found.length - limit} more`);
  return lines.join("\n");
}
