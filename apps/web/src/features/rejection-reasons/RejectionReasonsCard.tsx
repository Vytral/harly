"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ArchiveIcon, ArchiveRestoreIcon, ListXIcon, PencilIcon, PlusIcon } from "lucide-react";

import { toast } from "@/lib/notification-island/toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  addRejectionReasonAction,
  renameRejectionReasonAction,
  setRejectionReasonArchivedAction,
} from "@/features/rejection-reasons/actions";
import type { RejectionReasonOption } from "@/features/rejection-reasons/shared";
import { StatusPill } from "@/components/ui/status-pill";
import { IconTile } from "@/features/workspaces/settings-ui";
import { useRegisterDirty } from "@/components/ui/form-section";
import { SaveError } from "@/components/ui/save-error";
import { useSafeTransition } from "@/components/ui/use-safe-transition";

/**
 * Workspace catalog of rejection reasons (Settings → Hiring): dense rows,
 * actions on hover or focus, "Add reason" in the card header.
 * Archiving hides a reason from RejectDialog; past rejections keep it.
 */
export function RejectionReasonsCard({
  reasons,
  canEdit = true,
}: {
  reasons: RejectionReasonOption[];
  canEdit?: boolean;
}) {
  const t = useTranslations("features.rejectionReasons.rejectionReasonsCard");
  const router = useRouter();
  const [pending, startTransition, saveFailure] = useSafeTransition();
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [newLabel, setNewLabel] = useState("");

  function run(
    action: () => Promise<{ ok: boolean; error?: string }>,
    success: string,
    after?: () => void,
  ) {
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        toast.error(result.error ?? t("couldNotSave"));
        return;
      }
      toast.success(success);
      after?.();
      router.refresh();
    });
  }

  const activeCount = reasons.filter((reason) => !reason.archived).length;
  const [adding, setAdding] = useState(false);

  const renaming = reasons.find((reason) => reason.code === editing);
  useRegisterDirty(
    (adding && newLabel.trim() !== "") || (renaming !== undefined && draft !== renaming.label),
  );

  function submitNew() {
    if (!newLabel.trim()) return;
    run(
      () => addRejectionReasonAction(newLabel),
      t("reasonAdded"),
      () => {
        setNewLabel("");
        setAdding(false);
      },
    );
  }

  function submitRename(code: string) {
    if (!draft.trim()) return;
    run(
      () => renameRejectionReasonAction(code, draft),
      t("reasonRenamed"),
      () => setEditing(null),
    );
  }

  return (
    <Card id="rejection-reasons" className="gap-0 p-0">
      <div className="flex flex-wrap items-start justify-between gap-4 px-5 pt-5 pb-3">
        <div className="flex min-w-0 flex-1 basis-60 items-start gap-4">
          <IconTile icon={ListXIcon} />
          <div className="min-w-0">
            <h2 className="text-title font-semibold tracking-[-0.01em] text-near-ink">{t("title")}</h2>
            <p className="mt-0.5 text-small text-soft-ink">{t("description")}</p>
          </div>
        </div>
        {canEdit && !adding ? (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)} disabled={pending}>
            <PlusIcon />
            {t("addReason")}
          </Button>
        ) : null}
      </div>

      <SaveError failure={saveFailure} className="px-5 pb-3" />

      <ul className="divide-y divide-hairline border-t border-hairline">
        {adding ? (
          <li className="px-5 py-2.5">
            <form
              className="flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                submitNew();
              }}
            >
              <label htmlFor="rejection-reason-new" className="sr-only">
                {t("addReasonTitle")}
              </label>
              <Input
                id="rejection-reason-new"
                value={newLabel}
                maxLength={80}
                autoFocus
                placeholder={t("addReasonPlaceholder")}
                disabled={pending}
                onChange={(event) => setNewLabel(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") setAdding(false);
                }}
                className="flex-1"
              />
              <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setAdding(false)}>
                {t("cancel")}
              </Button>
              <Button type="submit" size="sm" disabled={pending || !newLabel.trim()}>
                {t("addReason")}
              </Button>
            </form>
          </li>
        ) : null}
        {reasons.map((reason) => {
          const isEditing = editing === reason.code;
          const inputId = `rejection-reason-${reason.code}`;
          const lastActive = !reason.archived && activeCount <= 1;
          return (
            <li
              key={reason.code}
              className="group flex min-h-11 items-center gap-3 px-5 py-1.5 hover:bg-card-inset/60"
            >
              {isEditing ? (
                <form
                  className="flex flex-1 items-center gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    submitRename(reason.code);
                  }}
                >
                  <label htmlFor={inputId} className="sr-only">
                    {t("renameSr", { label: reason.label })}
                  </label>
                  <Input
                    id={inputId}
                    value={draft}
                    maxLength={80}
                    autoFocus
                    disabled={pending}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") setEditing(null);
                    }}
                    className="flex-1"
                  />
                  <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setEditing(null)}>
                    {t("cancel")}
                  </Button>
                  <Button
                    type="submit"
                    size="sm"
                    disabled={pending || !draft.trim() || draft.trim() === reason.label}
                  >
                    {t("save")}
                  </Button>
                </form>
              ) : (
                <>
                  <span
                    className={
                      reason.archived
                        ? "min-w-0 flex-1 truncate text-body text-soft-ink"
                        : "min-w-0 flex-1 truncate text-body text-near-ink"
                    }
                  >
                    {reason.label}
                  </span>
                  {reason.archived ? (
                    <StatusPill size="sm" tone="neutral">{t("archived")}</StatusPill>
                  ) : null}
                  {canEdit ? (
                    // Row actions appear on hover or keyboard focus.
                    <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                      {!reason.archived ? (
                        <RowAction
                          label={t("renameSr", { label: reason.label })}
                          tooltip={t("rename")}
                          disabled={pending}
                          onClick={() => {
                            setEditing(reason.code);
                            setDraft(reason.label);
                          }}
                        >
                          <PencilIcon />
                        </RowAction>
                      ) : null}
                      <RowAction
                        label={
                          reason.archived
                            ? t("restoreSr", { label: reason.label })
                            : t("archiveSr", { label: reason.label })
                        }
                        tooltip={
                          lastActive ? t("keepOneActive") : reason.archived ? t("restore") : t("archive")
                        }
                        disabled={pending || lastActive}
                        onClick={() =>
                          run(
                            () => setRejectionReasonArchivedAction(reason.code, !reason.archived),
                            reason.archived ? t("reasonRestored") : t("reasonArchived"),
                          )
                        }
                      >
                        {reason.archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
                      </RowAction>
                    </div>
                  ) : null}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** Icon-only row action with an accessible name and a tooltip. */
function RowAction({
  label,
  tooltip,
  disabled,
  onClick,
  children,
}: {
  label: string;
  tooltip: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* A disabled button gets no pointer events; the span keeps the tooltip. */}
        <span tabIndex={disabled ? 0 : -1} className="inline-flex">
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
          >
            {children}
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  );
}
