"use client";

import Link from "next/link";
import type { Route } from "next";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { DataTable, DataTableCard, TotalLine, type Column } from "@/components/ui/data-table";
import { Filters, type FilterDef } from "@/components/ui/filters";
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

type Key = "q" | "role" | "specialty";

export function PeopleTable({ rows }: { rows: PersonListRow[] }) {
  const t = useTranslations("features.people.peopleTable");
  const tRoles = useTranslations("shell.userMenu.roles");
  const router = useRouter();
  const [values, setValues] = useState<Partial<Record<Key, string[]>>>({});
  const query = values.q?.[0] ?? "";
  const role = values.role?.[0];
  const specialty = values.specialty?.[0];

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
      if (role && row.role !== role) return false;
      if (specialty && !row.specialties.includes(specialty)) return false;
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

  const roleLabel = (value: string) => (tRoles.has(value) ? tRoles(value) : value);
  const filters: FilterDef<Key>[] = [];
  if (roleOptions.length > 1) {
    filters.push({
      key: "role",
      label: t("role"),
      kind: "select",
      options: roleOptions.map((value) => ({ value, label: roleLabel(value) })),
    });
  }
  if (specialtyOptions.length > 0) {
    filters.push({
      key: "specialty",
      label: t("specialty"),
      kind: "select",
      options: specialtyOptions.map((value) => ({ value, label: value })),
    });
  }
  const clear = () => setValues({});

  const href = (person: PersonListRow) => personProfileHref(person) as Route;

  const identity = (person: PersonListRow) => (
    <Link
      href={href(person)}
      className="group/name flex min-w-0 max-w-[360px] items-center gap-3 rounded-md py-2 outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
    >
      <UserAvatar name={person.name} src={person.image} size="lg" className="size-10" />
      <span className="min-w-0">
        <span className="block truncate text-body font-medium text-near-ink group-hover/name:underline max-lg:whitespace-normal max-lg:[overflow-wrap:anywhere]">
          {person.name}
        </span>
        <span className="block truncate text-caption text-soft-ink max-lg:whitespace-normal max-lg:[overflow-wrap:anywhere]">
          {person.jobTitle ? `${person.jobTitle} · ${person.email}` : person.email}
        </span>
      </span>
    </Link>
  );

  const rolePill = (person: PersonListRow) => (
    <StatusPill tone="neutral" dot={false}>
      {roleLabel(person.role)}
    </StatusPill>
  );

  const columns: Column<PersonListRow>[] = [
    { id: "person", header: t("columnPerson"), sortKey: "name", cell: identity },
    { id: "role", header: t("role"), cell: rolePill },
  ];
  if (showSpecialties) {
    columns.push({
      id: "specialties",
      header: t("columnSpecialties"),
      priority: "lg",
      cell: (person) =>
        person.specialties.length > 0 ? (
          <span className="flex max-w-[260px] flex-wrap gap-1">
            {person.specialties.slice(0, 3).map((item) => (
              <span key={item} className="rounded-full bg-card-inset px-2 py-0.5 text-caption font-medium text-soft-ink">
                {item}
              </span>
            ))}
            {person.specialties.length > 3 ? (
              <span className="text-caption text-soft-ink">+{person.specialties.length - 3}</span>
            ) : null}
          </span>
        ) : (
          <span className="text-faint-ink">{t("none")}</span>
        ),
    });
  }
  if (showTimezone) {
    columns.push({
      id: "timezone",
      header: t("columnTimezone"),
      priority: "md",
      cell: (person) => (
        <span className="whitespace-nowrap text-small text-soft-ink">
          {person.timezone ?? <span className="text-faint-ink">{t("none")}</span>}
        </span>
      ),
    });
  }

  return (
    <DataTableCard>
      <Filters
        search={{ key: "q", label: t("searchLabel"), placeholder: t("searchPlaceholder"), debounceMs: 0 }}
        filters={filters}
        values={values}
        onChange={(key, value) => setValues((current) => ({ ...current, [key]: value ?? undefined }))}
        onClear={clear}
      />

      <TotalLine total={filtered.length} noun={t("nounSingular")} pluralNoun={t("nounPlural")} />

      <DataTable
        label={t("columnPerson")}
        rows={filtered}
        rowId={(person) => person.id}
        rowLabel={(person) => person.name}
        columns={columns}
        // The server reads them by name; announced, not chosen.
        sort={{ key: "name", dir: "asc" }}
        onRowClick={(person) => router.push(href(person))}
        renderMobileRow={(person) => (
          <div className="min-w-0">
            {identity(person)}
            <p className="pb-1">{rolePill(person)}</p>
          </div>
        )}
        empty={
          <EmptyState
            variant="filtered"
            icon={Search}
            title={t("noMatchTitle")}
            description={t("noMatchHelp")}
            action={
              <Button variant="outline" size="sm" onClick={clear}>
                {t("clearFilters")}
              </Button>
            }
          />
        }
      />
    </DataTableCard>
  );
}
