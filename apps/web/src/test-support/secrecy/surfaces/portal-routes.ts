import { defineSurface, type Surface } from "../surface";
import type { World } from "../worlds";

/** Status, headers and body: everything a browser or script receives. */
export async function response(result: Response | Promise<Response>) {
  const res = await result;
  const bytes = Buffer.from(await res.arrayBuffer());
  const type = res.headers.get("content-type") ?? "";
  const headers = Object.fromEntries(res.headers);
  const body = type.includes("json") ? JSON.parse(bytes.toString("utf8") || "null") : bytes.toString("utf8");
  if (!type.includes("pdf")) return { status: res.status, headers, body };
  // A generated PDF embeds its ids and the time, so its text is compared, not its bytes.
  delete headers["content-length"];
  const { extractText } = await import("unpdf");
  return { status: res.status, headers, body: (await extractText(new Uint8Array(bytes))).text };
}

const get = async (url: string) => new (await import("next/server")).NextRequest(url);
const params = <T>(value: T) => ({ params: Promise.resolve(value) });

// The CSV holds the profile and job titles, no application state.
const exportData = (format: "json" | "csv") =>
  defineSurface({
    name: `portal data export (${format})`,
    covers: { routes: ["api/portal/privacy/export/route.ts"] },
    reveals: format === "json" ? "after" : "never",
    observe: async () => {
      const { GET } = await import("@/app/api/portal/privacy/export/route");
      const result = await response(GET(new Request(`http://harly.test/export?format=${format}`)));
      if (typeof result.body !== "string") (result.body as { exportedAt?: string }).exportedAt = "<now>";
      return result;
    },
  });

const offerRoute = (
  name: string,
  file: string,
  load: () => Promise<{ GET: (request: never, context: never) => Promise<Response> }>,
) =>
  defineSurface({
    name,
    covers: { routes: [file] },
    reveals: "never",
    // Generating and reading the letter takes a third of the whole run.
    heldOnly: file.includes("/letter/"),
    observe: async (world: World) => {
      const { GET } = await load();
      const result = await response(GET((await get("http://harly.test/offer")) as never, params({ offerId: world.ids.offer }) as never));
      const body = result.body as { exportedAt?: string };
      if (body?.exportedAt) body.exportedAt = "<now>";
      return result;
    },
  });

export const portalRouteSurfaces: Surface[] = [
  exportData("json"),
  exportData("csv"),
  offerRoute("portal offer letter", "api/portal/offers/[offerId]/letter/route.ts", () => import("@/app/api/portal/offers/[offerId]/letter/route")),
  offerRoute("portal offer evidence", "api/portal/offers/[offerId]/evidence/route.ts", () => import("@/app/api/portal/offers/[offerId]/evidence/route")),
  offerRoute("portal offer signing fields", "api/portal/offers/[offerId]/fields/route.ts", () => import("@/app/api/portal/offers/[offerId]/fields/route")),
  defineSurface({
    name: "native signing link",
    covers: {
      routes: [
        "sign/[token]/page.tsx",
        "api/native-sign/[token]/route.ts",
        // These answer from the same token inspection and read no application.
        "api/native-sign/[token]/copy/route.ts",
        "api/native-sign/[token]/decline/route.ts",
        "api/native-sign/[token]/document/route.ts",
        "api/native-sign/[token]/fields/route.ts",
        "api/native-sign/[token]/submit/route.ts",
      ],
    },
    reveals: "never",
    observe: async (world) => {
      const { GET } = await import("@/app/api/native-sign/[token]/route");
      return response(GET((await get("http://harly.test/sign")) as never, params({ token: world.signingToken })));
    },
  }),
  defineSurface({
    name: "public jobs API",
    covers: {
      routes: ["api/public/v1/jobs/route.ts", "api/public/v1/jobs/[slug]/route.ts"],
    },
    reveals: "never",
    observe: async (world) => {
      const list = await import("@/app/api/public/v1/jobs/route");
      const one = await import("@/app/api/public/v1/jobs/[slug]/route");
      const query = `?workspace=${world.slug}`;
      return [
        await response(list.GET((await get(`http://harly.test/jobs${query}`)) as never, {} as never)),
        await response(one.GET((await get(`http://harly.test/jobs/${world.jobSlug}${query}`)) as never, params({ slug: world.jobSlug }) as never)),
      ];
    },
  }),
];
