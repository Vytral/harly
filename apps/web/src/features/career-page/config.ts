/**
 * Career-page builder config. Stored as `workspaceSettings.careerPageConfig`
 * (jsonb). A `template` picks a preset look; every section below is then fully
 * overridable, so "todo personalizable". Client- and server-safe.
 */
import { z } from "zod";

import { defaultLocale, isLocale, locales, type Locale } from "@/i18n/config";

export const careerTemplates = ["minimal", "playful", "ashby", "join", "showcase"] as const;
export type CareerTemplate = (typeof careerTemplates)[number];

export const fontFamilies = ["sans", "serif", "display", "mono"] as const;
export type FontFamily = (typeof fontFamilies)[number];

export const colorModes = ["light", "dark"] as const;
export type ColorMode = (typeof colorModes)[number];

export type CareerChip = { label: string; icon?: string };
export type CareerStat = { label: string; value: string; icon?: string };
export type CareerValue = { title: string; body: string; art?: string };
export type CareerFaqItem = { q: string; a: string };
export type CareerTestimonial = { quote: string; name: string; role: string; avatar: string };
export type CareerProcessStep = { title: string; body?: string };

/** Max steps in the "How we hire" block. */
export const MAX_PROCESS_STEPS = 8;

export const socialPlatforms = [
  "x",
  "linkedin",
  "github",
  "instagram",
  "youtube",
  "facebook",
  "discord",
  "website",
] as const;
export type SocialPlatform = (typeof socialPlatforms)[number];

export type CareerSocialLink = { platform: SocialPlatform; url: string };

export type CareerSeo = {
  /** Public pages are discoverable unless the workspace explicitly opts out. */
  indexable: boolean;
  /** Optional overrides. Empty values fall back to the workspace branding. */
  title: string;
  description: string;
  faviconUrl: string | null;
  socialImageUrl: string | null;
};

export type CareerPageConfig = {
  /** Empty string = not configured yet → public board falls back to legacy. */
  template: CareerTemplate | "";
  /**
   * The career site's language, chosen by the recruiter. Every public career
   * surface of the workspace (board, job and apply pages, legal pages, the
   * embed widget) renders in it, whatever the visitor's own language.
   */
  language: Locale;
  hero: {
    headline: string;
    subhead: string;
    imageUrl: string | null;
    /** "gradient" = customizable left→right colour wash; "none" = bare image. */
    overlay: "gradient" | "none";
    /** Gradient start colour (left). null = derive from theme accent. */
    overlayFrom: string | null;
    /** Gradient end colour (right). null = fade to transparent. */
    overlayTo: string | null;
    /** Logo placement in header. */
    logoPosition: "left" | "center" | "right";
    /** Show workspace name next to logo. */
    showName: boolean;
    /** Hide the headline text (useful when using full logo as the hero statement). */
    showHeadline: boolean;
    /** Minimal: show a full banner instead of the clean topbar. */
    bannerEnabled: boolean;
    /** Minimal banner: dark overlay opacity 0–100. */
    overlayOpacity: number;
    /** Which logo asset to show , square mark or full wordmark. */
    logoType: "logo" | "fullLogo";
    /** Banner-only: full logo variants uploaded for the hero banner. The banner
     *  background has an adjustable dark overlay, so the dark variant (white
     *  letters) is the sensible default. Null → fall back to the workspace logo. */
    bannerLogoLight: string | null;
    bannerLogoDark: string | null;
    /** Which banner logo variant to display. Defaults to "dark" (white letters). */
    bannerLogoVariant: "light" | "dark";
    /** Text label for the "View jobs" CTA button. */
    ctaButtonText: string;
    /** Small badge above the headline (Showcase). "" = template default ("We're hiring"). */
    eyebrow?: string;
  };
  intro: { body: string; chips: CareerChip[] };
  overview: { enabled: boolean; title: string; stats: CareerStat[] };
  gallery: { enabled: boolean; images: string[]; autoplay: boolean; speed: "slow" | "normal" };
  values: { enabled: boolean; title: string; items: CareerValue[] };
  testimonials: { enabled: boolean; title: string; items: CareerTestimonial[] };
  faq: { enabled: boolean; title: string; items: CareerFaqItem[] };
  positions: { title: string; filters: Array<"department" | "location" | "type"> };
  /** `color` overrides the accent for the CTA banner. `url` is where the CTA
   *  button points ("" = fall back to the workspace website). */
  cta: {
    enabled: boolean;
    title: string;
    body: string;
    color: string | null;
    buttonText: string;
    url?: string;
  };
  /** "How we hire": numbered interview steps (career page and job page). */
  process?: { enabled: boolean; title: string; steps: CareerProcessStep[] };
  footer: {
    socials: CareerSocialLink[];
    /** Legal page slugs to show as links in the footer (e.g. ["privacy-policy", "terms-of-service"]). */
    legalLinks: string[];
  };
  seo: CareerSeo;
  theme: {
    mode: ColorMode;
    background: string;
    font: FontFamily;
    accent: string | null;
    rounded: "soft" | "sharp";
  };
};

