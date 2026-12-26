import React from "react";

import { strict as assert } from "node:assert";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { test } from "node:test";

import { createEmailSender, DeliveryOutcomeUnknownError } from "../src/sender";

test("an SMTP sender asks its host resolver before connecting and surfaces a refusal", async () => {
  const seen: string[] = [];
  const sender = createEmailSender({
    provider: "smtp",
    from: "Acme <jobs@example.com>",
    host: "internal.example",
    port: 587,
    secure: false,
    resolveHost: async (host) => {
      seen.push(host);
      throw new Error("Mail server host is not allowed.");
    },
  });

  assert.ok(sender?.verify);
  await assert.rejects(() => sender.verify!(), /not allowed/);
  assert.deepEqual(seen, ["internal.example"]);
});

type DropPoint = "greeting" | "MAIL" | "DATA" | "message";

/** A server that hangs up at one point of the SMTP conversation. */
async function sendThroughServerThatDropsAt(
  point: DropPoint,
  { pipelining = false, goAhead = "354 go" }: { pipelining?: boolean; goAhead?: string } = {},
) {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => undefined);
    if (point === "greeting") return void socket.destroy();
    let inData = false;
    socket.write("220 test\r\n");
    socket.on("data", (chunk) => {
      if (inData) return void socket.destroy();
      // With PIPELINING one chunk holds several commands.
      const replies: string[] = [];
      let hangUp = false;
      for (const line of chunk.toString().split("\r\n").filter(Boolean)) {
        if (line.startsWith("EHLO")) replies.push(pipelining ? "250-test\r\n250 PIPELINING" : "250 test");
        else if (line.startsWith("MAIL") && point === "MAIL") hangUp = true;
        else if (line === "DATA" && point === "DATA") hangUp = true;
        else if (line === "DATA") {
          inData = true;
          replies.push(goAhead);
        } else replies.push("250 ok");
        if (hangUp) break;
      }
      const answer = replies.map((reply) => `${reply}\r\n`).join("");
      if (hangUp) socket.end(answer);
      else socket.write(answer);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    return await sendTo(port);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function sendTo(port: number): Promise<unknown> {
  const sender = createEmailSender({ provider: "smtp", from: "jobs@example.com", host: "127.0.0.1", port, secure: false });
  try {
    await sender!.send({ to: "ada@example.com", subject: "Hello", react: <p>Hello</p> });
    return null;
  } catch (error) {
    return error;
  }
}

test("a connection that fails before the message is handed over is safe to retry", async () => {
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const { port } = closed.address() as AddressInfo;
  await new Promise((resolve) => closed.close(resolve));

  for (const error of [
    await sendTo(port),
    await sendThroughServerThatDropsAt("greeting"),
    await sendThroughServerThatDropsAt("MAIL"),
    // The server never gave the go-ahead, so no part of the message was sent.
    await sendThroughServerThatDropsAt("DATA"),
    await sendThroughServerThatDropsAt("DATA", { pipelining: true }),
  ]) {
    // It must be the connection that failed, not something before it.
    assert.match(String((error as { code?: unknown }).code), /^(ESOCKET|ECONNECTION)$/, String(error));
    assert.ok(!(error instanceof DeliveryOutcomeUnknownError), String(error));
  }
});

test("a connection lost while the message is handed over has an unknown outcome", async () => {
  for (const pipelining of [false, true]) {
    // Some servers give the go-ahead with 250.
    for (const goAhead of ["354 go", "250 go"]) {
      const error = await sendThroughServerThatDropsAt("message", { pipelining, goAhead });
      assert.ok(error instanceof DeliveryOutcomeUnknownError, `${pipelining} ${goAhead}: ${String(error)}`);
    }
  }
});
