import { AsyncLocalStorage } from "node:async_hooks";
import { supportedEmailLocales } from "@harly/config/email-locale";
import { withDatabaseScope } from "@harly/db";
import { keepAlive } from "@harly/db/background";
import releasePackage from "../../../package.json" with { type: "json" };
import openNext from "../.open-next/worker.js";
import { seedSchedules } from "./jobs.js";
import { renderWorkerSvg } from "../src/lib/image-processor-worker-svg.ts";

export { HarlyJob } from "./jobs.js";
export { HarlyRealtime } from "./realtime.js";

let loadedCatalogs;

function getCatalogs(request, assets) {
  // Parsed catalogs contain public text and no request I/O handles. Share a
  // completed load across invocations, but never hold a request-owned promise.
  if (loadedCatalogs) return Promise.resolve(loadedCatalogs);
  return Promise.all(supportedEmailLocales.map(async (locale) => {
    const url = new URL(`/_harly/locales/${locale}.json`, request.url);
    const result = await assets.fetch(new Request(url));
    if (!result.ok) throw new Error(`Locale asset unavailable: ${locale}.`);
    return [locale, await result.json()];
  })).then((entries) => {
    loadedCatalogs = Object.fromEntries(entries);
    return loadedCatalogs;
  });
}

let loadedFont;

async function getFont(request, assets) {
  if (loadedFont) return loadedFont;
  const url = new URL("/_harly/NotoSans-Variable.ttf", request.url);
  const result = await assets.fetch(new Request(url));
  if (!result.ok) throw new Error("The signing font asset is unavailable.");
  loadedFont = new Uint8Array(await result.arrayBuffer());
  return loadedFont;
}

function preserveResponseScope(response) {
  const reader = response.body.getReader();
  const inScope = AsyncLocalStorage.snapshot();
  let finish;
  const complete = new Promise((resolve) => { finish = resolve; });
  const body = new ReadableStream({
    async pull(controller) {
      try {
        const chunk = await inScope(() => reader.read());
        if (chunk.done) {
          controller.close();
          finish();
        } else {
          controller.enqueue(chunk.value);
        }
      } catch (error) {
        controller.error(error);
        finish();
      }
    },
    async cancel(reason) {
      try { await inScope(() => reader.cancel(reason)); } finally { finish(); }
    },
  });
  return {
    response: new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    }),
    complete,
  };
}

function hasVerifiedDatabaseUrl(value) {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const url = new URL(value);
  return ["postgres:", "postgresql:"].includes(url.protocol) &&
    url.searchParams.get("sslmode") === "verify-full";
}

const worker = {
  async fetch(request, env, ctx) {
    if (!hasVerifiedDatabaseUrl(env.DATABASE_URL)) {
      return Response.json({ error: "Workers requires a PostgreSQL URL with verified TLS." }, {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      });
    }
    // OpenNext's after() and cache work is kept like any other background work:
    // the request's connections close once it settles, or at the scope's limit.
    // Run handlers with the Worker runtime's actual bindings.
    // A realtime answer is a stream its room owns: what OpenNext waits on for it
    // lasts as long as the stream, and must not hold connections.
    const stream = new URL(request.url).pathname === "/api/realtime";
    let inScope;
    const nextContext = {
      props: ctx.props,
      passThroughOnException: ctx.passThroughOnException.bind(ctx),
      waitUntil(promise) {
        if (!stream) inScope(keepAlive, Promise.resolve(promise), "after() or page cache");
        ctx.waitUntil(promise);
      },
    };
    let resolveResponse;
    let rejectResponse;
    const response = new Promise((resolve, reject) => {
      resolveResponse = resolve;
      rejectResponse = reject;
    });
    const lifetime = withDatabaseScope(env.DATABASE_URL, async () => {
      inScope = AsyncLocalStorage.snapshot();
      try {
        const catalogs = await getCatalogs(request, env.ASSETS);
        const readFont = () => getFont(request, env.ASSETS);
        const result = await openNext.fetch(request, {
          ...env,
          STORAGE_PROVIDER: "s3",
          HARLY_VERSION: env.HARLY_VERSION ?? releasePackage.version,
          IMAGES: env.HARLY_IMAGES,
          HARLY_RENDER_SVG: async (input, maxPixels) => renderWorkerSvg(input, maxPixels, await readFont()),
          HARLY_READ_FONT: readFont,
          HARLY_CATALOGS: catalogs,
        }, nextContext);
        // Realtime sends a room stream after authorization. The room owns it
        // and the HTTP request may already release its database connections.
        if (!result.body || stream) {
          resolveResponse(result);
        } else {
          const scoped = preserveResponseScope(result);
          resolveResponse(scoped.response);
          await scoped.complete;
        }
      } catch (error) {
        rejectResponse(error);
      }
    }).catch(rejectResponse);
    ctx.waitUntil(lifetime);
    return response;
  },

  scheduled(_event, env, ctx) {
    if (!hasVerifiedDatabaseUrl(env.DATABASE_URL)) {
      throw new Error("Workers requires a PostgreSQL URL with verified TLS.");
    }
    ctx.waitUntil(seedSchedules(env));
  },
};

export default worker;
