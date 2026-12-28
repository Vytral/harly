import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { convertToModelMessages, validateUIMessages } from "ai";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { generateText, streamText } from "./generate";

/** What a file in a message may make the server do. */
describe("files in AI messages", () => {
  let server: Server;
  let hits = 0;
  let prompt = "";
  const real = globalThis.fetch;

  beforeAll(async () => {
    server = createServer((_request, response) => {
      hits += 1;
      response.setHeader("content-type", "text/plain");
      response.end("INTERNAL");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    // A public-looking name that resolves inside, as an attacker's DNS would.
    vi.stubGlobal("fetch", (input: URL | string, init?: RequestInit) =>
      real(String(input).replace("files.example.test", "127.0.0.1"), init),
    );
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    server.close();
  });
  beforeEach(() => {
    hits = 0;
    prompt = "";
  });

  const keep = (options: { prompt: unknown }) => {
    prompt = JSON.stringify(options.prompt, (_key, value) =>
      value instanceof Uint8Array ? Buffer.from(value).toString() : value,
    );
  };
  const model = new MockLanguageModelV4({
    doStream: async (options: never) => {
      keep(options);
      return { stream: simulateReadableStream({ chunks: [] }) };
    },
    doGenerate: async (options: never) => {
      keep(options);
      throw new Error("no answer needed");
    },
  } as never);
  const messagesWith = async (url: string) =>
    convertToModelMessages(
      await validateUIMessages({
        messages: [{ id: "1", role: "user", parts: [{ type: "file", mediaType: "text/plain", url }, { type: "text", text: "hi" }] }],
      }),
    );
  async function send(url: string) {
    const messages = await messagesWith(url);
    const { textStream } = streamText({ model, messages, maxRetries: 0, onError: () => undefined });
    await (async () => {
      for await (const _ of textStream) void _;
    })().catch(() => undefined);
    await generateText({ model, messages, maxRetries: 0 }).catch(() => undefined);
  }

  it("are never fetched from an address", async () => {
    await send(`http://files.example.test:${(server.address() as AddressInfo).port}/meta`);
    expect({ hits, prompt }).toEqual({ hits: 0, prompt: "" });
  });

  it("are sent when they carry their content", async () => {
    await send(`data:text/plain;base64,${Buffer.from("CARRIED").toString("base64")}`);
    expect(prompt).toMatch(/CARRIED|Q0FSUklFRA==/);
  });
});
