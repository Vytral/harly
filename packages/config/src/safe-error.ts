/**
 * One line about a failure, for packages that log to the console: no query
 * values, no addresses.
 */
export function safeErrorText(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  const message = error.message
    .split("\nparams:")[0]!
    .replace(/[^\s"'<>()]+@[^\s"'<>()]+/g, "[email]")
    .replace(/\s+/g, " ")
    .slice(0, 300);
  return `${error.name}: ${message}`;
}
