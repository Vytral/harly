"use client";

import {
  useEffect,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  PlusIcon,
  Trash2Icon,
  Upload,
  UserPlusIcon,
} from "lucide-react";
import { toast } from "@/lib/notification-island/toast";

import {
  cancelWorkspaceInvitationAction,
  inviteWorkspaceMembersAction,
  type BulkInviteResult,
} from "@/features/workspaces/actions";
import type { WorkspaceInvitationItem } from "@/features/workspaces/data";
import { parseCsv } from "@/lib/csv";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { cn, randomId } from "@/lib/utils";
import { SaveError } from "@/components/ui/save-error";
import { useRegisterDirty } from "@/components/ui/form-section";
import { useSafeAction } from "@/components/ui/use-safe-action";
import { useSafeRequest } from "@/components/ui/use-safe-transition";

export type AssignableRole = { key: string; name: string };

export type InviteLinkState = {
  token: string | null;
  role: string;
  enabled: boolean;
};

type InviteRow = { id: string; email: string; role: string };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const bulkInitial: BulkInviteResult = { success: false };

function newRow(role: string): InviteRow {
  return { id: randomId(), email: "", role };
}

/**
 * Shared invite drawer used by both the sidebar "Invite team" button and the
 * Members settings page. Multi-row (per-row role), paste-emails, CSV import,
 * and pending invitations. The shareable link lives separately in
 * {@link InviteLinkButton}.
 */
