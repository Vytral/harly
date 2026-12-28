import { isDemoMode } from "@harly/config";
import { getTranslations } from "next-intl/server";

import { getWorkspaceContext } from "@/features/workspaces/context";
import { getOwnProfileAction } from "@/features/people/actions";
import { getSecurityPasskeys } from "@/features/security/data";
import { UnsavedChangesProvider } from "@/components/ui/form-section";
import { LanguageSelector } from "@/i18n/LanguageSelector";
import { PageTitle } from "@/components/dashboard/PageTitleContext";
import { AccountSettingsPanel } from "@/features/account/AccountSettingsPanel";
import { EmailLanguagePreference } from "@/features/account/EmailLanguagePreference";
import { TwoFactorCard } from "@/features/security/TwoFactorCard";
import { PasskeysCard } from "@/features/security/PasskeysCard";
import { listMySessionsAction } from "@/features/security/session-actions";
import { getMyNotificationScreen } from "@/features/comms/preference-screen";
import { NotificationPreferencesPanel } from "@/features/comms/NotificationPreferencesPanel";
import { InterviewAvailabilitySection } from "@/features/scheduling/InterviewAvailabilitySection";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("pages.account.page.title");
}

export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const { tab } = await searchParams;
  const t = await getTranslations("pages.account.page");
  const { user } = await getWorkspaceContext();
  const demoLocked = isDemoMode();
  const profile = await getOwnProfileAction();
  const sessions = await listMySessionsAction();
  const notifications = await getMyNotificationScreen();

  let userPasskeys: Awaited<ReturnType<typeof getSecurityPasskeys>> = [];
  try {
    userPasskeys = await getSecurityPasskeys(user.id);
  } catch {
    // passkeys table may not exist yet
  }

  const twoFactorEnabled =
    "twoFactorEnabled" in user && typeof user.twoFactorEnabled === "boolean"
      ? user.twoFactorEnabled
      : false;

  return (
    <UnsavedChangesProvider>
      <div className="space-y-5">
        <PageTitle title={t("title")} />
        <AccountSettingsPanel
          demoLocked={demoLocked}
          defaultTab={tab === "security" ? "security" : "profile"}
          user={{
            id: user.id,
            name: profile?.name ?? user.name,
            email: profile?.email ?? user.email,
            image: profile?.image ?? user.image ?? null,
            jobTitle: profile?.jobTitle ?? null,
            phone: profile?.phone ?? null,
            location: profile?.location ?? null,
            bio: profile?.bio ?? null,
            linkedinUrl: profile?.linkedinUrl ?? null,
            githubUrl: profile?.githubUrl ?? null,
            websiteUrl: profile?.websiteUrl ?? null,
            username: profile?.username ?? null,
            timezone: profile?.timezone ?? null,
            specialties: profile?.specialties ?? null,
            languages: profile?.languages ?? null,
            weeklyAvailability: profile?.weeklyAvailability ?? null,
            capacityHoursPerWeek: profile?.capacityHoursPerWeek ?? null,
            createdAt: (user as Record<string, unknown>).createdAt as Date | undefined,
          }}
          securitySlot={
            <>
              <TwoFactorCard enabled={twoFactorEnabled} />
              <PasskeysCard initialPasskeys={userPasskeys} demoLocked={demoLocked} />
            </>
          }
          preferencesSlot={
            <>
              <LanguageSelector />
              <EmailLanguagePreference
                initialValue={profile?.preferredEmailLocale ?? null}
                demoLocked={demoLocked}
              />
            </>
          }
          sessions={sessions}
          notificationsSlot={<NotificationPreferencesPanel screen={notifications} />}
          interviewSlot={<InterviewAvailabilitySection userId={user.id} />}
        />
      </div>
    </UnsavedChangesProvider>
  );
}
