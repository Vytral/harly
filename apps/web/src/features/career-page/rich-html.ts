import sanitizeHtml from "sanitize-html";

import type { Translate } from "./translate";

/**
 * Isomorphic sanitizer for recruiter-authored rich text (career intro, job
 * descriptions). Runs identically on the server and in the browser, so the
 * SSR HTML already contains the sanitized content, with no post-mount fill and
 * no flash. Anything outside the allow-list is dropped, `javascript:` / `data:`
 * URLs never survive, and only a small set of inline styles is kept.
 */

const TAGS = [
  ...sanitizeHtml.defaults.allowedTags,
  "h1",
  "h2",
  "img",
  "iframe",
  "video",
  "source",
  "figure",
  "figcaption",
  "s",
  "u",
  "mark",
  "del",
  "sub",
  "sup",
];

/** Embeds are limited to these video hosts; any other iframe is dropped. */
const ALLOWED_IFRAME_HOSTNAMES = [
  "youtube.com",
  "www.youtube.com",
  "www.youtube-nocookie.com",
  "player.vimeo.com",
  "www.loom.com",
];

const STYLE_VALUE = /^[#\w\s%.,()-]+$/;

/**
 * Opt-in placeholder for third-party embeds. Embeds are the organization's
 * choice; the visitor still has to opt in. `t` is `labels.careerPage.embed`.
 */
export function embedPlaceholderHtml(t: Translate): string {
  return `<div class="not-prose my-4 rounded-[12px] border border-hairline bg-card-inset px-4 py-5 text-center"><p class="text-sm text-soft-ink">${t("notice")}</p><button type="button" data-allow-embeds class="mt-3 inline-flex items-center justify-center rounded-[10px] bg-near-ink px-3.5 py-2 text-[13px] font-semibold text-pure-snow">${t("allowEmbeds")}</button></div>`;
}

const IFRAME_RE = /<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi;

export function sanitizeRichHtml(
  html: string,
  opts: { allowEmbeds: boolean; placeholder: string },
): string {
  if (!html) return "";
  const clean = sanitizeHtml(html, {
    allowedTags: TAGS,
    allowedAttributes: {
      a: ["href", "title", "target", "rel"],
      img: ["src", "alt", "title", "width", "height", "loading"],
      iframe: ["src", "title", "width", "height", "allow", "allowfullscreen", "frameborder", "loading", "sandbox"],
      video: ["src", "controls", "autoplay", "muted", "loop", "playsinline", "width", "height", "poster"],
      source: ["src", "type"],
      th: ["colspan", "rowspan"],
      td: ["colspan", "rowspan"],
      // No `class`: recruiter HTML must not reach the app's utility classes
      // (fixed/inset overlays could spoof UI on a public page).
      "*": ["style"],
    },
    allowedStyles: {
      "*": {
        color: [STYLE_VALUE],
        "background-color": [STYLE_VALUE],
        "text-align": [/^(left|right|center|justify)$/],
        "font-weight": [/^(normal|bold|[1-9]00)$/],
        "font-style": [/^(normal|italic)$/],
        "text-decoration": [/^(none|underline|line-through)$/],
      },
    },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    allowedSchemesAppliedToAttributes: ["href", "src", "poster"],
    allowProtocolRelative: false,
    allowedIframeHostnames: ALLOWED_IFRAME_HOSTNAMES,
    allowIframeRelativeUrls: false,
    // A disallowed host strips `src` but leaves an empty iframe; drop it.
    exclusiveFilter: (frame) => frame.tag === "iframe" && !frame.attribs.src,
    transformTags: {
      iframe: (tagName, attribs) => ({
        tagName,
        attribs: {
          ...attribs,
          sandbox: "allow-scripts allow-same-origin allow-presentation",
        },
      }),
      a: (tagName, attribs) => {
        const next = { ...attribs };
        if (next.target === "_blank") next.rel = "noopener noreferrer";
        return { tagName, attribs: next };
      },
    },
  });
  // Iframes were sanitized above (http(s) src only). Without embed consent they
  // are replaced by an opt-in placeholder, string-side so SSR and client agree.
  return opts.allowEmbeds ? clean : clean.replace(IFRAME_RE, () => opts.placeholder);
}
