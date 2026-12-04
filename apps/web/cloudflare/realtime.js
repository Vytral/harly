import { DurableObject } from "cloudflare:workers";

const encoder = new TextEncoder();
const eventHeaders = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
};

export class HarlyRealtime extends DurableObject {
  #subscribers = new Set();

  async fetch(request) {
    if (request.method === "POST") {
      const payload = new Uint8Array(await request.arrayBuffer());
      if (payload.byteLength > 8_192) return new Response(null, { status: 413 });
      for (const send of this.#subscribers) send(payload);
      return new Response(null, { status: 204 });
    }
    if (request.method !== "GET") return new Response(null, { status: 405 });

    let cleanup = () => {};
    const stream = new ReadableStream({
      start: (controller) => {
        const send = (payload) => {
          // Disconnect a client that stops reading instead of buffering indefinitely.
          if (controller.desiredSize < -32) cleanup();
          else {
            try { controller.enqueue(payload); } catch { cleanup(); }
          }
        };
        const heartbeat = setInterval(() => send(encoder.encode(": heartbeat\n\n")), 25_000);
        cleanup = () => {
          clearInterval(heartbeat);
          this.#subscribers.delete(send);
          try { controller.close(); } catch {}
        };
        this.#subscribers.add(send);
        send(encoder.encode(`event: ready\ndata: ${JSON.stringify({ workspaceId: new URL(request.url).searchParams.get("workspace") })}\n\n`));
      },
      cancel: () => cleanup(),
    });
    return new Response(stream, { headers: eventHeaders });
  }
}
