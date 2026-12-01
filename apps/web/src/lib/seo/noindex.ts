import type { Metadata } from "next";

/**
 * Metadata for sign-in, account and staff pages: never indexed, links not
 * followed. robots.txt deliberately does NOT block these paths, because a
 * crawler that may not fetch a page never sees this tag and keeps the URL in
 * its index. The proxy adds the same rule as an `X-Robots-Tag` header.
 */
export const NOINDEX_METADATA = {
  robots: { index: false, follow: false },
} satisfies Metadata;
