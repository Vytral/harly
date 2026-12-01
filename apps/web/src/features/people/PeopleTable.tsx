"use client";

import Link from "next/link";
import type { Route } from "next";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { FILTER_ALL } from "@/components/ui/data-table";
import {
  DataTableCard,
  FilterBar,
  FilterChip,
  FilterCountButton,
  SearchPill,
  TotalLine,
  dataTable,
  dataTd,
  dataTh,
  DataTableRow,
} from "@/components/ui/data-table";
import { cn } from "@/lib/utils";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { StatusPill } from "@/components/ui/status-pill";
import { personProfileHref } from "./href";

export type PersonListRow = {
  id: string;
  name: string;
  email: string;
  image: string | null;
  jobTitle: string | null;
  username: string | null;
  timezone: string | null;
  specialties: string[];
  role: string;
};

export function PeopleTable({ rows }: { rows: PersonListRow[] }) {
  const t = useTranslations("features.people.peopleTable");
  const tRoles = useTranslations("shell.userMenu.roles");
  const [query, setQuery] = useState("");
  const [role, setRole] = useState(FILTER_ALL);
  const [specialty, setSpecialty] = useState(FILTER_ALL);

  const roleOptions = useMemo(
    () => Array.from(new Set(rows.map((r) => r.role))).sort(),
    [rows],
  );
  const specialtyOptions = useMemo(
    () => Array.from(new Set(rows.flatMap((r) => r.specialties))).sort(),
    [rows],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((row) => {
      if (role !== FILTER_ALL && row.role !== role) return false;
      if (specialty !== FILTER_ALL && !row.specialties.includes(specialty))
        return false;
      if (!q) return true;
      return (
        row.name.toLowerCase().includes(q) ||
        (row.jobTitle?.toLowerCase().includes(q) ?? false) ||
        (row.username?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [rows, query, role, specialty]);

  // Columns nobody has filled in are left out instead of a column of "None".
  const showSpecialties = rows.some((row) => row.specialties.length > 0);
  const showTimezone = rows.some((row) => Boolean(row.timezone));

  const filtersActive = Boolean(query) || role !== FILTER_ALL || specialty !== FILTER_ALL;
  const activeCount = [role, specialty].filter((v) => v !== FILTER_ALL).length;
  const clear = () => {
    setQuery("");
    setRole(FILTER_ALL);
    setSpecialty(FILTER_ALL);
  };

  return (
    <DataTableCard>
      <FilterBar>
        <SearchPill
          value={query}
          onChange={setQuery}
          placeholder={t("searchPlaceholder")}
          label={t("searchLabel")}
        />
        <FilterCountButton count={activeCount} onClear={clear} />
        {roleOptions.length > 1 && (
          <FilterChip
            label={t("role")}
            value={role}
            onChange={setRole}
            options={roleOptions}
            labelMap={Object.fromEntries(
              roleOptions.map((option) => [option, tRoles.has(option) ? tRoles(option) : option]),
            )}
          />
        )}
        {specialtyOptions.length > 0 && (
          <FilterChip
            label={t("specialty")}
            value={specialty}
            onChange={setSpecialty}
            options={specialtyOptions}
          />
        )}
      </FilterBar>

      <TotalLine total={filtered.length} noun={t("nounSingular")} pluralNoun={t("nounPlural")} />

      {filtered.length === 0 ? (
        <EmptyState
          variant="filtered"
          icon={Search}
          title={t("noMatchTitle")}
          description={t("noMatchHelp")}
          action={
            filtersActive ? (
              <Button variant="outline" size="sm" onClick={clear}>
                {t("clearFilters")}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="relative overflow-x-auto">
          <table className={dataTable}>
            <thead>
              <tr>
                <th scope="col" className={dataTh}>{t("columnPerson")}</th>
                <th scope="col" className={cn(dataTh, "hidden sm:table-cell")}>{t("role")}</th>
                {showSpecialties ? (
                  <th scope="col" className={cn(dataTh, "hidden md:table-cell")}>{t("columnSpecialties")}</th>
                ) : null}
                {showTimezone ? (
                  <th scope="col" className={cn(dataTh, "hidden sm:table-cell")}>{t("columnTimezone")}</th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {filtered.map((person) => (
                <PersonRow
                  key={person.id}
                  person={person}
                  showSpecialties={showSpecialties}
                  showTimezone={showTimezone}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </DataTableCard>
  );
}

function PersonRow({
  person,
  showSpecialties,
  showTimezone,
}: {
  person: PersonListRow;
  showSpecialties: boolean;
  showTimezone: boolean;
}) {
  const t = useTranslations("features.people.peopleTable");
  const tRoles = useTranslations("shell.userMenu.roles");
  const router = useRouter();
  const href = personProfileHref(person) as Route;

  return (
    <DataTableRow onActivate={() => router.push(href)} className="h-16">
      <td className={cn(dataTd, "py-2")}>
        <Link
          href={href}
          className="flex min-w-0 items-center gap-3 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
        >
          <UserAvatar name={person.name} src={person.image} size="lg" className="size-10" />
          <span className="min-w-0">
            <span className="block truncate text-body font-medium text-near-ink group-hover/row:underline">
              {person.name}
            </span>
            <span className="block truncate text-caption text-soft-ink">
              {person.jobTitle ? `${person.jobTitle} · ${person.email}` : person.email}
            </span>
          </span>
        </Link>
      </td>
      <td className={cn(dataTd, "hidden sm:table-cell")}>
        <StatusPill tone="neutral" dot={false}>
          {tRoles.has(person.role) ? tRoles(person.role) : person.role}
        </StatusPill>
      </td>
      {showSpecialties ? (
      <td className={cn(dataTd, "hidden max-w-[260px] md:table-cell")}>
        {person.specialties.length > 0 ? (
          <span className="flex flex-wrap gap-1">
            {person.specialties.slice(0, 3).map((item) => (
              <span
                key={item}
                className="rounded-full bg-card-inset px-2 py-0.5 text-caption font-medium text-soft-ink"
              >
                {item}
              </span>
            ))}
            {person.specialties.length > 3 ? (
              <span className="text-caption text-soft-ink">+{person.specialties.length - 3}</span>
            ) : null}
          </span>
        ) : (
          <span className="text-faint-ink">{t("none")}</span>
        )}
      </td>
      ) : null}
      {showTimezone ? (
        <td className={cn(dataTd, "hidden whitespace-nowrap text-small text-soft-ink sm:table-cell")}>
          {person.timezone ?? <span className="text-faint-ink">{t("none")}</span>}
        </td>
      ) : null}
    </DataTableRow>
  );
}
