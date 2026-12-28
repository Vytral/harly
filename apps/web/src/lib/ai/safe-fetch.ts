import "server-only";

import { safeFetchHttp } from "@/lib/ssrf";

import { isLocalLlmAllowed } from "./local-llm";
import { runsOnWorkers } from "./official-endpoints";
import { officialAiFetch } from "./workers-fetch";

/**
 * `fetch` handed to every AI SDK client. The base URL check only inspects the
 * literal hostname, so a public name that resolves to an internal address (or
 * changes its answer between validation and connect) would still reach the
 * private network. This resolves once, validates every answer, pins the TCP
 * connection to the validated address, and never follows redirects (a 3xx
 * comes back as a plain response the SDK reports as an error).
 *
 * Private and loopback targets are only reachable when the operator opted in
 * with HARLY_ALLOW_LOCAL_LLM=1 (local Ollama, LAN gateways).
 */
export function createSafeAiFetch(
  env: NodeJS.ProcessEnv = process.env,
  transport: typeof safeFetchHttp = safeFetchHttp,
): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    let url: string;
    let options: RequestInit = { ...init };
    if (typeof input === "string") {
      url = input;
    } else if (input instanceof URL) {
      url = input.toString();
    } else {
      url = input.url;
      options = {
        method: input.method,
        headers: input.headers,
        body: input.body ? new Uint8Array(await input.clone().arrayBuffer()) : undefined,
        signal: input.signal,
        ...init,
      };
    }

    // The pinned transport does not decompress, so ask for an identity body.
    const headers = new Headers(options.headers);
    if (!headers.has("accept-encoding")) headers.set("accept-encoding", "identity");
    options.headers = headers;
    options.redirect = "manual";

    return transport(url, options, isLocalLlmAllowed(env));
  }) as typeof fetch;
}

export const safeAiFetch: typeof fetch = (input, init) => createSafeAiFetch()(input, init);

/**
 * The `fetch` for one provider's client. Every AI SDK client is built with it:
 * pinned on Node, limited to the provider's official endpoint on Workers.
 */
export function providerFetch(provider: string): typeof fetch {
  return runsOnWorkers() ? officialAiFetch(provider) : safeAiFetch;
}
