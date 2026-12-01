import type { Route } from "next";
import { getTranslations } from "next-intl/server";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { InfoRow, InfoRows } from "@/components/ui/info-row";
import { PageHeader } from "@/components/ui/PageHeader";
import { UserAvatar } from "@/components/ui/UserAvatar";
import type {
  PersonJobRow,
  PersonProfile as PersonProfileData,
} from "@/features/people/actions";
import { PersonAvailabilityCard } from "@/features/people/PersonAvailabilityCard";
import { PersonJobsSection } from "@/features/people/PersonJobsSection";

export async function PersonProfile({
  profile,
  jobs,
}: {
  profile: PersonProfileData;
  jobs: PersonJobRow[];
}) {
  const t = await getTranslations("features.people.PersonProfile");
  const hasAbout = Boolean(profile.bio);
  const hasJobs = jobs.length > 0;
  const hasSpecialties = Boolean(
    profile.specialties?.length || profile.languages?.length,
  );
  const hasContact = Boolean(
    profile.phone ||
      profile.linkedinUrl ||
      profile.githubUrl ||
      profile.websiteUrl,
  );
  const hasAvailability = Boolean(
    profile.timezone ||
      profile.capacityHoursPerWeek ||
      (profile.weeklyAvailability &&
        Object.values(profile.weeklyAvailability).some(
          (ranges) => ranges.length > 0,
        )),
  );

  // The right sidebar only renders cards that have content; when it would be
  // empty, the main column goes full-width so there's no dangling 320px gap.
  const hasSidebar = hasContact || hasSpecialties || hasAvailability;
  // A profile is "sparse" when the main column has no real content to show.
  const mainColumnEmpty = !hasAbout && !hasJobs;

  return (
    <div className="space-y-5">
      <div className="flex items-end gap-4">
        <UserAvatar name={profile.name} src={profile.image} size="xl" className="shrink-0 max-sm:hidden" />
        <PageHeader
          className="min-w-0 flex-1"
          back={{ href: "/people" as Route, label: t("backToPeople") }}
          title={profile.name}
          meta={[profile.jobTitle, profile.username ? `@${profile.username}` : null]}
        />
      </div>

      <div
        className={
          hasSidebar
            ? "grid items-start gap-4 lg:grid-cols-[minmax(0,360px)_1fr]"
            : "grid items-start gap-4"
        }
      >
        {hasSidebar && (
          <div className="space-y-4">
            <ContactCard profile={profile} />
            {hasSpecialties && <SpecialtiesCard profile={profile} />}
            <PersonAvailabilityCard
              timezone={profile.timezone}
              weeklyAvailability={profile.weeklyAvailability}
              capacityHoursPerWeek={profile.capacityHoursPerWeek}
            />
          </div>
        )}

        <div className="min-w-0 space-y-4">
          {hasAbout && (
            <Card>
              <CardHeader>
                <CardTitle>{t("about")}</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="whitespace-pre-line text-body text-near-ink">
                  {profile.bio}
                </p>
              </CardContent>
            </Card>
          )}

          {hasJobs ? (
            <PersonJobsSection jobs={jobs} />
          ) : mainColumnEmpty ? (
            <EmptyState
              variant="filtered"
              title={t("nothingHereYet")}
              description={t("emptyProfile", { name: profile.name })}
            />
          ) : (
            <div className="rounded-[var(--radius-card)] bg-card-inset px-5 py-6 text-center text-sm text-soft-ink">
              {t("notOnAnyJobs")}
            </div>
          )}
        </div>
      </div>

    </div>
  );
}

async function ContactCard({ profile }: { profile: PersonProfileData }) {
  const t = await getTranslations("features.people.PersonProfile");
  const rows: { label: string; value: React.ReactNode }[] = [
    {
      label: t("email"),
      value: (
        <a href={`mailto:${profile.email}`} className="hover:underline">
          {profile.email}
        </a>
      ),
    },
  ];
  if (profile.location) rows.push({ label: t("location"), value: profile.location });
  if (profile.phone) {
    rows.push({
      label: t("phone"),
      value: (
        <a href={`tel:${profile.phone}`} className="hover:underline">
          {profile.phone}
        </a>
      ),
    });
  }
  const external: [string, string | null | undefined][] = [
    ["LinkedIn", profile.linkedinUrl],
    ["GitHub", profile.githubUrl],
    [t("website"), profile.websiteUrl],
  ];
  for (const [label, href] of external) {
    if (!href) continue;
    rows.push({
      label,
      value: (
        <a href={href} target="_blank" rel="noreferrer" className="hover:underline">
          {href.replace(/^https?:\/\/(www\.)?/, "")}
        </a>
      ),
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("contact")}</CardTitle>
      </CardHeader>
      <CardContent>
        <InfoRows>
          {rows.map((row) => (
            <InfoRow key={row.label} label={row.label} value={row.value} />
          ))}
        </InfoRows>
      </CardContent>
    </Card>
  );
}

async function SpecialtiesCard({ profile }: { profile: PersonProfileData }) {
  const t = await getTranslations("features.people.PersonProfile");
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("specialtiesAndLanguages")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {profile.specialties && profile.specialties.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {profile.specialties.map((s) => (
              <Badge key={s} variant="secondary">
                {s}
              </Badge>
            ))}
          </div>
        )}
        {profile.languages && profile.languages.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {profile.languages.map((l) => (
              <Badge key={l} variant="outline">
                {l}
              </Badge>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
