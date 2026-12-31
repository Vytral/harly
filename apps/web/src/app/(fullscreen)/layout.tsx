import type { Metadata } from "next";

import { ClientMessages } from "@/i18n/ClientMessages";
import { getWorkspaceContextOrNull } from "@/features/workspaces/context";
import { workspaceTitleTemplate } from "@/lib/page-title";
import { NOINDEX_METADATA } from "@/lib/seo/noindex";

export async function generateMetadata(): Promise<Metadata> {
  const context = await getWorkspaceContextOrNull();
  return {
    ...NOINDEX_METADATA,
    title: context ? workspaceTitleTemplate(context.organization.name) : undefined,
  };
}

/**
 * Focus-mode route group. Deliberately bare: no AppSidebar, no global TopBar,
 * no padded <main>. Global providers (ThemeProvider, Tooltip, Toaster) live in
 * the root layout above this group, so editors here still get them. Auth / org
 * / 2FA is enforced by proxy.ts on the /dashboard prefix , the URL is unchanged
 * by this route group, so no guard is needed here.
 *
 * No font is registered here on purpose: Onest is the single family (DESIGN.md),
 * inherited from the root layout. Builder chrome used to load Cal Sans as a
 * third display face , `.font-cal` now resolves to Onest 600 tight in
 * globals.css, so existing call sites keep working without a second download.
 *
 * `overflow-clip`, not `hidden`: a hidden box is still programmatically
 * scrollable (focus(), scrollIntoView(), caret moves), which shifted the whole
 * editor up and left a blank page. Clip cannot be scrolled at all.
 */
export default function FullscreenLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <ClientMessages scope="app">
      <div className="relative h-dvh w-full overflow-clip bg-paper">{children}</div>
    </ClientMessages>
  );
}
