import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import { readFileSync } from "node:fs";
import path from "node:path";

// The product version is the monorepo root package.json version (bumped on
// every release), inlined at build time so client UI can show it.
const harlyVersion = (
  JSON.parse(
    readFileSync(path.join(process.cwd(), "../../package.json"), "utf8"),
  ) as { version?: string }
).version;

// Content-Security-Policy, rolled out in two parts.
//
// Enforced baseline: only directives that cannot break a page. `form-action`
// is deliberately absent: the OAuth consent form posts to our own endpoint,
// which then redirects to the client's registered redirect URI (any host, or a
// custom scheme), and Chromium applies `form-action` to that redirect too.
// `frame-ancestors 'self'` matches the existing X-Frame-Options: SAMEORIGIN, so
// career pages stay embeddable by customers only through the widget script
// (/embed/widget.js is loaded with <script>, which frame-ancestors never
// affects), not through an iframe.
//
// Report-Only: the stricter script/frame policy. Next.js inlines bootstrap
// scripts and our theme bootstrap is inline, so a nonce-based `script-src`
// would need per-request nonces from proxy.ts and fully dynamic rendering.
// Until then this only restricts script sources and frame targets to known
// origins; violations show in the browser console without breaking anything.
const isProd = process.env.NODE_ENV === "production";
const embedHosts =
  "https://www.youtube.com https://www.youtube-nocookie.com https://player.vimeo.com https://www.loom.com";
const contentSecurityPolicy = [
  "frame-ancestors 'self'",
  "object-src 'none'",
  "base-uri 'self'",
].join("; ");
const contentSecurityPolicyReportOnly = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isProd ? "" : " 'unsafe-eval'"}`,
  `frame-src 'self' blob: ${embedHosts}`,
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'self'",
].join("; ");
const workersBuild = process.env.HARLY_WORKERS_BUILD === "1";

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_HARLY_VERSION: harlyVersion ?? "",
    HARLY_WORKERS_RUNTIME: workersBuild ? "1" : "0",
  },
  output: "standalone",
  outputFileTracingRoot: path.join(process.cwd(), "../.."),
  outputFileTracingExcludes: {
    "/*": ["src/lib/ai/surfaces/*.ts"],
  },
  outputFileTracingIncludes: {
    "/api/pdfjs/*": [
      "./node_modules/pdfjs-dist/build/pdf.min.mjs",
      "./node_modules/pdfjs-dist/build/pdf.worker.min.mjs",
    ],
    // Native signing embeds this font in offer letters and signed PDFs; it is
    // read from disk at runtime (src/lib/esign/native/unicode-font-node.ts).
    "/*": [
      "./src/lib/esign/native/fonts/NotoSans-Variable.ttf",
      // The message catalogues are read from disk (src/i18n/catalogs.ts).
      "./messages/*.json",
    ],
  },
  // These controls make the standalone production build deterministic and
  // memory-aware. Turbopack does not need them during `next dev`, and keeping
  // them out of development avoids reserving build workers on small machines.
  experimental: {
    // The proxy buffers request bodies and truncates them past 10 MB. A 10 MB
    // resume sent as base64 (`POST /api/v1/candidates/{id}/files`) is 13.4 MB.
    proxyClientMaxBodySize: "15mb",
    ...(process.env.NODE_ENV === "production"
      ? {
          cpus: 2,
          memoryBasedWorkersCount: false,
          parallelServerBuildTraces: false,
          parallelServerCompiles: false,
          // Some constrained runners can leave the isolated worker waiting
          // indefinitely. CI keeps the faster worker by default, while this
          // escape hatch makes the build recoverable for those environments.
          webpackBuildWorker:
            process.env.HARLY_DISABLE_WEBPACK_BUILD_WORKER !== "1",
          webpackMemoryOptimizations: true,
        }
      : {
          // Keep development predictable across machines. Turbopack's
          // persistent cache can otherwise grow to several GB under .next/dev.
          turbopackFileSystemCacheForDev: false,
        }),
  },
  // Dev only: lets another device on the LAN load dev assets and HMR
  // (hosts from `HARLY_DEV_ORIGINS`, the same list the auth origin check uses).
  allowedDevOrigins: (process.env.HARLY_DEV_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim().replace(/^https?:\/\//, "").replace(/:\d+$/, ""))
    .filter(Boolean),
  typedRoutes: true,
  // The address of a candidate link is its secret: keep it out of the dev request log.
  logging: { incomingRequests: { ignore: [/^\/c\//] } },
  transpilePackages: [
    "@harly/db",
    "@harly/auth",
    "@harly/storage",
    "@harly/emails",
    "@harly/api",
    "@harly/config",
  ],
  serverExternalPackages: [
    "postgres", "unpdf",
    ...(workersBuild ? ["@pdf-lib/fontkit", "pdf-lib", "imapflow", "mailparser", "nodemailer", "mammoth"] : []),
  ],
  // A Workers build checks types in a separate process, so Webpack can release
  // its heap first.
  typescript: workersBuild ? { ignoreBuildErrors: true } : { tsconfigPath: "tsconfig.build.json" },
  webpack(config, { dev, isServer, webpack }) {
    // Webpack's cache on disk held another gigabyte of heap during the server
    // compile, and the image build (4096 MB) ran out. A cold compile is no
    // slower without it. See "Build memory" in CONTRIBUTING.md.
    if (!dev) config.cache = false;
    if (workersBuild) {
      if (isServer) {
        // Only ever run in a browser (canvas, PDF viewer, automation layout), so
        // the Worker bundle does without them.
        config.resolve.alias = { ...config.resolve.alias, "pdfjs-dist$": false, "elkjs/lib/elk.bundled.js$": false };
        config.plugins.push(new webpack.NormalModuleReplacementPlugin(
          /code-highlight-client$/,
          path.join(process.cwd(), "cloudflare/shiki-server.ts"),
        ));
        config.plugins.push(new webpack.NormalModuleReplacementPlugin(
          // Both spellings: "./catalogs" and "@/i18n/catalogs".
          /^(?:\.|@\/i18n)\/catalogs$/,
          path.join(process.cwd(), "src/i18n/catalogs-workers.ts"),
        ));
        config.plugins.push(new webpack.NormalModuleReplacementPlugin(
          /(?:image-processor-node|unicode-font-node)$/,
          path.join(process.cwd(), "src/lib/image-processor-workers.ts"),
        ));
      }
    }
    return config;
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "X-Frame-Options",
            value: "SAMEORIGIN",
          },
          {
            key: "Content-Security-Policy",
            value: contentSecurityPolicy,
          },
          {
            key: "Content-Security-Policy-Report-Only",
            value: contentSecurityPolicyReportOnly,
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          ...(process.env.NODE_ENV === "production"
            ? [
                {
                  key: "Strict-Transport-Security",
                  value: "max-age=31536000; includeSubDomains",
                },
              ]
            : []),
        ],
      },
    ];
  },
};

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");
export default withNextIntl(nextConfig);
