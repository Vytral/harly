/**
 * The report-only Content-Security-Policy. Built for each request rather than in
 * next.config.ts, because where pictures may come from depends on the storage
 * the operator configured, which a published image does not know when built.
 *
 * `img-src` is not enforced. Career pages and job posts show pictures from any
 * address a workspace typed, and a client-side navigation keeps the policy of
 * the first document, so no narrow list is safe to block with yet.
 */

export type CspSurface = "dashboard" | "portal" | "public";

type Env = Partial<Record<string, string | undefined>>;

const EMBED_HOSTS =
  "https://www.youtube.com https://www.youtube-nocookie.com https://player.vimeo.com https://www.loom.com";

/** Profile pictures that come with a sign-in through these providers. */
const SIGN_IN_PICTURES = [
  "https://lh3.googleusercontent.com",
  "https://avatars.githubusercontent.com",
  "https://media.licdn.com",
];

/** Candidate pictures (Gravatar, GitHub) and the integration logos in Settings. */
const DASHBOARD_PICTURES = ["https://www.gravatar.com", "https://github.com", "https://cdn.jsdelivr.net"];

function originOf(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
}

/** Where this installation serves uploaded pictures from, besides itself. */
function ownOrigins(env: Env): string[] {
  const storage =
    env.STORAGE_PROVIDER !== "s3"
      ? null
      : env.S3_PUBLIC_URL
        ? originOf(env.S3_PUBLIC_URL)
        : // The address the S3 adapter stores when no public one is set.
          originOf(`https://${env.S3_BUCKET}.s3.${env.S3_REGION ?? "auto"}.amazonaws.com`);
  // Stored pictures and email previews may name the instance by its public address.
  return [originOf(env.HARLY_URL ?? env.NEXT_PUBLIC_APP_URL), storage].filter((origin): origin is string => Boolean(origin));
}

export function imageSources(surface: CspSurface, env: Env): string[] {
  const own = ["'self'", "data:", "blob:", ...ownOrigins(env)];
  const sources =
    surface === "public"
      ? // A workspace's own career page pictures live wherever it says.
        [...own, "https:"]
      : surface === "portal"
        ? [...own, ...SIGN_IN_PICTURES]
        : [...own, ...SIGN_IN_PICTURES, ...DASHBOARD_PICTURES];
  return [...new Set(sources)];
}

export function reportOnlyPolicy(surface: CspSurface, env: Env): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${env.NODE_ENV === "production" ? "" : " 'unsafe-eval'"}`,
    `img-src ${imageSources(surface, env).join(" ")}`,
    `frame-src 'self' blob: ${EMBED_HOSTS}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'self'",
  ].join("; ");
}
