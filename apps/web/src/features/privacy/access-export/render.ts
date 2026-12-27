/** The readable document: plain HTML with everything escaped and nothing to run. */

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

export function humanize(key: string): string {
  // A member's id reads as who they are: "authorId" as "Author", "decidedById" as "Decided by".
  const named = key.replace(/ById$/, "By").replace(/^(author|user|owner|actor|interviewer|reviewer)Id$/, "$1");
  const words = named.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const empty = (value: unknown) =>
  value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0);

function renderValue(value: unknown): string {
  if (Array.isArray(value)) return `<ul>${value.map((item) => `<li>${renderValue(item)}</li>`).join("")}</ul>`;
  if (value && typeof value === "object") return renderFields(value as Record<string, unknown>);
  return escapeHtml(String(value));
}

export function renderFields(fields: Record<string, unknown>): string {
  const rows = Object.entries(fields)
    .filter(([, value]) => !empty(value))
    .map(([key, value]) => `<dt>${escapeHtml(humanize(key))}</dt><dd>${renderValue(value)}</dd>`);
  return `<dl>${rows.join("")}</dl>`;
}

const STYLE =
  "body{font:15px/1.5 system-ui,sans-serif;max-width:52rem;margin:2rem auto;padding:0 1rem;color:#1c1c1c;background:#fff}" +
  "h1{font-size:1.5rem}h2{font-size:1.15rem;margin-top:2rem}article{border-top:1px solid #ddd;padding:.75rem 0}" +
  "dl{margin:0}dt{font-weight:600;margin-top:.4rem}dd{margin:0 0 0 1rem;white-space:pre-wrap;overflow-wrap:anywhere}" +
  "@media(prefers-color-scheme:dark){body{color:#eee;background:#151515}a{color:#9cc4ff}article{border-color:#333}}";

export function htmlPage(input: { lang: string; title: string; body: string }): string {
  return (
    `<!doctype html><html lang="${escapeHtml(input.lang)}"><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${escapeHtml(input.title)}</title><style>${STYLE}</style></head><body>${input.body}</body></html>`
  );
}

/** A relative link inside the archive. */
export const archiveLink = (path: string, label: string) =>
  `<a href="${escapeHtml(path.split("/").map(encodeURIComponent).join("/"))}">${escapeHtml(label)}</a>`;
