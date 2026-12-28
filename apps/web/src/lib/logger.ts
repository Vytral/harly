import "server-only";

import pino from "pino";

import { DATABASE_PARAMS, isDatabaseError, withoutQuotedValues } from "@/lib/sanitize-error";

let logger: pino.Logger | undefined;

/**
 * Paths whose values are never written to a log line. Top-level keys cover
 * fields a caller logs directly. The nested header paths cover provider errors
 * (for example gaxios) that carry their request config, which holds the
 * Authorization header, inside the error object.
 */
export const LOG_REDACT_PATHS = [
  "password",
  "pass",
  "secret",
  "token",
  "accessToken",
  "refreshToken",
  "apiKey",
  "api_key",
  "authorization",
  "auth",
  "credential",
  "credentials",
  "clientSecret",
  "privateKey",
  "CRON_SECRET",
  "BETTER_AUTH_SECRET",
  "AI_ENCRYPTION_KEY",
  "TURNSTILE_SECRET_KEY",
  "email",
  "emails",
  "toEmails",
  "fromEmail",
  "participantEmail",
  "to",
  "from",
  "cc",
  "bcc",
  "replyTo",
  "*.to",
  "*.from",
  "*.cc",
  "*.bcc",
  "*.replyTo",
  "userAgent",
  "ipAddress",
  "ip",
  "*.headers.authorization",
  "*.headers.Authorization",
  "*.config.headers.authorization",
  "*.config.headers.Authorization",
  "*.response.config.headers.authorization",
  "*.response.config.headers.Authorization",
  "*.request.headers.authorization",
  "*.request.headers.Authorization",
] as const;

/**
 * What provider errors carry besides their message: the request that failed
 * (for an AI call, the prompt with the candidate's resume) and the answer. None
 * of it is needed to read a log line.
 */
const ERROR_PAYLOAD_KEYS = new Set([
  "requestBodyValues",
  "requestBody",
  "responseBody",
  "responseHeaders",
  "data",
  "prompt",
  "messages",
  "text",
  "value",
  // Database errors: the values that were being written.
  "params",
  "parameters",
  "detail",
  "where",
]);

/** `Value: {...}` or `Text: ...` up to where the stack begins. */
const withoutQuote = (text: string) =>
  text.replace(/\b(Value|Text): [\s\S]*?(?=\n\s+at |$)/g, "$1: [omitted]");

const withoutParams = (text: string) => text.replace(DATABASE_PARAMS, "\nparams: [omitted]");

type Rewrite = readonly [string, string];

/** The database messages in an error and its causes, and what to say instead. */
function databaseRewrites(error: unknown): Rewrite[] {
  const found: Rewrite[] = [];
  for (let at = error, depth = 0; at instanceof Error && depth < 6; at = at.cause, depth += 1) {
    if (isDatabaseError(at)) found.push([at.message, withoutQuotedValues(at.message)]);
  }
  return found;
}

/** pino repeats a cause's message inside the wrapper's message and stack. */
function cleanText(text: string, rewrites: readonly Rewrite[], quotes: boolean) {
  const clean = rewrites.reduce((value, [raw, safe]) => value.split(raw).join(safe), text);
  return withoutParams(quotes ? withoutQuote(clean) : clean);
}

// The AI SDK quotes the model's answer in the message of a failed validation.
const quotesAnswer = (value: unknown) => value instanceof Error && value.name.startsWith("AI_");

function withoutPayload(value: unknown, depth = 0, known: readonly Rewrite[] = []): unknown {
  if (depth > 6 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((entry) => withoutPayload(entry, depth + 1, known));
  const plain = value instanceof Error ? pino.stdSerializers.err(value) : value;
  const rewrites = [...known, ...databaseRewrites(value)];
  return Object.fromEntries(
    Object.entries(plain)
      .filter(([key]) => !ERROR_PAYLOAD_KEYS.has(key))
      .map(([key, entry]) => [
        key,
        typeof entry !== "string"
          ? withoutPayload(entry, depth + 1, rewrites)
          : cleanText(entry, rewrites, quotesAnswer(value)),
      ]),
  );
}

/** Applied to `err` and `error`, the two names errors are logged under. */
export const serializeLoggedError = (error: unknown) =>
  error instanceof Error ? withoutPayload(error) : error;

/**
 * With no message of its own, pino writes the error's as the line's `msg`,
 * which no serializer sees. Give it the clean one.
 */
function withCleanMessage(args: unknown[]): unknown[] {
  const [first] = args;
  if (args.length !== 1 || first === null || typeof first !== "object") return args;
  const { err, error } = first as { err?: unknown; error?: unknown };
  const logged = [first, err, error].find((value) => value instanceof Error);
  return logged ? [first, cleanText(logged.message, databaseRewrites(logged), quotesAnswer(logged))] : args;
}

export const loggerOptions: pino.LoggerOptions = {
  level: process.env.LOG_LEVEL || "info",
  // Redact known secret/PII fields everywhere so logs never persist raw
  // credentials, tokens or candidate emails even when a caller logs an
  // object that happens to contain them.
  serializers: { err: serializeLoggedError, error: serializeLoggedError },
  hooks: {
    logMethod(args, method) {
      method.apply(this, withCleanMessage(args) as Parameters<typeof method>);
    },
  },
  redact: {
    paths: [...LOG_REDACT_PATHS],
    censor: "[redacted]",
  },
  transport:
    process.env.NODE_ENV === "development" && process.env.TERM !== "dumb"
      ? {
          target: "pino-pretty",
          options: {
            colorize: true,
            translateTime: "SYS:hh:MM:ss",
            ignore: "pid,hostname",
            singleLine: false,
          },
        }
      : undefined,
};

export function getServerLogger(): pino.Logger {
  if (logger) return logger;

  logger = pino(loggerOptions);

  return logger;
}

export function createLogger(namespace: string) {
  return getServerLogger().child({ namespace });
}
