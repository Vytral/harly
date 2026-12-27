import { getTranslations } from "next-intl/server";
import { UserRound } from "lucide-react";

import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/PageHeader";
import { listPeopleAction } from "@/features/people/actions";
import { PeopleTable, type PersonListRow } from "@/features/people/PeopleTable";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("pages.people.page.title");
}

export default async function PeoplePage() {
  await requirePagePermission("members:read");
  const t = await getTranslations("pages.people.page");
  const rows = await listPeopleAction();

  const people: PersonListRow[] = rows.map((row) => ({
    id: row.id,
    name: row.name,
    email: row.email,
    image: row.image,
    jobTitle: row.jobTitle,
    username: row.username,
    timezone: row.timezone,
    specialties: row.specialties ?? [],
    role: row.role,
  }));

  return (
    <div className="space-y-5">
      <PageHeader title={t("title")} />

      {people.length === 0 ? (
        <EmptyState
          icon={UserRound}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
        />
      ) : (
        <PeopleTable rows={people} />
      )}
    </div>
  );
}
