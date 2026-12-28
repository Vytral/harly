/**
 * One line about a failure, for packages that log to the console: no query
 * values, no addresses.
 */
export function safeErrorText(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  // A database error quotes the input it refused.
  const { code, severity } = error as { code?: unknown; severity?: unknown };
  const database = typeof code === "string" && typeof severity === "string";
  const message = (database ? `${code} ${error.message.split(/[:"]/)[0]}` : error.message)
    .split("\nparams:")[0]!
    .replace(/[^\s"'<>()]+@[^\s"'<>()]+/g, "[email]")
    .replace(/\s+/g, " ")
    .slice(0, 300);
  return `${error.name}: ${message}`;
}
