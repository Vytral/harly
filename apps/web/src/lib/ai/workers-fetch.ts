import "server-only";

import { officialAiUrl } from "./official-endpoints";

/**
 * The `fetch` of one provider's client on Cloudflare Workers: the Workers
 * `fetch`, only towards that provider's official endpoint and without following
 * redirects. See `official-endpoints.ts` for why that is enough there.
 */
export function officialAiFetch(provider: string): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    let address: string;
    let options: RequestInit = { ...init };
    if (typeof input === "string") {
      address = input;
    } else if (input instanceof URL) {
      address = input.href;
    } else {
      address = input.url;
      options = {
        method: input.method,
        headers: input.headers,
        body: input.body ? new Uint8Array(await input.clone().arrayBuffer()) : undefined,
        signal: input.signal,
        ...init,
      };
    }

    const url = officialAiUrl(provider, address);
    // The address is left out of the message: it can end up in logs.
    if (!url) {
      throw new Error("On Cloudflare Workers Harly only connects to the official endpoint of the chosen AI provider.");
    }
    const headers = new Headers(options.headers);
    headers.delete("host");

    const response = await fetch(url.href, { ...options, headers, redirect: "manual" });
    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel();
      throw new Error("The AI provider answered with a redirect, which Harly does not follow.");
    }
    return response;
  }) as typeof fetch;
}
