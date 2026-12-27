import type { getWorkspaceEmailBranding } from "@/lib/email/branding";

export type EncryptedValue = { ciphertext: string; iv: string; tag: string };

export function nativeBrandingProps(
  branding: Awaited<ReturnType<typeof getWorkspaceEmailBranding>>,
) {
  return {
    companyName: branding.name || "Harly",
    companyLogoUrl: branding.logoUrl ?? undefined,
    hideBranding: branding.hideBranding,
    accentColor: branding.primaryColor ?? undefined,
    socialLinks: branding.socialLinks,
  };
}
