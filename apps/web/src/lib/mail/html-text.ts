/** More HTML than this is cut before it is converted. */
export const MAX_HTML_CHARS = 2_000_000;

/** A picture or file written into the HTML itself: megabytes that are not text. */
const DATA_URI = /data:[\w/+.;=-]{0,200};base64,[A-Za-z0-9+/=\r\n]*/gi;

const RAW_BLOCK = /<(style|script)/gi;

/** Removes `<style>` and `<script>` elements that are closed, in one pass. */
function dropRawBlocks(html: string): string {
  let out = "";
  let cursor = 0;
  // Once a closing tag is missing further on, later openings lack it too.
  const unclosed = new Set<string>();
  RAW_BLOCK.lastIndex = 0;
  for (let match = RAW_BLOCK.exec(html); match; match = RAW_BLOCK.exec(html)) {
    const name = match[1]!.toLowerCase();
    if (unclosed.has(name)) continue;
    const openEnd = html.indexOf(">", RAW_BLOCK.lastIndex);
    if (openEnd === -1) break;
    const close = new RegExp(`</${name}>`, "gi");
    close.lastIndex = openEnd + 1;
    if (!close.exec(html)) {
      unclosed.add(name);
      continue;
    }
    out += html.slice(cursor, match.index);
    cursor = close.lastIndex;
    RAW_BLOCK.lastIndex = cursor;
  }
  return out + html.slice(cursor);
}

/** Removes every `<…>` with something between, as `/<[^>]+>/g` does. */
function dropTags(html: string): string {
  let out = "";
  let cursor = 0;
  for (let open = html.indexOf("<"); open !== -1; ) {
    const close = html.indexOf(">", open + 1);
    if (close === -1) break;
    if (close === open + 1) {
      open = html.indexOf("<", close);
      continue;
    }
    out += html.slice(cursor, open);
    cursor = close + 1;
    open = html.indexOf("<", cursor);
  }
  return out + html.slice(cursor);
}

/**
 * Plain text of an HTML email body, for places that show or send text only
 * (the thread view, the plain-text part of a composed email). Block ends and
 * line breaks become newlines, tags and the common entities are dropped.
 */
export function htmlToPlainText(html: string): string {
  // Cut only after what is large and not text is gone.
  const text = dropRawBlocks(html.replace(DATA_URI, ""))
    .slice(0, MAX_HTML_CHARS)
    .replace(/<\/(p|div|h[1-6]|li|blockquote|tr)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n");
  return dropTags(text)
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    // Only from the start of a run of spaces, or each space is tried again.
    .replace(/(?<![ \t])[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
