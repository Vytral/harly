"use client";

import { SidePanel, SidePanelClose } from "@/components/ui/side-panel";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { useConfirm } from "@/components/ui/confirm-dialog";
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
import {
  LoaderCircleIcon,
  LockIcon,
  ShieldCheckIcon,
  Trash2Icon,
} from "lucide-react";
import { IconTile } from "@/features/workspaces/settings-ui";
import { AvatarGroup, AvatarGroupCount } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { cn } from "@/lib/utils";
import { SaveError } from "@/components/ui/save-error";
import { useDirtyState, useSafeRequest, useSafeTransition } from "@/components/ui/use-safe-transition";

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
    <div className="grid gap-3 sm:grid-cols-2">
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
          <Card key={role.key} className="gap-0 p-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-start gap-3">
                <IconTile
                  icon={role.isOwner ? LockIcon : ShieldCheckIcon}
                  tone="sage"
                />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-body font-medium text-near-ink">{role.name}</p>
                    <Badge variant={role.isBuiltin ? "secondary" : "outline"}>
                      {role.isBuiltin ? t("builtIn") : t("custom")}
                    </Badge>
                  </div>
                  {role.isBuiltin && isBuiltinRole(role.key) ? (
                    <p className="mt-0.5 text-caption text-soft-ink">
                      {BUILTIN_ROLE_DESCRIPTIONS[role.key]}
                    </p>
                  ) : null}
                </div>
              </div>

              <RoleEditor
                mode={role.editable ? "edit" : "view"}
                role={role}
                open={editing?.key === role.key}
                onOpenChange={(o) => setEditing(o ? role : null)}
                trigger={
                  <Button variant="outline" size="sm" className="shrink-0">
                    {role.editable ? t("edit") : t("view")}
                  </Button>
                }
              />
            </div>

            <div className="mt-4 space-y-1.5">
              <div className="flex items-center justify-between text-caption">
                <span className="text-soft-ink">{t("permissions")}</span>
                <span className="font-medium tabular-nums text-near-ink">
                  {fullAccess
                    ? t("fullAccess")
                    : `${role.permissions.length} / ${TOTAL_PERMISSIONS}`}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-card-inset">
                <div
                  className={cn(
                    "h-full rounded-full transition-[width]",
                    fullAccess ? "bg-sage-ink" : "bg-sage-ink/70",
                  )}
                  style={{ width: `${Math.max(pct, 4)}%` }}
                />
              </div>
            </div>

            {scoped ? (
              <p className="mt-3 text-caption text-soft-ink">
                {t("scopedSummary", {
                  access:
                    role.scope.jobAccess === "assigned"
                      ? t("scopeAssignedJobs")
                      : t("scopeSelectedFilters"),
                  departments: role.scope.departments.length,
                  regions: role.scope.regions.length,
                })}
              </p>
            ) : null}

            {role.members.length > 0 ? (
              <div className="mt-4 border-t border-hairline pt-4">
                <p className="mb-2 text-caption font-medium text-soft-ink">
                  {t("membersWithRole")}
                </p>
                <AvatarGroup>
                  {role.members.slice(0, 5).map((member) => (
                    <UserAvatar
                      key={member.id}
                      name={member.name}
                      src={member.image}
                      size="sm"
                      className="ring-2 ring-background"
                    />
                  ))}
                  {role.members.length > 5 ? (
                    <AvatarGroupCount>+{role.members.length - 5}</AvatarGroupCount>
                  ) : null}
                </AvatarGroup>
              </div>
            ) : null}
          </Card>
        );
      })}
    </div>
  );
}

export function RoleEditor({
  mode,
  role,
  open,
  onOpenChange,
  trigger,
}: {
  mode: "create" | "edit" | "view";
  role?: RoleSummary;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: React.ReactNode;
}) {
  const onDone = () => onOpenChange(false);
  const t = useTranslations("features.workspaces.roleEditor");
  const confirm = useConfirm();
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
  const [saving, startSave, saveFailure] = useSafeTransition();
  const [deleting, startDelete] = useSafeRequest();

  const [dirty, markClean] = useDirtyState([name, [...selected].sort(), jobAccess, departments, regions]);
  // Every opening starts from the saved role, not from what was typed last time.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setName(role?.name ?? "");
      setSelected(new Set(role?.permissions ?? []));
      setJobAccess(role?.scope.jobAccess ?? "all");
      setDepartments(role?.scope.departments.join(", ") ?? "");
      setRegions(role?.scope.regions.join(", ") ?? "");
      markClean();
    }
  }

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

  async function remove() {
    if (!role) return;
    const ok = await confirm({
      tone: "destructive",
      title: t("deleteTitle", { name: role.name }),
      description: t("deleteBody"),
      confirmLabel: t("delete"),
      reversible: false,
    });
    if (!ok) return;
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
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      trigger={trigger}
      dirty={dirty}
      busy={saving || deleting}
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
          <SidePanelClose>
            <Button variant="outline">{t("close")}</Button>
          </SidePanelClose>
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
            <SidePanelClose>
              <Button variant="outline" disabled={saving}>
                {t("cancel")}
              </Button>
            </SidePanelClose>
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
  <SaveError failure={saveFailure} className="pt-3" />
    </SidePanel>
  );
}