/**
 * Seed text the builder puts into a new or reset career page: headings,
 * button labels and the Playful sample content. Recruiters edit it freely;
 * once stored it is their content. Localized in the message catalogs under
 * `careerPagePresets` (presetCopyFor in preset-copy.ts); English lives here as
 * the default and is kept identical to en.json by config.test.ts.
 */
export const ENGLISH_PRESET_COPY = {
  viewJobs: "View jobs",
  getInTouch: "Get in touch",
  careers: "Careers",
  joinUs: "Join us",
  overview: "Overview",
  ourValues: "Our values",
  testimonials: "Testimonials",
  faq: "Frequently asked questions",
  ourOpenPositions: "Our open positions",
  openPositions: "Open positions",
  howWeHire: "How we hire",
  about: "About",
  benefits: "Benefits",
  showcaseHeadline: "Build what's next with us",
  seeOpenRoles: "See open roles",
  inNumbers: "In numbers",
  whyYoullLikeIt: "Why you'll like it here",
  fromTheTeam: "From the team",
  openRoles: "Open roles",
  showcaseCtaTitle: "Don't see your role?",
  showcaseCtaBody: "We're always glad to meet great people. Tell us what you'd like to work on.",
  playfulIntro:
    "People are our main asset and our main concern. We care about your skills, but even more about who you are. This is a great place for curious, positive people who like to build together.",
  chipPeople: "People",
  chipPersonality: "Personality",
  chipPassion: "Passion",
  chipPositive: "Positive",
  chipCraft: "Craft",
  statFounded: "Founded",
  statTeam: "Team",
  statLocations: "Locations",
  statNotSet: "Not set",
  valueAgileTitle: "Agile",
  valueAgileBody: "We adapt our roadmap to what users actually need.",
  valueOpenTitle: "Open",
  valueOpenBody: "Our methods are transparent and co-constructed.",
  valueInventiveTitle: "Inventive",
  valueInventiveBody: "We invest heavily in figuring things out.",
  valuePresentTitle: "Present",
  valuePresentBody: "We are proactive and we listen.",
  playfulCtaTitle: "Don't see a role that fits?",
  playfulCtaBody: "We are always opening new opportunities for great people. Reach out.",
};
export type PresetCopy = typeof ENGLISH_PRESET_COPY;

