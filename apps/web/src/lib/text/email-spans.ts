/**
 * Finding email addresses in text of any length in one pass.
 *
 * The obvious pattern (`local+@domain`) is tried at every position of a long
 * run without an `@`, which takes minutes on a few hundred thousand characters.
 * Starting from each `@` instead and reading outwards finds the same addresses,
 * however long, in linear time. Client-safe.
 */
export type AddressShape = {
  /** One character of the part before the `@`. */
  local: RegExp;
  /** The part after it: a sticky pattern. */
  domain: RegExp;
};

export const UNICODE_ADDRESS: AddressShape = {
  local: /^[\p{L}\p{N}._%+-]$/u,
  domain: /[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/uy,
};

export const ASCII_ADDRESS: AddressShape = {
  local: /^[A-Z0-9._%+-]$/i,
  domain: /[A-Z0-9.-]+\.[A-Z]{2,}/iy,
};

/** Where the run of `matches` characters that ends at `end` starts, not before `floor`. */
export function runStart(text: string, end: number, floor: number, matches: RegExp): number {
  let start = end;
  while (start > floor) {
    const low = text.charCodeAt(start - 1);
    const pair = low >= 0xdc00 && low <= 0xdfff && start - 2 >= floor;
    const size = pair && (text.codePointAt(start - 2) ?? 0) > 0xffff ? 2 : 1;
    if (!matches.test(text.slice(start - size, start))) break;
    start -= size;
  }
  return start;
}

/** Spans of the addresses in `text`, in order and without overlaps. */
export function* addressSpans(text: string, shape: AddressShape): Generator<[number, number]> {
  let floor = 0;
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    if (at < floor) continue;
    const start = runStart(text, at, floor, shape.local);
    if (start === at) continue;
    shape.domain.lastIndex = at + 1;
    const domain = shape.domain.exec(text);
    if (!domain) continue;
    floor = at + 1 + domain[0].length;
    yield [start, floor];
  }
}

export function firstAddress(text: string, shape: AddressShape): string | undefined {
  for (const [start, end] of addressSpans(text, shape)) return text.slice(start, end);
  return undefined;
}

export function replaceSpans(text: string, spans: Iterable<[number, number]>, replacement: string): string {
  let out = "";
  let cursor = 0;
  for (const [start, end] of spans) {
    out += text.slice(cursor, start) + replacement;
    cursor = end;
  }
  return out + text.slice(cursor);
}

const AT_MARKER = /\[at\]|\(at\)/giu;
const SPACE = /^\s$/u;
const SPELLED_DOMAIN =
  /\s*[\p{L}\p{N}-]+(?:\s*(?:\[dot\]|\(dot\)|\bdot\b|\.)\s*[\p{L}\p{N}-]+)+/iuy;

/** Spans of addresses written out, like "ada [at] example [dot] com". */
export function* spelledAddressSpans(text: string): Generator<[number, number]> {
  let floor = 0;
  for (const marker of text.matchAll(AT_MARKER)) {
    const at = marker.index;
    if (at < floor) continue;
    const beforeSpaces = runStart(text, at, floor, SPACE);
    const start = runStart(text, beforeSpaces, floor, UNICODE_ADDRESS.local);
    if (start === beforeSpaces) continue;
    SPELLED_DOMAIN.lastIndex = at + marker[0].length;
    const domain = SPELLED_DOMAIN.exec(text);
    if (!domain) continue;
    floor = at + marker[0].length + domain[0].length;
    yield [start, floor];
  }
}
