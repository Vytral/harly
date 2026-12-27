import { aiFailureMessage } from "./health-model";

/**
 * What the AI SDK and the provider packages hang on their errors: the prompt,
 * the answer, the headers. By name and not by class, because several versions
 * of those packages can be installed at once.
 */
const PAYLOAD_KEYS = [
  "requestBodyValues",
  "responseBody",
  "responseHeaders",
  "data",
  "prompt",
  "messages",
  "text",
  "value",
  "values",
  "context",
  "response",
  "content",
  "toolInput",
  "input",
  "output",
  "url",
] as const;

/** Errors whose own message names settings or models only. */
const PLAIN_MESSAGES = new Set([
  "AI_LoadAPIKeyError",
  "AI_LoadSettingError",
  "AI_NoSuchModelError",
  "AI_NoSuchToolError",
  "AI_NoContentGeneratedError",
  "AI_NoObjectGeneratedError",
  "AI_NoOutputGeneratedError",
  "AI_EmptyResponseBodyError",
  "AI_UnsupportedFunctionalityError",
]);

const answers = new WeakMap<object, string>();

/** The model's answer an error was about, for code that can still use it. Never logged. */
export function answerOfAiError(error: unknown): string | undefined {
  return typeof error === "object" && error !== null ? answers.get(error) : undefined;
}

function messageOf(error: Error): string {
  if (error.name === "AI_APICallError") return aiFailureMessage(error);
  if (error.name === "AI_RetryError") return `${/^Failed after \d+ attempts/.exec(error.message)?.[0] ?? "The AI call failed after retrying"}.`;
  return PLAIN_MESSAGES.has(error.name) ? error.message : `The AI call failed (${error.name.slice(3)})`;
}

function rewrite(error: Error, message: string) {
  const frames = /\n\s+at [\s\S]*$/.exec(error.stack ?? "")?.[0] ?? "";
  error.message = message;
  error.stack = `${error.name}: ${message}${frames}`;
}

/**
 * Empties an AI error in place and returns it: same object, class, name, status
 * and retry flag, so callers can still tell what happened.
 */
export function scrubAiError<T>(error: T, depth = 0): T {
  if (depth > 8 || !(error instanceof Error)) return error;
  const record = error as unknown as Record<string, unknown>;
  // Before the parents: a retry quotes its last error.
  for (const nested of [record.cause, record.lastError, ...(Array.isArray(record.errors) ? record.errors : [])]) {
    // JSON.parse quotes the text it could not read.
    if (nested instanceof SyntaxError) rewrite(nested, "Invalid JSON");
    scrubAiError(nested, depth + 1);
  }
  if (!error.name.startsWith("AI_")) return error;

  if (typeof record.text === "string") answers.set(error, record.text);
  const message = messageOf(error);
  for (const key of PAYLOAD_KEYS) if (Object.hasOwn(record, key)) delete record[key];
  rewrite(error, message);
  return error;
}