function emptyConfig(copy: PresetCopy, language: Locale): CareerPageConfig {
  return {
    template: "",
    language,
    hero: {
      headline: "",
      subhead: "",
      imageUrl: null,
      overlay: "gradient",
      overlayFrom: null,
      overlayTo: null,
      logoPosition: "center",
      showName: true,
      showHeadline: true,
      bannerEnabled: false,
      overlayOpacity: 40,
      logoType: "logo",
      bannerLogoLight: null,
      bannerLogoDark: null,
      bannerLogoVariant: "dark",
      ctaButtonText: copy.viewJobs,
      eyebrow: "",
    },
    intro: { body: "", chips: [] },
    overview: { enabled: false, title: copy.overview, stats: [] },
    gallery: { enabled: false, images: [], autoplay: false, speed: "slow" },
    values: { enabled: false, title: copy.ourValues, items: [] },
    testimonials: { enabled: false, title: copy.testimonials, items: [] },
    faq: { enabled: false, title: copy.faq, items: [] },
    positions: { title: copy.ourOpenPositions, filters: ["department", "location"] },
    cta: { enabled: false, title: "", body: "", color: null, buttonText: copy.getInTouch, url: "" },
    process: { enabled: false, title: copy.howWeHire, steps: [] },
    footer: { socials: [], legalLinks: [] },
    seo: { indexable: true, title: "", description: "", faviconUrl: null, socialImageUrl: null },
    theme: { mode: "light", background: "#ffffff", font: "sans", accent: null, rounded: "soft" },
  };
}

/** Fallback for fields missing from stored config (stored data predates i18n seeds: English). */
const EMPTY: CareerPageConfig = emptyConfig(ENGLISH_PRESET_COPY, defaultLocale);

/**
 * Preset seeds, what the builder loads when a template is first chosen or
 * reset. `copy` is the seed text in the career site's language (English by
 * default) and `language` is kept on the result.
 */
export const CAREER_PRESETS: Record<
  CareerTemplate,
  (copy?: PresetCopy, language?: Locale) => CareerPageConfig
> = {
  minimal: (copy = ENGLISH_PRESET_COPY, language = defaultLocale) => {
    const base = emptyConfig(copy, language);
    return {
      ...base,
      template: "minimal",
      hero: {
        ...base.hero,
        headline: copy.careers,
        overlay: "none",
        logoPosition: "left",
        bannerEnabled: false,
        overlayOpacity: 40,
        logoType: "fullLogo" as const,
        ctaButtonText: copy.viewJobs,
      },
      positions: { title: copy.openPositions, filters: ["department", "location"] },
      cta: { ...base.cta, buttonText: copy.getInTouch },
      theme: { mode: "light", background: "#ffffff", font: "sans", accent: null, rounded: "sharp" },
    };
  },
  playful: (copy = ENGLISH_PRESET_COPY, language = defaultLocale) => {
    const base = emptyConfig(copy, language);
    return {
      ...base,
      template: "playful",
      hero: { ...base.hero, headline: copy.joinUs },
      intro: {
        body: copy.playfulIntro,
        chips: [
          { label: copy.chipPeople, icon: "users" },
          { label: copy.chipPersonality, icon: "heart" },
          { label: copy.chipPassion, icon: "flame" },
          { label: copy.chipPositive, icon: "smile" },
          { label: copy.chipCraft, icon: "sparkles" },
        ],
      },
      overview: {
        enabled: true,
        title: copy.overview,
        stats: [
          { label: copy.statFounded, value: "2024", icon: "calendar" },
          { label: copy.statTeam, value: copy.statNotSet, icon: "users" },
          { label: copy.statLocations, value: copy.statNotSet, icon: "map-pin" },
        ],
      },
      gallery: { enabled: true, images: [], autoplay: true, speed: "slow" },
      values: {
        enabled: true,
        title: copy.ourValues,
        items: [
          { title: copy.valueAgileTitle, body: copy.valueAgileBody },
          { title: copy.valueOpenTitle, body: copy.valueOpenBody },
          { title: copy.valueInventiveTitle, body: copy.valueInventiveBody },
          { title: copy.valuePresentTitle, body: copy.valuePresentBody },
        ],
      },
      positions: { title: copy.ourOpenPositions, filters: ["department", "location", "type"] },
      cta: {
        ...base.cta,
        enabled: true,
        title: copy.playfulCtaTitle,
        body: copy.playfulCtaBody,
        buttonText: copy.getInTouch,
      },
      theme: { mode: "light", background: "#FFF9E6", font: "sans", accent: "#f4c100", rounded: "soft" },
    };
  },
  ashby: (copy = ENGLISH_PRESET_COPY, language = defaultLocale) => {
    const base = emptyConfig(copy, language);
    return {
      ...base,
      template: "ashby",
      hero: { ...base.hero, headline: copy.joinUs, overlay: "none", logoPosition: "left" },
      values: { enabled: true, title: copy.ourValues, items: [] },
      positions: { title: copy.openPositions, filters: ["department", "location", "type"] },
      cta: { ...base.cta, buttonText: copy.getInTouch },
    };
  },
  join: (copy = ENGLISH_PRESET_COPY, language = defaultLocale) => {
    const base = emptyConfig(copy, language);
    return {
      ...base,
      template: "join",
      hero: { ...base.hero, headline: copy.joinUs, logoPosition: "left", showHeadline: true },
      // Optional sections start OFF — the profile tabs only show up once the
      // admin adds real content (no demo content ever ships to prod).
      overview: { enabled: false, title: copy.about, stats: [] },
      values: { enabled: false, title: copy.benefits, items: [] },
      positions: { title: copy.openPositions, filters: ["department", "location"] },
      cta: { ...base.cta, buttonText: copy.getInTouch },
      theme: { mode: "light", background: "#ffffff", font: "sans", accent: null, rounded: "soft" },
    };
  },
  showcase: (copy = ENGLISH_PRESET_COPY, language = defaultLocale) => {
    const base = emptyConfig(copy, language);
    return {
      ...base,
      template: "showcase",
      hero: {
        ...base.hero,
        headline: copy.showcaseHeadline,
        overlay: "none",
        logoPosition: "left",
        ctaButtonText: copy.seeOpenRoles,
        eyebrow: "",
      },
      // Sections render only once they hold real content (no demo content in prod).
      overview: { enabled: true, title: copy.inNumbers, stats: [] },
      values: { enabled: true, title: copy.whyYoullLikeIt, items: [] },
      testimonials: { enabled: true, title: copy.fromTheTeam, items: [] },
      process: { enabled: false, title: copy.howWeHire, steps: [] },
      positions: { title: copy.openRoles, filters: ["department", "location", "type"] },
      cta: {
        ...base.cta,
        enabled: false,
        title: copy.showcaseCtaTitle,
        body: copy.showcaseCtaBody,
        buttonText: copy.getInTouch,
        url: "",
      },
      theme: { mode: "light", background: "#f5f5f4", font: "sans", accent: null, rounded: "soft" },
    };
  },
};

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

