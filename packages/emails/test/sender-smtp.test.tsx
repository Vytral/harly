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

/** A server that hangs up at one point of the SMTP conversation. */
async function sendThroughServerThatDropsAt(point: "greeting" | "MAIL" | "message") {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => undefined);
    if (point === "greeting") return void socket.destroy();
    let inData = false;
    socket.write("220 test\r\n");
    socket.on("data", (chunk) => {
      const text = chunk.toString();
      if (inData) return void socket.destroy();
      if (text.startsWith("EHLO")) socket.write("250 test\r\n");
      else if (text.startsWith("MAIL") && point === "MAIL") socket.destroy();
      else if (text.startsWith("DATA")) {
        inData = true;
        socket.write("354 go\r\n");
      } else socket.write("250 ok\r\n");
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
  ]) {
    // It must be the connection that failed, not something before it.
    assert.match(String((error as { code?: unknown }).code), /^(ESOCKET|ECONNECTION)$/, String(error));
    assert.ok(!(error instanceof DeliveryOutcomeUnknownError), String(error));
  }
});

test("a connection lost while the message is handed over has an unknown outcome", async () => {
  const error = await sendThroughServerThatDropsAt("message");
  assert.ok(error instanceof DeliveryOutcomeUnknownError, String(error));
});
