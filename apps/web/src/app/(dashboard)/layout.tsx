import type { Route } from "next";
import type { Metadata, Viewport } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { ClientMessages } from "@/i18n/ClientMessages";
import { HarlyAIProvider } from "@/components/dashboard/HarlyAIWidget";
import { AppHeader } from "@/components/dashboard/AppHeader";
import { MobileTabBar } from "@/components/dashboard/MobileTabBar";
import { PageTitleProvider } from "@/components/dashboard/PageTitleContext";
import { StickyBarProvider } from "@/components/dashboard/StickyBarContext";
import { ShellPageHeading } from "@/components/dashboard/ShellPageHeading";
import { readShellFeed } from "@/features/notifications/shell-feed";
import { getUnreadInboxThreadCount } from "@/features/mailbox/data";
import { parseReleaseVersion } from "@/features/updates/release-version";
import { isDemoMode } from "@harly/config";

import { isLiveSandboxWorkspace } from "@/features/demo/sandbox-access";

import { getWorkspaceContext } from "@/features/workspaces/context";
import { getWorkspaceAiStatus } from "@/lib/ai/config";
import { isAiUsable } from "@/lib/ai/availability-shared";
import { getClientAssistantBranding } from "@/lib/ai/assistant-branding";
import { getCurrentPermissions } from "@/features/workspaces/permissions-server";
import {
  getSidebarBranding,
  listUserWorkspaceOptions,
} from "@/features/workspaces/data";
import { listWorkspaceRoles } from "@/features/workspaces/permissions-server";
import { getMyTasksDueCount } from "@/features/tasks/data";
import { getOwnProfileAction } from "@/features/people/actions";
import { RealtimeProvider } from "@/components/dashboard/RealtimeProvider";
import { RealtimePageSync } from "@/components/dashboard/RealtimePageSync";
import { NOINDEX_METADATA } from "@/lib/seo/noindex";
import { workspaceTitleTemplate } from "@/lib/page-title";
import { secondary } from "@/lib/secondary";

/** Lets the frame reach the screen edges; safe areas are padded in the frame itself. */
export const viewport: Viewport = { viewportFit: "cover" };

/** Running version, read per request so it tracks the deployed image. */
function runningVersion(): string | null {
  const raw = process.env.HARLY_VERSION?.trim() || process.env.NEXT_PUBLIC_HARLY_VERSION || "";
  return parseReleaseVersion(raw) ? raw.replace(/^v/, "") : null;
}

export async function generateMetadata(): Promise<Metadata> {
  const { organization } = await getWorkspaceContext();
  return {
    ...NOINDEX_METADATA,
    title: workspaceTitleTemplate(organization.name),
    icons: {
      icon: organization.logo ?? "/favicon.svg",
    },
  };
}

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { organization, user, role } = await getWorkspaceContext();
  const demo = isDemoMode();
  if (demo && !(await isLiveSandboxWorkspace(organization.id))) {
    // Demo visitors only ever work inside their own sandbox. A session pointing
    // at the shared template (an old shared-account cookie) or at an expired
    // sandbox is sent back to mint a fresh one.
    redirect("/enter" as Route);
  }
  // The frame waits for who is looking, what they may open and the branding.
  // Counts, the bell and the profile link stream in after it.
  const feed = secondary("notifications", readShellFeed(8));
  const inboxCount = secondary("inbox count", getUnreadInboxThreadCount());
  const taskDueCount = secondary("task count", getMyTasksDueCount());
  const username = secondary(
    "own profile",
    getOwnProfileAction().then((profile) => profile?.username ?? null),
  );
  const [workspaceOptions, sidebarLogo, roles, userPermissions, aiStatus, assistantBranding] =
    await Promise.all([
      listUserWorkspaceOptions(),
      getSidebarBranding(organization.id),
      listWorkspaceRoles(),
      getCurrentPermissions(),
      getWorkspaceAiStatus(organization.id),
      getClientAssistantBranding(organization.id),
    ]);
  const assignableRoles = roles.map((r) => ({ key: r.key, name: r.name }));

  const workspace = {
    id: organization.id,
    name: organization.name,
    logoUrl: organization.logo ?? null,
  };
  const t = await getTranslations("pages.dashboardRoot.layout");

  return (
    <ClientMessages scope="app">
      <RealtimeProvider>
        <RealtimePageSync />
        <StickyBarProvider>
          <HarlyAIProvider
            userName={user.name}
            userId={user.id}
            workspaceId={organization.id}
            aiEnabled={isAiUsable(aiStatus)}
            canConfigureAi={userPermissions.includes("settings:edit") && !demo}
            assistant={assistantBranding}
          >
            {/*
            Deel-style shell: a sticky lime-washed header (switcher, pill tabs,
            round actions, sub-nav) over a warm-paper canvas. The page scrolls
            with the document and the content sits in one centred column.
          */}
            <div className="min-h-dvh w-full pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] shell-glow">
              <a
                href="#main-content"
                data-shell-chrome
                className="sr-only focus-visible:not-sr-only focus-visible:fixed focus-visible:left-4 focus-visible:top-4 focus-visible:z-50 focus-visible:rounded-[var(--radius-btn)] focus-visible:bg-near-ink focus-visible:px-3 focus-visible:py-2 focus-visible:text-sm focus-visible:text-pure-snow"
              >
                {t("skipToContent")}
              </a>
              <AppHeader
                user={{
                  name: user.name,
                  email: user.email,
                  image: user.image ?? null,
                }}
                username={username}
                role={role}
                workspace={workspace}
                // Demo: one shared account is a member of the pool workspace(s);
                // hide the switcher so a visitor can't hop into another one.
                workspaceOptions={demo ? [] : workspaceOptions}
                feed={feed}
                userPermissions={userPermissions}
                inboxCount={inboxCount}
                taskDueCount={taskDueCount}
                sidebarLogo={sidebarLogo}
                assignableRoles={assignableRoles}
                demoMode={demo}
                version={runningVersion()}
              />
              <PageTitleProvider>
                <main
                  id="main-content"
                  tabIndex={-1}
                  className="mx-auto w-full max-w-[var(--page-max)] px-4 pb-[calc(3rem+var(--tabbar-offset))] pt-6 outline-none md:px-6 xl:px-8"
                >
                  <ShellPageHeading />
                  {children}
                </main>
              </PageTitleProvider>
              {/* After the content, so the keyboard meets it where the eye does. */}
              <MobileTabBar
                userPermissions={userPermissions}
                inboxCount={inboxCount}
                taskDueCount={taskDueCount}
              />
            </div>
          </HarlyAIProvider>
        </StickyBarProvider>
      </RealtimeProvider>
    </ClientMessages>
  );
}