const LEGAL_SLUGS = new Set([
  "privacy-policy",
  "terms-of-service",
  "cookie-policy",
  "candidate-notice",
  "ai-transparency-notice",
]);

function isValidHexColor(s: string): boolean {
  return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(s);
}

function validRounded(v: unknown, fallback: "soft" | "sharp"): "soft" | "sharp" {
  return (["soft", "sharp"] as const).includes(v as "soft" | "sharp")
    ? (v as "soft" | "sharp")
    : fallback;
}

/** Coerce raw jsonb into a complete, safe config (deep-merged over EMPTY). */
export function normalizeCareerPageConfig(raw: unknown): CareerPageConfig {
  const r = (raw ?? {}) as Partial<CareerPageConfig>;
  const base = structuredClone(EMPTY);
  const template = careerTemplates.includes(r.template as CareerTemplate)
    ? (r.template as CareerTemplate)
    : "";

  return {
    template,
    // Existing workspaces wrote their content in English (the seeds were
    // English), so a missing or unknown language means English.
    language: typeof r.language === "string" && isLocale(r.language) ? r.language : base.language,
    hero: {
      headline: r.hero?.headline ?? base.hero.headline,
      subhead: r.hero?.subhead ?? base.hero.subhead,
      imageUrl: safeImageUrl(r.hero?.imageUrl),
      // Old configs stored "tint"; treat anything but "none" as the gradient.
      overlay: r.hero?.overlay === "none" ? "none" : "gradient",
      overlayFrom: typeof r.hero?.overlayFrom === "string" && isValidHexColor(r.hero.overlayFrom)
        ? r.hero.overlayFrom
        : base.hero.overlayFrom,
      overlayTo: typeof r.hero?.overlayTo === "string" && isValidHexColor(r.hero.overlayTo)
        ? r.hero.overlayTo
        : base.hero.overlayTo,
      logoPosition: (["left", "center", "right"] as const).includes(r.hero?.logoPosition as "left" | "center" | "right")
        ? (r.hero!.logoPosition as "left" | "center" | "right")
        : base.hero.logoPosition,
      showName: typeof r.hero?.showName === "boolean" ? r.hero.showName : base.hero.showName,
      showHeadline: typeof r.hero?.showHeadline === "boolean" ? r.hero.showHeadline : base.hero.showHeadline,
      bannerEnabled: typeof r.hero?.bannerEnabled === "boolean" ? r.hero.bannerEnabled : base.hero.bannerEnabled,
      overlayOpacity: typeof r.hero?.overlayOpacity === "number" ? Math.min(100, Math.max(0, r.hero.overlayOpacity)) : base.hero.overlayOpacity,
      logoType: (["logo", "fullLogo"] as const).includes(r.hero?.logoType as "logo" | "fullLogo") ? (r.hero!.logoType as "logo" | "fullLogo") : base.hero.logoType,
      bannerLogoLight: safeImageUrl(r.hero?.bannerLogoLight),
      bannerLogoDark: safeImageUrl(r.hero?.bannerLogoDark),
      bannerLogoVariant: (["light", "dark"] as const).includes(r.hero?.bannerLogoVariant as "light" | "dark") ? (r.hero!.bannerLogoVariant as "light" | "dark") : base.hero.bannerLogoVariant,
      ctaButtonText: typeof r.hero?.ctaButtonText === "string" && r.hero.ctaButtonText.trim() ? r.hero.ctaButtonText.trim() : base.hero.ctaButtonText,
      eyebrow: typeof r.hero?.eyebrow === "string" ? r.hero.eyebrow.trim().slice(0, 60) : "",
    },
    intro: {
      body: r.intro?.body ?? base.intro.body,
      chips: asArray<CareerChip>(r.intro?.chips),
    },
    overview: {
      enabled: Boolean(r.overview?.enabled),
      title: r.overview?.title ?? base.overview.title,
      stats: asArray<CareerStat>(r.overview?.stats),
    },
    gallery: {
      enabled: Boolean(r.gallery?.enabled),
      images: asArray<unknown>(r.gallery?.images)
        .map(safeImageUrl)
        .filter((url): url is string => url !== null),
      autoplay: Boolean(r.gallery?.autoplay),
      speed: r.gallery?.speed === "normal" ? "normal" : "slow",
    },
    values: {
      enabled: Boolean(r.values?.enabled),
      title: r.values?.title ?? base.values.title,
      items: asArray<CareerValue>(r.values?.items),
    },
    testimonials: {
      enabled: Boolean(r.testimonials?.enabled),
      title: r.testimonials?.title ?? base.testimonials.title,
      items: asArray<unknown>(r.testimonials?.items).flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const value = item as Partial<CareerTestimonial>;
        if (
          typeof value.quote !== "string" ||
          typeof value.name !== "string" ||
          typeof value.role !== "string"
        ) {
          return [];
        }
        return [{
          quote: value.quote,
          name: value.name,
          role: value.role,
          avatar: safeImageUrl(value.avatar) ?? "",
        }];
      }),
    },
    faq: {
      enabled: Boolean(r.faq?.enabled),
      title: r.faq?.title ?? base.faq.title,
      items: asArray<CareerFaqItem>(r.faq?.items),
    },
    positions: {
      title: r.positions?.title ?? base.positions.title,
      filters: asArray<unknown>(r.positions?.filters).filter(
        (filter): filter is "department" | "location" | "type" =>
          filter === "department" || filter === "location" || filter === "type",
      ),
    },
    cta: {
      enabled: Boolean(r.cta?.enabled),
      title: r.cta?.title ?? base.cta.title,
      body: r.cta?.body ?? base.cta.body,
      color: typeof r.cta?.color === "string" && isValidHexColor(r.cta.color)
        ? r.cta.color
        : base.cta.color,
      buttonText: typeof r.cta?.buttonText === "string" && r.cta.buttonText.trim() ? r.cta.buttonText.trim() : base.cta.buttonText,
      url: safeHttpUrl(r.cta?.url) ?? "",
    },
    process: normalizeProcess(r.process),
    footer: {
      socials: asArray<CareerSocialLink>(r.footer?.socials).filter(
        (social) =>
          social &&
          socialPlatforms.includes(social.platform) &&
          typeof social.url === "string" &&
          (social.url.trim() === "" || safeHttpUrl(social.url) !== null),
      ),
      legalLinks: asArray<string>(r.footer?.legalLinks).filter((slug) =>
        LEGAL_SLUGS.has(slug),
      ),
    },
    seo: {
      indexable: typeof r.seo?.indexable === "boolean" ? r.seo.indexable : base.seo.indexable,
      title: typeof r.seo?.title === "string" ? r.seo.title.trim().slice(0, 70) : base.seo.title,
      description: typeof r.seo?.description === "string" ? r.seo.description.trim().slice(0, 180) : base.seo.description,
      faviconUrl: safeImageUrl(r.seo?.faviconUrl),
      socialImageUrl: safeImageUrl(r.seo?.socialImageUrl),
    },
    theme: {
      mode: colorModes.includes(r.theme?.mode as ColorMode) ? (r.theme!.mode as ColorMode) : base.theme.mode,
      background: typeof r.theme?.background === "string" && isValidHexColor(r.theme.background)
        ? r.theme.background
        : base.theme.background,
      font: fontFamilies.includes(r.theme?.font as FontFamily) ? (r.theme!.font as FontFamily) : base.theme.font,
      accent: typeof r.theme?.accent === "string" && isValidHexColor(r.theme.accent)
        ? r.theme.accent
        : base.theme.accent,
      rounded: validRounded(r.theme?.rounded, base.theme.rounded),
    },
  };
}

