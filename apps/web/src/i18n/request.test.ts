import { beforeEach, describe, expect, it, vi } from "vitest";

const getCookie = vi.hoisted(() => vi.fn());
const getHeader = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: getCookie }),
  headers: async () => ({ get: getHeader }),
}));
vi.mock("next-intl/server", () => ({ getRequestConfig: (callback: unknown) => callback }));
const careerLocale = vi.hoisted(() => vi.fn());
vi.mock("@/features/career-page/site-locale", () => ({ careerSiteLocaleForPath: careerLocale }));
// The candidate's own language has its database test; here nothing is stored.
vi.mock("./candidate-locale", async (original) => ({
  ...(await original<typeof import("./candidate-locale")>()),
  storedCandidateLocale: async () => null,
}));
import request from "./request";

// The mock returns the request callback so we can exercise cookie validation.
const configure = request as unknown as () => Promise<{ locale: string; messages: Record<string, unknown> }>;

describe("locale request configuration", () => {
  beforeEach(() => {
    getCookie.mockReset();
    getHeader.mockReset();
    careerLocale.mockReset();
    careerLocale.mockResolvedValue(null);
    vi.stubEnv("DEMO_MODE", "");
  });
  it("uses English for missing or invalid preferences", async () => {
    expect((await configure()).locale).toBe("en");
    getCookie.mockReturnValue({ value: "../../es" });
    expect((await configure()).locale).toBe("en");
  });
  it("falls back to Accept-Language when no cookie is set", async () => {
    getHeader.mockReturnValue("de-DE,de;q=0.9");
    expect((await configure()).locale).toBe("de");
    getCookie.mockReturnValue({ value: "fr" });
    expect((await configure()).locale).toBe("fr");
  });
  it("ignores Accept-Language in demo mode unless a language was picked", async () => {
    vi.stubEnv("DEMO_MODE", "true");
    try {
      getHeader.mockReturnValue("es-ES,es;q=0.9");
      expect((await configure()).locale).toBe("en");
      getCookie.mockReturnValue({ value: "es" });
      expect((await configure()).locale).toBe("es");
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it.each(["en", "es", "pt-BR", "de", "fr", "nl-NL"])("loads %s", async (locale) => {
    getCookie.mockReturnValue({ value: locale });
    const result = await configure();
    expect(result.locale).toBe(locale);
    expect(result.messages.forgotPassword).toBeDefined();
  });

  it("renders a career page in the career site's language, whatever the visitor's", async () => {
    getHeader.mockImplementation((name: string) =>
      name === "x-harly-pathname" ? "/jobs/engineer" : "es-ES,es;q=0.9",
    );
    getCookie.mockReturnValue({ value: "fr" });
    careerLocale.mockResolvedValue("en");
    const result = await configure();
    expect(careerLocale).toHaveBeenCalledWith("/jobs/engineer");
    expect(result.locale).toBe("en");
  });
  it("renders a Spanish career site in Spanish for an English visitor", async () => {
    getHeader.mockImplementation((name: string) =>
      name === "x-harly-pathname" ? "/" : "en-US,en;q=0.9",
    );
    careerLocale.mockResolvedValue("es");
    const result = await configure();
    expect(result.locale).toBe("es");
    expect(result.messages.forgotPassword).toBeDefined();
  });
  it("keeps the visitor's language outside career pages", async () => {
    getHeader.mockImplementation((name: string) =>
      name === "x-harly-pathname" ? "/portal/login" : "es-ES,es;q=0.9",
    );
    expect((await configure()).locale).toBe("es");
  });
});
