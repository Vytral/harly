/**
 * One line about a failure, for packages that log to the console: no query
 * values, no addresses.
 */
export function safeErrorText(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  // A database error quotes the input it refused.
  const { code, severity, ...detail } = { ...error } as Record<string, unknown>;
  const database = typeof code === "string" && typeof severity === "string";
  // The names of its own objects say what failed, and come apart from the message.
  const names = ["table_name", "column_name", "constraint_name"].flatMap((key) =>
    typeof detail[key] === "string" ? [`${key}=${detail[key]}`] : [],
  );
  const message = (
    database ? [code, error.message.split(/[:"]/)[0]!.trim(), ...names].join(" ") : error.message
  )
    .split("\nparams:")[0]!
    .replace(/[^\s"'<>()]+@[^\s"'<>()]+/g, "[email]")
    .replace(/\s+/g, " ")
    .slice(0, 300);
  return `${error.name}: ${message}`;
}