function normalizeProcess(raw: unknown): NonNullable<CareerPageConfig["process"]> {
  const p = (raw && typeof raw === "object" ? raw : {}) as Partial<
    NonNullable<CareerPageConfig["process"]>
  >;
  return {
    enabled: Boolean(p.enabled),
    title: typeof p.title === "string" ? p.title : "How we hire",
    steps: asArray<unknown>(p.steps)
      .flatMap((step): CareerProcessStep[] => {
        if (!step || typeof step !== "object") return [];
        const v = step as Partial<CareerProcessStep>;
        if (typeof v.title !== "string") return [];
        return [{ title: v.title, body: typeof v.body === "string" ? v.body : "" }];
      })
      .slice(0, MAX_PROCESS_STEPS),
  };
}

/** Normalise a user-provided image URL: blank or invalid → null. */
export function safeImageUrl(url: unknown): string | null {
  if (typeof url !== "string" || !url.trim()) return null;
  const value = url.trim();
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? value
      : null;
  } catch {
    return null;
  }
}

/** Validate external links without allowing script/data URLs. */
export function safeHttpUrl(url: unknown): string | null {
  if (typeof url !== "string" || !url.trim()) return null;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.toString()
      : null;
  } catch {
    return null;
  }
}

/** True when a template has been chosen → render the new career page. */
export function isCareerPageConfigured(config: CareerPageConfig): boolean {
  return config.template !== "";
}

