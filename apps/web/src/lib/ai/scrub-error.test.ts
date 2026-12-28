import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Writable } from "node:stream";
import { inspect } from "node:util";

import { APICallError, NoObjectGeneratedError, Output } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { createXai } from "@ai-sdk/xai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("server-only", () => ({}));

import { LOG_REDACT_PATHS, serializeLoggedError } from "@/lib/logger";

import { embed, generateText, streamText } from "./generate";
import { answerOfAiError } from "./scrub-error";

/** In the prompt, the key, the answer and the headers. None may be printed, stored or sent. */
const CANARY = "zzcanary";
const PROMPT = `Resume of ${CANARY}-candidate`;
const KEY = `sk-${CANARY}-key`;

let respond: () => Response;
const fetch = (async () => respond()) as never;
const json = (status: number, body: unknown) => () =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "x-echo": CANARY } });
const refusal = (status: number) => json(status, { error: { message: `Bad key ${KEY}, input was: ${PROMPT}`, code: "some_code" } });
const answer = (text: string) =>
  json(200, {
    id: "x", object: "chat.completion", created: 1, model: "m",
    choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: text } }],
    usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
  });
const openai = () => createOpenAI({ apiKey: KEY, fetch }).chat("m");

let printed = "";
const keep = (chunk: unknown) => void (printed += String(chunk));
/** As the server's logger, into memory: the real one writes past process.stdout. */
const log = vi.hoisted(() => ({ current: null as unknown as import("pino").Logger }));
vi.mock("@/lib/logger", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createLogger: () => ({ error: (...args: [unknown, string]) => log.current.error(...args) }),
}));
const everything = (error: unknown) =>
  [inspect(error, { depth: 12, showHidden: true }), JSON.stringify(error), String(error), (error as Error).stack, printed].join("\n");
const failure = async (call: () => PromiseLike<unknown>) => {
  try {
    await call();
  } catch (error) {
    // Every way this repository, Next and the console write an error.
    log.current.error(error, "failed");
    log.current.warn({ error, nested: { cause: error } }, "failed");
    console.error("failed", error);
    return error;
  }
  throw new Error("the call did not fail");
};

describe("AI errors, whoever prints them", () => {
  beforeEach(() => {
    printed = "";
    const stream = new Writable({ write: (chunk, _encoding, done) => (keep(chunk), done()) });
    log.current = pino({ serializers: { err: serializeLoggedError, error: serializeLoggedError }, redact: [...LOG_REDACT_PATHS] }, stream);
    vi.spyOn(console, "error").mockImplementation((...args) => void (printed += args.map((arg) => inspect(arg, { depth: 12 })).join(" ")));
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ["openai", () => openai()],
    ["anthropic", () => createAnthropic({ apiKey: KEY, fetch })("m")],
    ["xai", () => createXai({ apiKey: KEY, fetch })("m")],
    ["openrouter", () => createOpenRouter({ apiKey: KEY, fetch })("m")],
  ])("say the status and nothing of the request or the answer (%s)", async (_name, model) => {
    respond = refusal(422);
    const error = await failure(() => generateText({ model: model(), prompt: PROMPT, maxRetries: 0 }));
    expect(printed).toContain("failed");
    expect(everything(error)).not.toContain(CANARY);
    expect((error as { statusCode: number }).statusCode).toBe(422);
    expect((error as Error).message).toContain("HTTP 422");
  });

  it("stay empty after retries", async () => {
    respond = refusal(500);
    const error = await failure(() => generateText({ model: openai(), prompt: PROMPT, maxRetries: 1 }));
    expect(everything(error)).not.toContain(CANARY);
    expect((error as Error).message).toMatch(/^Failed after 2 attempts/);
  }, 20_000);

  it.each([
    // First in the text: the parser quotes how it begins.
    ["not JSON", `${CANARY} is great`],
    ["another shape", JSON.stringify({ summary: `${CANARY} is great` })],
  ])("do not quote an answer that is %s, and code can still use it", async (_name, text) => {
    respond = answer(text);
    const error = await failure(() =>
      generateText({ model: openai(), prompt: PROMPT, output: Output.object({ schema: z.object({ score: z.number() }) }), maxRetries: 0 }),
    );
    expect(everything(error)).not.toContain(CANARY);
    expect(NoObjectGeneratedError.isInstance(error)).toBe(true);
    expect((error as NoObjectGeneratedError).usage?.inputTokens).toBe(7);
    expect(answerOfAiError(error)).toBe(text);
  });

  it("cover streams, with and without a listener, and embeddings", async () => {
    respond = refusal(401);
    const heard: unknown[] = [];
    for (const onError of [undefined, (event: { error: unknown }) => void heard.push(event.error)]) {
      const { textStream } = streamText({ model: openai(), prompt: PROMPT, maxRetries: 0, onError });
      await (async () => {
        for await (const part of textStream) void part;
      })().catch((error) => heard.push(error));
    }
    const failed = await failure(() => embed({ model: createOpenAI({ apiKey: KEY, fetch }).embeddingModel("m"), value: PROMPT, maxRetries: 0 }));
    expect(heard.length).toBeGreaterThan(0);
    for (const error of [...heard, failed]) expect(everything(error)).not.toContain(CANARY);
    expect(APICallError.isInstance(failed)).toBe(true);
  });
});

describe("AI code", () => {
  const root = path.join(process.cwd(), "src");
  const files = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .map((file) => ({ file, source: readFileSync(path.join(root, file), "utf8") }));

  it("calls models only through lib/ai/generate", () => {
    const direct = files.filter(({ file, source }) =>
      file !== path.join("lib", "ai", "generate.ts") &&
      [...source.matchAll(/import\s+(?!type)([^;]*?)from "ai"/g)].some(([, names]) =>
        /\*|\b(generateText|streamText|generateObject|streamObject|embed|embedMany|rerank|ToolLoopAgent|Agent)\b/.test(names!),
      ),
    );
    expect(direct.map(({ file }) => file)).toEqual([]);
  });

  it("never prints to the console where a model may have been called", () => {
    const server = files.filter(({ source }) => /from "(@\/lib\/ai\/(surfaces|generate|embeddings|registry|config)|ai")/.test(source) && !/^"use client"/m.test(source));
    expect(server.length).toBeGreaterThan(15);
    expect(server.filter(({ source }) => /\bconsole\.\w+\(/.test(source)).map(({ file }) => file)).toEqual([]);
  });
});
