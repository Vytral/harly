import type { MetadataRoute } from "next";
import { getHarlyPublicOrigin } from "@/lib/public-origin";

export const dynamic = "force-dynamic";

/**
 * Crawl rules for the whole host. The career site (the board at `/`, job and
 * apply pages, other workspaces' `/board/<slug>`) is open; only private areas
 * that hold no public content are blocked.
 *
 * Sign-in and account pages (/login, /signup, /forgot-password, /setup,
 * /portal/login, …) are deliberately NOT disallowed: they answer with
 * `noindex` (metadata and an X-Robots-Tag header), and a crawler only sees
 * that if it may fetch the page. Blocking them here would keep URLs that were
 * indexed before in the results indefinitely.
 */
export default function robots(): MetadataRoute.Robots {
  const origin = getHarlyPublicOrigin();
  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/"],
        disallow: [
          "/api/",
          "/dashboard/",
          "/settings/",
          "/account/",
          "/people/",
          "/onboarding/",
          // Signed-in candidate portal pages (the portal login stays crawlable).
          "/portal/dashboard",
          "/portal/applications",
          "/portal/jobs",
          "/portal/profile",
          "/portal/notifications",
          "/sign/",
        ],
      },
    ],
    sitemap: `${origin}/sitemap.xml`,
  };
}