/** Default canvas colour for each mode. */
export const MODE_BG: Record<ColorMode, string> = {
  light: "#ffffff",
  dark: "#0b0b0c",
};

/**
 * Perceived-luminance test for a #rgb/#rrggbb colour. Used to keep the canvas
 * background and the colour mode coherent (dark mode → dark canvas), so a mode
 * switch never leaves light text on a light background.
 */
export function isLightColor(hex: string): boolean {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  if (full.length !== 6) return true;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  // Relative luminance (sRGB-weighted), 0–255.
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 140;
}

// --- Validation (builder save) ----------------------------------------------
const s = (max: number) => z.string().max(max);
const optionalImageUrl = z
  .string()
  .max(600)
  .refine((value) => value === "" || safeImageUrl(value) !== null, "Image URL must use http(s) or a local path.")
  .nullable();
const imageUrlValue = z
  .string()
  .max(600)
  .refine((value) => value === "" || safeImageUrl(value) !== null, "Image URL must use http(s) or a local path.");
const optionalHexColor = z
  .string()
  .refine((value) => value === "" || isValidHexColor(value), "Use a valid hex color.")
  .nullable();
const chip = z.object({ label: s(40), icon: s(40).optional() });
const stat = z.object({ label: s(40), value: s(60), icon: s(40).optional() });
const value = z.object({ title: s(60), body: s(400), art: s(200).optional() });