export function InviteTeammatesSheet({
  assignableRoles,
  pendingInvitations,
  open,
  onOpenChange,
  trigger,
  refreshOnSuccess,
}: {
  assignableRoles: AssignableRole[];
  pendingInvitations?: WorkspaceInvitationItem[];
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Custom trigger. Omit when driving the sheet via open/onOpenChange. */
  trigger?: ReactNode;
  /** Keep the current flow in place after a successful invite batch. */
  refreshOnSuccess?: boolean;
}) {
  // Sacred rule: nobody is invited straight to Owner. Promotion happens
  // deliberately from the members list, never a fat-finger in a dropdown.
  const invitableRoles = assignableRoles.filter((r) => r.key !== "owner");
  const defaultRole =
    invitableRoles.find((r) => r.key === "recruiter")?.key ??
    invitableRoles[0]?.key ??
    "recruiter";
  const shouldRefresh = refreshOnSuccess ?? true;
  const t = useTranslations("features.workspaces.inviteTeammatesSheet");
  const router = useRouter();

  const [rows, setRows] = useState<InviteRow[]>([newRow(defaultRole)]);
  const [pasteRole, setPasteRole] = useState(defaultRole);
  const [state, formAction, isPending, inviteFailure] = useSafeAction(
    inviteWorkspaceMembersAction,
    bulkInitial,
  );
  const [, startActionTransition] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);
  const lastState = useRef(state);

  // Surface the bulk result, then reset the form on success.
  useEffect(() => {
    if (state === lastState.current) return;
    lastState.current = state;
    if (state.success) {
      const sent = state.sent ?? 0;
      const added = state.added ?? 0;
      const skippedList = state.skipped ?? [];
      const summary =
        sent && added
          ? t("invitedAndAdded", { sent, added })
          : sent
            ? t("invited", { count: sent })
            : added
              ? t("added", { count: added })
              : t("done");
      const emailFailed = state.emailFailed ?? [];
      const skippedDescription = [
        skippedList.length
          ? t("skipped", {
              count: skippedList.length,
              reason: skippedList[0]?.reason ?? "",
            })
          : null,
        emailFailed.length ? t("emailNotSent", { count: emailFailed.length }) : null,
      ]
        .filter((line): line is string => line !== null)
        .join(" ") || undefined;
      if (skippedList.length && sent + added === 0) {
        // Nothing went out: this is a failure, not a "Done".
        toast.error(t("noneSent"), {
          description: skippedDescription,
          duration: 10_000,
        });
      } else if (skippedList.length || emailFailed.length) {
        toast.warning(summary, {
          description: skippedDescription,
          duration: 10_000,
        });
      } else {
        toast.success(summary);
      }
      // Keep the rejected rows so they can be fixed and sent again; clear
      // everything that went through.
      const skippedEmails = new Set(skippedList.map((s) => s.email));
      queueMicrotask(() => {
        setRows((prev) => {
          const kept = prev.filter((r) =>
            skippedEmails.has(r.email.trim().toLowerCase()),
          );
          return kept.length ? kept : [newRow(defaultRole)];
        });
        if (shouldRefresh) router.refresh();
      });
    } else if (state.error) {
      toast.error(state.error);
    }
  }, [state, defaultRole, router, shouldRefresh, t]);

  function updateRow(id: string, patch: Partial<InviteRow>) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  function addRow() {
    setRows((prev) => [...prev, newRow(defaultRole)]);
  }

  function removeRow(id: string) {
    setRows((prev) =>
      prev.length === 1 ? [newRow(defaultRole)] : prev.filter((r) => r.id !== id),
    );
  }

  // Append emails parsed from a blob of pasted text (commas, spaces, newlines).
  function addEmails(emails: string[], role: string) {
    const existing = new Set(
      rows.map((r) => r.email.trim().toLowerCase()).filter(Boolean),
    );
    const fresh: InviteRow[] = [];
    for (const raw of emails) {
      const email = raw.trim().toLowerCase();
      if (!email || existing.has(email)) continue;
      existing.add(email);
      fresh.push({ id: randomId(), email, role });
    }
    if (!fresh.length) return;
    setRows((prev) => {
      // Drop a single leading empty row so paste feels clean.
      const base = prev.length === 1 && !prev[0].email.trim() ? [] : prev;
      return [...base, ...fresh];
    });
  }

  function handlePaste(text: string) {
    const emails = text.split(/[\s,;]+/).filter((t) => EMAIL_RE.test(t));
    if (!emails.length) {
      toast.error(t("noValidPasteEmails"));
      return;
    }
    addEmails(emails, pasteRole);
    toast.success(t("pastedEmailsAdded", { count: emails.length }));
  }

  async function handleCsv(file: File) {
    const text = await file.text();
    const grid = parseCsv(text);
    if (!grid.length) {
      toast.error(t("csvEmpty"));
      return;
    }
    // Detect header: find email + optional role columns.
    const header = grid[0].map((h) => h.trim().toLowerCase());
    const emailCol = header.findIndex((h) => h.includes("email") || h.includes("mail"));
    const roleCol = header.findIndex((h) => h === "role");
    const hasHeader = emailCol !== -1;
    const start = hasHeader ? 1 : 0;
    const ecol = hasHeader ? emailCol : 0;

    const roleKeys = new Set(invitableRoles.map((r) => r.key));
    const fresh: { email: string; role: string }[] = [];
    for (let i = start; i < grid.length; i++) {
      const cells = grid[i];
      const email = (cells[ecol] ?? "").trim().toLowerCase();
      if (!EMAIL_RE.test(email)) continue;
      let role = pasteRole;
      if (roleCol !== -1) {
        const raw = (cells[roleCol] ?? "").trim().toLowerCase();
        if (roleKeys.has(raw)) role = raw;
      }
      fresh.push({ email, role });
    }
    if (!fresh.length) {
      toast.error(t("noValidCsvEmails"));
      return;
    }
    const existing = new Set(
      rows.map((r) => r.email.trim().toLowerCase()).filter(Boolean),
    );
    const toAdd = fresh.filter((f) => !existing.has(f.email));
    setRows((prev) => {
      const base = prev.length === 1 && !prev[0].email.trim() ? [] : prev;
      return [...base, ...toAdd.map((f) => ({ id: randomId(), ...f }))];
    });
    toast.success(t("csvImported", { count: toAdd.length }));
  }

  useRegisterDirty(rows.some((r) => r.email.trim() !== ""));

  // Only submit rows with a valid email.
  const validRows = rows.filter((r) => EMAIL_RE.test(r.email.trim()));
  const pending = pendingInvitations?.filter((i) => i.status === "pending") ?? [];

  function submit() {
    if (!validRows.length) {
      toast.error(t("addValidEmail"));
      return;
    }
    const fd = new FormData();
    fd.set(
      "invites",
      JSON.stringify(
        validRows.map((r) => ({ email: r.email.trim(), role: r.role })),
      ),
    );
    startActionTransition(() => {
      formAction(fd);
    });
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange} mobilePresentation="bottom-on-mobile">
      {trigger ? <SheetTrigger asChild>{trigger}</SheetTrigger> : null}
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-lg">
        <SheetHeader className="border-b px-5 py-4 text-left">
          <SheetTitle className="font-display text-lg font-semibold tracking-tight">
            {t("title")}
          </SheetTitle>
          <SheetDescription className="text-sm text-muted-foreground">
            {t("description")}
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">
          {/* Per-row email + role */}
          <div className="space-y-2">
            {rows.map((row) => {
              const invalid = row.email.trim() !== "" && !EMAIL_RE.test(row.email.trim());
              return (
                <div key={row.id} className="flex items-center gap-2">
                  <Input
                    type="email"
                    value={row.email}
                    onChange={(e) => updateRow(row.id, { email: e.target.value })}
                    onPaste={(e) => {
                      const text = e.clipboardData.getData("text");
                      if (/[\s,;]/.test(text.trim())) {
                        e.preventDefault();
                        handlePaste(text);
                      }
                    }}
                    placeholder={t("emailPlaceholder")}
                    aria-invalid={invalid}
                    className={cn("flex-1", invalid && "border-destructive")}
                    disabled={isPending}
                  />
                  <Select
                    value={row.role}
                    onValueChange={(v) => updateRow(row.id, { role: v })}
                  >
                    <SelectTrigger className="w-36 shrink-0">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {invitableRoles.map((r) => (
                        <SelectItem key={r.key} value={r.key}>
                          {r.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="shrink-0 text-muted-foreground hover:text-destructive"
                    onClick={() => removeRow(row.id)}
                    aria-label={t("removeRow")}
                  >
                    <Trash2Icon className="size-4" />
                  </Button>
                </div>
              );
            })}
            <div className="flex items-center gap-2 pt-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={addRow}
                className="text-muted-foreground"
              >
                <PlusIcon className="size-4" />
                {t("addAnother")}
              </Button>
              <input
                ref={fileRef}
                type="file"
                accept=".csv,text/csv"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleCsv(file);
                  e.target.value = "";
                }}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => fileRef.current?.click()}
                className="text-muted-foreground"
              >
                <Upload className="size-4" />
                {t("importCsv")}
              </Button>
            </div>
          </div>

          {/* Paste a list */}
          <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {t("pasteList")}
              </Label>
              <Select value={pasteRole} onValueChange={setPasteRole}>
                <SelectTrigger className="h-8 w-36">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {invitableRoles.map((r) => (
                    <SelectItem key={r.key} value={r.key}>
                      {r.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Textarea
              placeholder={t("pasteListPlaceholder")}
              rows={2}
              className="resize-none bg-background text-sm"
              onChange={(e) => {
                const v = e.target.value;
                if (v.includes("\n")) {
                  handlePaste(v);
                  e.target.value = "";
                }
              }}
              onBlur={(e) => {
                if (e.target.value.trim()) {
                  handlePaste(e.target.value);
                  e.target.value = "";
                }
              }}
            />
            <p className="text-[11px] text-muted-foreground">
              {t("pasteHelp")}
            </p>
          </div>

          {/* Pending invitations */}
          {pending.length > 0 ? (
            <div className="space-y-2">
              <Label className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {t("pending", { count: pending.length })}
              </Label>
              <ul className="divide-y rounded-lg border">
                {pending.map((inv) => (
                  <li
                    key={inv.id}
                    className="flex items-center justify-between gap-2 px-3 py-2.5 text-sm"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium">{inv.email}</p>
                      <p className="text-xs capitalize text-muted-foreground">
                        {inv.role.replace("_", " ")}
                      </p>
                    </div>
                    <CancelInvite invitationId={inv.id} />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>

        <div className="border-t px-5 py-4">
          <SaveError failure={inviteFailure} className="mb-2" />
          <Button
            type="button"
            onClick={submit}
            disabled={isPending || !validRows.length}
            className="w-full"
          >
            <UserPlusIcon className="size-4" />
            {isPending ? t("sending") : t("sendInvites", { count: validRows.length })}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function CancelInvite({ invitationId }: { invitationId: string }) {
  const t = useTranslations("features.workspaces.inviteTeammatesSheet");
  const router = useRouter();
  const [isPending, startTransition] = useSafeRequest();
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={isPending}
      className="shrink-0 text-xs text-muted-foreground hover:text-destructive"
      onClick={() => {
        startTransition(async () => {
          const result = await cancelWorkspaceInvitationAction(invitationId);
          if (result.success) {
            toast.success(t("invitationCanceled"));
            router.refresh();
          } else {
            toast.error(result.error ?? t("cancelFailed"));
          }
        });
      }}
    >
      {isPending ? t("canceling") : t("cancel")}
    </Button>
  );
}
