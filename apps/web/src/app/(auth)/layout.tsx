import { Suspense } from "react";

import { ClientMessages } from "@/i18n/ClientMessages";
import { NOINDEX_METADATA } from "@/lib/seo/noindex";

export const metadata = NOINDEX_METADATA;

export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Password managers (Keeper, LastPass…) inject nodes into these forms before
  // React hydrates. The boundary keeps React's recovery to this subtree instead
  // of re-rendering the whole document, root <head> scripts included.
  return (
    <ClientMessages scope="entry">
      <div className="relative min-h-screen overflow-hidden bg-paper text-foreground antialiased">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 overflow-hidden"
        >
          <div className="absolute -top-40 left-1/2 h-[480px] w-[760px] -translate-x-1/2 rounded-full bg-sage opacity-50 blur-3xl" />
        </div>
        <div className="relative z-10">
          <Suspense>{children}</Suspense>
        </div>
      </div>
    </ClientMessages>
  );
}
