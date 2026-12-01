"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "@/lib/notification-island/toast";

import {
  createCustomRole,
  deleteCustomRole,
  updateCustomRole,
} from "@/features/workspaces/roles-actions";
import {
  BUILTIN_ROLE_DESCRIPTIONS,
  PERMISSION_GROUPS,
  isBuiltinRole,
  type RoleScope,
  type Permission,
} from "@/features/workspaces/permissions";
import { DrawerLayout } from "@/features/candidates/DrawerLayout";
import {
  LoaderCircleIcon,
  Trash2Icon,
} from "lucide-react";
import { AvatarGroup, AvatarGroupCount } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetClose, SheetTrigger } from "@/components/ui/sheet";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { cn } from "@/lib/utils";

export type RoleSummary = {
  key: string;
  name: string;
  permissions: Permission[];
  scope: RoleScope;
  isBuiltin: boolean;
  isOwner: boolean;
  editable: boolean;
  memberCount: number;
  members: {
    id: string;
    name: string;
    image?: string | null;
  }[];
};

const TOTAL_PERMISSIONS = PERMISSION_GROUPS.reduce(
  (n, g) => n + g.permissions.length,
  0,
);

export function RolesManager({ roles }: { roles: RoleSummary[] }) {
  const t = useTranslations("features.workspaces.rolesManager");
  const [editing, setEditing] = useState<RoleSummary | null>(null);

  return (
    <Card className="gap-0 overflow-hidden py-0">
      <div className="hidden grid-cols-[minmax(0,1fr)_140px_180px_88px] items-center gap-4 border-b border-hairline bg-card-inset px-5 py-2.5 text-caption font-medium text-soft-ink md:grid">
        <span>{t("roleColumn")}</span>
        <span>{t("membersColumn")}</span>
        <span>{t("permissions")}</span>
        <span className="sr-only">{t("edit")}</span>
      </div>
      <ul className="divide-y divide-hairline">
        {roles.map((role) => {
          const fullAccess = role.key === "owner" || role.key === "admin";
          const pct = fullAccess
            ? 100
            : Math.round((role.permissions.length / TOTAL_PERMISSIONS) * 100);
          const scoped =
            role.scope.jobAccess === "assigned" ||
            role.scope.departments.length > 0 ||
            role.scope.regions.length > 0;

          return (
            <li
              key={role.key}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-5 py-3 md:grid-cols-[minmax(0,1fr)_140px_180px_88px]"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <p className="truncate text-body font-medium text-near-ink">{role.name}</p>
                  {role.isBuiltin ? null : <Badge variant="outline">{t("custom")}</Badge>}
                </div>
                <p className="mt-0.5 line-clamp-1 text-small text-soft-ink">
                  {[
                    role.isBuiltin && isBuiltinRole(role.key)
                      ? BUILTIN_ROLE_DESCRIPTIONS[role.key]
                      : null,
                    scoped
                      ? t("scopedSummary", {
                          access:
                            role.scope.jobAccess === "assigned"
                              ? t("scopeAssignedJobs")
                              : t("scopeSelectedFilters"),
                          departments: role.scope.departments.length,
                          regions: role.scope.regions.length,
                        })
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>

              <div className="order-3 col-span-2 flex items-center gap-2 md:order-none md:col-span-1">
                {role.members.length > 0 ? (
                  <AvatarGroup>
                    {role.members.slice(0, 3).map((member) => (
                      <UserAvatar
                        key={member.id}
                        name={member.name}
                        src={member.image}
                        size="sm"
                        className="ring-2 ring-background"
                      />
                    ))}
                    {role.members.length > 3 ? (
                      <AvatarGroupCount>+{role.members.length - 3}</AvatarGroupCount>
                    ) : null}
                  </AvatarGroup>
                ) : null}
                <span className="text-small tabular-nums text-soft-ink">
                  {t("memberCount", { count: role.memberCount })}
                </span>
              </div>

              <div className="order-4 col-span-2 space-y-1 md:order-none md:col-span-1">
                <span className="block text-caption tabular-nums text-soft-ink">
                  {fullAccess
                    ? t("fullAccess")
                    : `${role.permissions.length} / ${TOTAL_PERMISSIONS}`}
                </span>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-card-inset">
                  <div
                    className="h-full rounded-full bg-near-ink"
                    style={{ width: `${Math.max(pct, 4)}%` }}
                  />
                </div>
              </div>

              <div className="flex justify-end">
                <Sheet
                  open={editing?.key === role.key}
                  onOpenChange={(o) => setEditing(o ? role : null)}
                  mobilePresentation="bottom-on-mobile"
                >
                  <SheetTrigger asChild>
                    <Button variant="outline" size="sm">
                      {role.editable ? t("edit") : t("view")}
                    </Button>
                  </SheetTrigger>
                  <RoleEditor
                    mode={role.editable ? "edit" : "view"}
                    role={role}
                    onDone={() => setEditing(null)}
                  />
                </Sheet>
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

export function RoleEditor({
  mode,
  role,
  onDone,
}: {
  mode: "create" | "edit" | "view";
  role?: RoleSummary;
  onDone: () => void;
}) {
  const t = useTranslations("features.workspaces.roleEditor");
  const router = useRouter();
  const readOnly = mode === "view";
  const [name, setName] = useState(role?.name ?? "");
  const [selected, setSelected] = useState<Set<Permission>>(
    new Set(role?.permissions ?? []),
  );
  const [jobAccess, setJobAccess] = useState<RoleScope["jobAccess"]>(
    role?.scope.jobAccess ?? "all",
  );
  const [departments, setDepartments] = useState(
    role?.scope.departments.join(", ") ?? "",
  );
  const [regions, setRegions] = useState(role?.scope.regions.join(", ") ?? "");
  const [saving, startSave] = useTransition();
  const [deleting, startDelete] = useTransition();

  function toggle(key: Permission, on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  function save() {
    const permissions = [...selected];
    const scope = {
      jobAccess,
      departments: departments.split(",").map((value) => value.trim()).filter(Boolean),
      regions: regions.split(",").map((value) => value.trim()).filter(Boolean),
    } satisfies RoleScope;
    startSave(async () => {
      const result =
        mode === "create"
          ? await createCustomRole({ name, permissions, scope })
          : await updateCustomRole({ key: role!.key, name, permissions, scope });
      if (!result.ok) {
        toast.error(result.error ?? t("couldNotSave"));
        return;
      }
      toast.success(mode === "create" ? t("roleCreated") : t("roleUpdated"));
      onDone();
      router.refresh();
    });
  }

  function remove() {
    if (!role) return;
    startDelete(async () => {
      const result = await deleteCustomRole({ key: role.key });
      if (!result.ok) {
        toast.error(result.error ?? t("couldNotDelete"));
        return;
      }
      toast.success(t("roleDeleted"));
      onDone();
      router.refresh();
    });
  }

  const title =
    mode === "create"
      ? t("newRole")
      : mode === "view"
        ? role?.name ?? t("roleFallback")
        : t("editRole", { name: role?.name ?? t("roleFallback") });

  return (
    <DrawerLayout
      title={title}
      className="sm:max-w-2xl"
      description={
        readOnly
          ? t("readOnlyDescription")
          : role?.isBuiltin
            ? t("builtInDescription")
            : t("createDescription")
      }
      footer={
        readOnly ? (
          <SheetClose asChild>
            <Button variant="outline">{t("close")}</Button>
          </SheetClose>
        ) : (
          <>
            {mode === "edit" && role && !role.isBuiltin ? (
              <Button
                variant="ghost"
                className="mr-auto text-destructive hover:text-destructive"
                disabled={deleting || saving}
                onClick={remove}
              >
                {deleting ? (
                  <LoaderCircleIcon className="size-4 animate-spin" />
                ) : (
                  <Trash2Icon className="size-4" />
                )}
                {t("delete")}
              </Button>
            ) : null}
            <SheetClose asChild>
              <Button variant="outline" disabled={saving}>
                {t("cancel")}
              </Button>
            </SheetClose>
            <Button onClick={save} disabled={saving || name.trim().length < 2}>
              {saving ? <LoaderCircleIcon className="size-4 animate-spin" /> : null}
              {t("save")}
            </Button>
          </>
        )
      }
    >
      <div className="space-y-5">
        <div className="space-y-2">
          <Label htmlFor="role-name">{t("roleName")}</Label>
          <Input
            id="role-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("roleNamePlaceholder")}
            disabled={readOnly || Boolean(role?.isBuiltin)}
          />
        </div>

        <div className="space-y-3 rounded-xl border bg-muted/20 p-4">
          <div>
            <p className="text-sm font-medium">{t("accessScope")}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {t("accessScopeHelp")}
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="role-job-access">{t("jobs")}</Label>
              <Select value={jobAccess} onValueChange={(value) => setJobAccess(value as RoleScope["jobAccess"])} disabled={readOnly}>
                <SelectTrigger id="role-job-access"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("allMatchingJobs")}</SelectItem>
                  <SelectItem value="assigned">{t("assignedJobsOnly")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="role-departments">{t("departments")}</Label>
              <Input id="role-departments" value={departments} onChange={(e) => setDepartments(e.target.value)} placeholder={t("departmentsPlaceholder")} disabled={readOnly} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="role-regions">{t("regions")}</Label>
              <Input id="role-regions" value={regions} onChange={(e) => setRegions(e.target.value)} placeholder={t("regionsPlaceholder")} disabled={readOnly} />
            </div>
          </div>
        </div>

        <div className="space-y-4">
          {PERMISSION_GROUPS.map((group) => (
            <div key={group.label} className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {group.label}
              </p>
              <div className="space-y-1.5">
                {group.permissions.map((perm) => (
                  <label
                    key={perm.key}
                    className={cn(
                      "flex items-start gap-3 rounded-lg border px-3 py-2.5 transition-colors",
                      !readOnly && "hover:border-foreground/15",
                      selected.has(perm.key) && "border-near-ink/30 bg-sage-wash/30",
                    )}
                  >
                    <Checkbox
                      checked={selected.has(perm.key)}
                      disabled={readOnly}
                      onCheckedChange={(v) => toggle(perm.key, v === true)}
                      className="mt-0.5"
                    />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium">
                        {perm.label}
                      </span>
                      {perm.hint ? (
                        <span className="mt-0.5 block text-xs text-muted-foreground">
                          {perm.hint}
                        </span>
                      ) : null}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </DrawerLayout>
  );
}