export const careerPageConfigSchema = z.object({
  template: z.enum([...careerTemplates, ""] as const),
  language: z.enum(locales).default(defaultLocale),
  hero: z.object({
    headline: s(120),
    subhead: s(200),
    imageUrl: optionalImageUrl,
    overlay: z.enum(["gradient", "none"]),
    overlayFrom: optionalHexColor,
    overlayTo: optionalHexColor,
    logoPosition: z.enum(["left", "center", "right"]),
    showName: z.boolean(),
    showHeadline: z.boolean(),
    bannerEnabled: z.boolean(),
    overlayOpacity: z.number().min(0).max(100),
    logoType: z.enum(["logo", "fullLogo"]),
    bannerLogoLight: optionalImageUrl,
    bannerLogoDark: optionalImageUrl,
    bannerLogoVariant: z.enum(["light", "dark"]),
    ctaButtonText: s(60),
    eyebrow: s(60).optional(),
  }),
  intro: z.object({ body: s(20000), chips: z.array(chip).max(12) }),
  overview: z.object({
    enabled: z.boolean(),
    title: s(60),
    stats: z.array(stat).max(8),
  }),
  gallery: z.object({
    enabled: z.boolean(),
    images: z.array(imageUrlValue).max(12),
    autoplay: z.boolean(),
    speed: z.enum(["slow", "normal"]),
  }),
  values: z.object({
    enabled: z.boolean(),
    title: s(60),
    items: z.array(value).max(8),
  }),
  testimonials: z.object({
    enabled: z.boolean(),
    title: s(60),
    items: z.array(z.object({ quote: s(600), name: s(60), role: s(60), avatar: imageUrlValue })).max(12),
  }),
  faq: z.object({
    enabled: z.boolean(),
    title: s(60),
    items: z.array(z.object({ q: s(200), a: s(2000) })).max(20),
  }),
  positions: z.object({
    title: s(60),
    filters: z.array(z.enum(["department", "location", "type"])).max(3),
  }),
  cta: z.object({
    enabled: z.boolean(),
    title: s(120),
    body: s(400),
    color: optionalHexColor,
    buttonText: s(60),
    url: s(600)
      .refine((value) => value === "" || safeHttpUrl(value) !== null, "Use a full http(s) link.")
      .optional(),
  }),
  process: z
    .object({
      enabled: z.boolean(),
      title: s(60),
      steps: z
        .array(z.object({ title: s(80), body: s(400).optional() }))
        .max(MAX_PROCESS_STEPS),
    })
    .optional(),
  footer: z.object({
    socials: z.array(z.object({ platform: z.enum(socialPlatforms), url: s(600).refine((value) => !value || safeHttpUrl(value) !== null, "Social links must use http(s).") })).max(8),
    legalLinks: z.array(s(80)).max(10),
  }),
  seo: z.object({
    indexable: z.boolean().default(true),
    title: s(70),
    description: s(180),
    faviconUrl: optionalImageUrl,
    socialImageUrl: optionalImageUrl,
  }),
  theme: z.object({
    mode: z.enum(["light", "dark"]),
    background: s(20).refine(isValidHexColor, "Use a valid hex color."),
    font: z.enum(["sans", "serif", "display", "mono"]),
    accent: optionalHexColor,
    rounded: z.enum(["soft", "sharp"]),
  }),
});
