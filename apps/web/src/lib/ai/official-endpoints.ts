/**
 * Where the AI clients may connect on Cloudflare Workers, and nowhere else.
 *
 * On Node every outbound AI request goes through `safeFetchHttp`, which resolves
 * the name once, refuses private and metadata addresses and pins the connection
 * to the address it checked. That defends against an address somebody chose: a
 * custom endpoint whose name resolves inside the network, or changes its answer
 * between the check and the connection (DNS rebinding). Workers cannot pin, so
 * there the address is not chosen by anybody. It is one of the constants below:
 *
 * - DNS rebinding needs control of the name's records. These names belong to the
 *   providers, and TLS certificate validation in workerd fails the request if
 *   they answer from anywhere without the provider's certificate. Workers also
 *   has no route to the operator's private network, and the
 *   `global_fetch_strictly_public` flag keeps `fetch` on public origins.
 * - Nothing adds to the list: not settings, environment, database or a response.
 *   A redirect is refused, never followed (see `workers-fetch.ts`).
 * - The address is parsed before it is compared, and the parsed form is what is
 *   fetched. Parsing lowercases the host, turns non-ASCII look-alikes into
 *   `xn--` names, drops the default port and resolves `.` and `..`, also when
 *   percent-encoded. A user or password, a trailing dot, any other port or
 *   scheme, and encoded slashes are refused.
 * - Proxy settings do not exist on Workers.
 * - Each client only reaches its own provider, so a key cannot travel to
 *   another one.
 *
 * Left out: Azure OpenAI, whose host names carry the customer's resource name,
 * which anybody can register under the same Microsoft domains; Ollama and
 * OpenAI-compatible servers, whose address is the operator's to choose. Custom
 * endpoints of the listed providers are refused for the same reason.
 */
export const OFFICIAL_AI_ENDPOINTS = Object.freeze({
  openai: Object.freeze({ host: "api.openai.com", path: "/v1" }),
  anthropic: Object.freeze({ host: "api.anthropic.com", path: "/v1" }),
  google: Object.freeze({ host: "generativelanguage.googleapis.com", path: "/v1beta" }),
  xai: Object.freeze({ host: "api.x.ai", path: "/v1" }),
  openrouter: Object.freeze({ host: "openrouter.ai", path: "/api/v1" }),
  groq: Object.freeze({ host: "api.groq.com", path: "/openai/v1" }),
  deepseek: Object.freeze({ host: "api.deepseek.com", path: "/v1" }),
  mistral: Object.freeze({ host: "api.mistral.ai", path: "/v1" }),
  // Together documents both names (docs.together.ai uses api.together.ai).
  togetherai: Object.freeze({ host: "api.together.xyz", alternateHost: "api.together.ai", path: "/v1" }),
  fireworks: Object.freeze({ host: "api.fireworks.ai", path: "/inference/v1" }),
  cerebras: Object.freeze({ host: "api.cerebras.ai", path: "/v1" }),
});

type Endpoint = { host: string; alternateHost?: string; path: string };

const hostsOf = ({ host, alternateHost }: Endpoint) => (alternateHost ? [host, alternateHost] : [host]);

function officialEndpoint(provider: string): Endpoint | undefined {
  return Object.hasOwn(OFFICIAL_AI_ENDPOINTS, provider)
    ? OFFICIAL_AI_ENDPOINTS[provider as keyof typeof OFFICIAL_AI_ENDPOINTS]
    : undefined;
}

export const runsOnWorkers = () => process.env.HARLY_WORKERS_RUNTIME === "1";

/** The parsed address if `provider`'s client may request it, else null. */
export function officialAiUrl(provider: string, address: string): URL | null {
  const endpoint = officialEndpoint(provider);
  if (!endpoint || !URL.canParse(address)) return null;
  const url = new URL(address);
  const allowed =
    url.protocol === "https:" &&
    hostsOf(endpoint).includes(url.hostname) &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    !/%2f|%5c/i.test(url.pathname) &&
    (url.pathname === endpoint.path || url.pathname.startsWith(`${endpoint.path}/`));
  return allowed ? url : null;
}

/**
 * Why a saved or submitted configuration cannot be used on Workers, or null. An
 * endpoint is accepted only when it spells out the official one exactly.
 */
export function workersAiRefusal(
  provider: string,
  baseUrl: string | null | undefined,
): "provider" | "endpoint" | null {
  const endpoint = officialEndpoint(provider);
  if (!endpoint) return "provider";
  const official = hostsOf(endpoint).map((host) => `https://${host}${endpoint.path}`);
  return !baseUrl || official.some((url) => baseUrl === url || baseUrl === `${url}/`) ? null : "endpoint";
}

/** Why the client refused; the settings screen says it in the reader's language. */
export class AiEndpointError extends Error {
  constructor(readonly reason: "address" | "redirect") {
    super(
      reason === "redirect"
        ? "The AI provider answered with a redirect, which Harly does not follow."
        : "On Cloudflare Workers Harly only connects to the official endpoint of the chosen AI provider.",
    );
    this.name = "AiEndpointError";
  }
}

/** The refusal behind `error`, however the AI SDK wrapped it. */
export function endpointRefusal(error: unknown): AiEndpointError["reason"] | null {
  for (let cause = error, depth = 0; cause && depth < 6; depth += 1) {
    if (cause instanceof AiEndpointError) return cause.reason;
    cause = (cause as { cause?: unknown; lastError?: unknown }).lastError ?? (cause as { cause?: unknown }).cause;
  }
  return null;
}
