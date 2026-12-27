import "server-only";

import pino from "pino";

import { DATABASE_PARAMS } from "@/lib/sanitize-error";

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

function withoutPayload(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((entry) => withoutPayload(entry, depth + 1));
  const plain = value instanceof Error ? pino.stdSerializers.err(value) : value;
  // The AI SDK quotes the model's answer in the message of a failed validation.
  const quotes = value instanceof Error && value.name.startsWith("AI_");
  return Object.fromEntries(
    Object.entries(plain)
      .filter(([key]) => !ERROR_PAYLOAD_KEYS.has(key))
      .map(([key, entry]) => [
        key,
        typeof entry !== "string"
          ? withoutPayload(entry, depth + 1)
          : withoutParams(quotes ? withoutQuote(entry) : entry),
      ]),
  );
}

/** Applied to `err` and `error`, the two names errors are logged under. */
export const serializeLoggedError = (error: unknown) =>
  error instanceof Error ? withoutPayload(error) : error;

export function getServerLogger(): pino.Logger {
  if (logger) return logger;

  logger = pino({
    level: process.env.LOG_LEVEL || "info",
    // Redact known secret/PII fields everywhere so logs never persist raw
    // credentials, tokens or candidate emails even when a caller logs an
    // object that happens to contain them.
    serializers: { err: serializeLoggedError, error: serializeLoggedError },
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
  });

  return logger;
}

export function createLogger(namespace: string) {
  return getServerLogger().child({ namespace });
}
