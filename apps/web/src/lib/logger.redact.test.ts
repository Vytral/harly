import { describe, expect, it } from "vitest";
import pino from "pino";
import { Writable } from "node:stream";

import { LOG_REDACT_PATHS, serializeLoggedError } from "./logger";

/** Build a pino logger with the production redact config, writing to memory. */
function capture() {
  let output = "";
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      output += chunk.toString();
      callback();
    },
  });
  const logger = pino(
    {
      serializers: { err: serializeLoggedError, error: serializeLoggedError },
      redact: { paths: [...LOG_REDACT_PATHS], censor: "[redacted]" },
    },
    stream,
  );
  return { logger, read: () => output };
}

describe("logger redaction", () => {
  it("removes an Authorization header nested inside a logged error's request config", () => {
    const { logger, read } = capture();
    const gaxiosError = Object.assign(new Error("Request failed with status code 500"), {
      config: {
        url: "https://www.googleapis.com/calendar/v3/calendars/primary/events",
        headers: { Authorization: "Bearer ya29.a0AfB_secret-access-token-value-0123456789" },
      },
      response: {
        config: { headers: { authorization: "Bearer ya29.second-secret-value-0123456789abcdef" } },
        status: 500,
      },
    });

    logger.error({ err: gaxiosError }, "Failed to create event");

    const line = read();
    expect(line).toContain("Failed to create event");
    expect(line).not.toContain("ya29");
    expect(line).not.toContain("Bearer");
  });

  it("still redacts the existing top-level secret keys", () => {
    const { logger, read } = capture();
    logger.info({ accessToken: "at-value", clientSecret: "cs-value", email: "jane@example.com" }, "ok");
    const line = read();
    expect(line).not.toContain("at-value");
    expect(line).not.toContain("cs-value");
    expect(line).not.toContain("jane@example.com");
  });

  it("redacts email header addresses at the top level and one level down", () => {
    const { logger, read } = capture();
    logger.info(
      { to: "a@x.test", from: "b@x.test", cc: "c@x.test", bcc: "d@x.test", replyTo: "e@x.test", msg: { to: "f@x.test", from: "g@x.test" } },
      "mail",
    );
    const out = read();
    for (const addr of ["a@x.test", "b@x.test", "c@x.test", "d@x.test", "e@x.test", "f@x.test", "g@x.test"]) {
      expect(out).not.toContain(addr);
    }
  });

  it("leaves out what an AI provider error carries of the request and the answer", async () => {
    const { APICallError, RetryError, TypeValidationError } = await import("ai");
    const call = new APICallError({
      message: "Overloaded",
      url: "https://ai.example.test/v1",
      requestBodyValues: { input: "RESUME of Casey" },
      statusCode: 529,
      responseHeaders: { "x-request-id": "abc" },
      responseBody: "echo RESUME of Casey",
      data: { echo: "RESUME of Casey" },
    });
    const errors = [
      call,
      new RetryError({ message: "Failed after 3 attempts", reason: "maxRetriesExceeded", errors: [call, call] }),
      new Error("Evaluation failed", { cause: call }),
      new TypeValidationError({ value: { summary: "RESUME of Casey" }, cause: new Error("bad shape") }),
    ];
    for (const error of errors) {
      const { logger, read } = capture();
      logger.error(error, "ai call failed");
      logger.warn({ error }, "ai call failed");
      expect(read()).not.toContain("RESUME");
      expect(read()).toContain("ai call failed");
    }
    const { logger, read } = capture();
    logger.error(call, "ai call failed");
    expect(read()).toContain("529");
    // The error itself is left as it was for whoever handles it.
    expect(call.requestBodyValues).toEqual({ input: "RESUME of Casey" });
  });
});
