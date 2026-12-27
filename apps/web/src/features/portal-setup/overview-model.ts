import type { PortalMethodKey } from "@/lib/portal-auth-methods-core";

export type PortalOverview = {
  enabled: boolean;
  /** The workspace has said yes or no; "later" is not an answer. */
  answered: boolean;
  takenByAnother: boolean;
  emailReady: boolean;
  address: string;
  addressIsLocal: boolean;
  methods: PortalMethodKey[];
  showStatus: boolean;
  messages: boolean;
  withdraw: boolean;
};

export type PortalChoice = "yes" | "no" | "later";

/** An address only this machine or its network can open. */
export function isLocalAddress(address: string): boolean {
  const host = new URL(address).hostname;
  return (
    host === "localhost" ||
    host === "[::1]" ||
    /\.(localhost|local|test|internal)$/.test(host) ||
    /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0)/.test(host)
  );
}

/** What a candidate without a password can do to get in the first time. */
export function firstEntryWithoutEmail(methods: PortalMethodKey[]): "access_code" | "provider" | "none" {
  if (methods.includes("accessCode")) return "access_code";
  return methods.some((key) => key === "google" || key === "github" || key === "linkedin") ? "provider" : "none";
}

/** The confirmation email signs a new applicant in (candidate-links/first-entry). */
export function confirmationSignsIn(overview: Pick<PortalOverview, "emailReady" | "methods">): boolean {
  return overview.emailReady && (overview.methods.includes("password") || overview.methods.includes("magicLink"));
}
