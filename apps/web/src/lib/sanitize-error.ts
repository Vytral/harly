/**
 * Secret-safe, single-line error text. Shared by the integration health model
 * and cron run errors. Pure: no database or server-only imports.
 *
 * Query strings, credentials in headers and key=value pairs (camelCase
 * included), email addresses, bot tokens and long opaque identifiers are
 * removed. Callers choose the length bound and any fallback for blank output.
 */

const SECRET_KEY =
  "(?:[A-Za-z][A-Za-z0-9_-]*?)?(?:token|secret|password|passwd|api[_-]?key|credential)s?";
const SECRET_ASSIGNMENT = new RegExp(
  `\\b(${SECRET_KEY}|code)(["']?\\s*[:=]\\s*["']?)([^\\s"',;&}]+)`,
  "gi",
);
/** `Authorization: <scheme> <value>` for any scheme, or `Authorization: <value>`. */
const AUTHORIZATION_HEADER = /\b(authorization["']?\s*[:=]\s*["']?)(?:([A-Za-z][\w.-]*)\s+)?[^\s"',;&}]+/gi;
const BEARER_OR_BASIC = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const URL_PATTERN = /\bhttps?:\/\/[^\s"'<>)\]]+/gi;
const EMAIL_ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
/** Telegram puts the bot token in the URL path: `/bot<id>:<secret>/method`. */
const TELEGRAM_BOT_PATH = /\/bot\d+:[A-Za-z0-9_-]+/gi;
/** A bare Telegram bot token, anywhere in text. */
const TELEGRAM_BOT_TOKEN = /\b\d{6,}:[A-Za-z0-9_-]{30,}\b/g;
/** Slack bot, user and app tokens have a fixed prefix. */
const SLACK_TOKEN = /\bxox[abposr]-[A-Za-z0-9-]+/g;
const OPAQUE_TOKEN = /\b[A-Za-z0-9_-]{32,}\b/g;

function stripUrl(raw: string): string {
  try {
    const url = new URL(raw);
    return `${url.origin}${url.pathname}`;
  } catch {
    return "[url]";
  }
}

/**
 * Redact a raw error message and bound its length. Returns "" when nothing is
 * left, so callers pick their own fallback text.
 */
export function sanitizeErrorMessage(raw: string, maxLength: number): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(URL_PATTERN, (match) => stripUrl(match))
    .replace(TELEGRAM_BOT_PATH, "/bot[redacted]")
    .replace(AUTHORIZATION_HEADER, (_match, head: string, scheme: string | undefined) =>
      scheme ? `${head}${scheme} [redacted]` : `${head}[redacted]`,
    )
    .replace(BEARER_OR_BASIC, (_match, scheme: string) => `${scheme} [redacted]`)
    .replace(
      SECRET_ASSIGNMENT,
      (_match, name: string, separator: string) => `${name}${separator}[redacted]`,
    )
    .replace(EMAIL_ADDRESS, "[email]")
    .replace(TELEGRAM_BOT_TOKEN, "[redacted]")
    .replace(SLACK_TOKEN, "[redacted]")
    .replace(OPAQUE_TOKEN, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  const chars = Array.from(cleaned);
  return chars.length > maxLength
    ? `${chars.slice(0, maxLength - 1).join("")}…`
    : cleaned;
}

/** The values Drizzle appends to a failed query's message, up to where a stack begins. */
export const DATABASE_PARAMS = /\nparams: [\s\S]*?(?=\n\s+at |$)/g;

/** Quoted names PostgreSQL gives to its own objects, which say what failed. */
const QUOTED_VALUE =
  /(?<!\b(?:column|constraint|database|extension|function|index|operator|relation|role|schema|sequence|table|trigger|type|view) )"(?:[^"]|"")*"/g;

/** An error from the database driver: a PostgreSQL code and severity. */
export function isDatabaseError(error: unknown): error is Error & { code: string; severity: string } {
  if (!(error instanceof Error)) return false;
  const { code, severity } = error as { code?: unknown; severity?: unknown };
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) && typeof severity === "string";
}

/**
 * PostgreSQL quotes the input it refused (`invalid input syntax for type uuid:
 * "…"`). Drop it, and keep what kind of failure it was.
 */
export function withoutQuotedValues(message: string): string {
  return message.replace(/: "[\s\S]*"/, ": [omitted]").replace(QUOTED_VALUE, "[omitted]");
}

/** One short line about an error that may be stored: no values, no secrets. */
export function storableError(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const message = isDatabaseError(error) ? withoutQuotedValues(error.message) : error.message;
  return sanitizeErrorMessage(message.replace(DATABASE_PARAMS, ""), 300) || fallback;
}
