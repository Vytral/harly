"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import {
  Archive,
  Copy,
  ExternalLink,
  FileEdit,
  Link2,
  MoreHorizontal,
  Pencil,
  Trash2,
} from "lucide-react";
import { toast } from "@/lib/notification-island/toast";
import { copyText } from "@/lib/utils";
import { publicJobPath, type PublicBoardBase } from "@/lib/public-board-urls";

import {
  changeJobStatusAction,
  duplicateJobAction,
  getJobTrashImpactAction,
  restoreJobAction,
  trashJobAction,
} from "./actions";
import { getJobActionErrorKey } from "./action-errors";
import { CloseJobDialog } from "./CloseJobDialog";
import { TrashJobDialog } from "./TrashJobDialog";
import { jobTrashImpactIsEmpty, type JobTrashImpact } from "./lifecycle-constants";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export type JobActionsPermissions = {
  canEdit: boolean;
  canCreate: boolean;
  canDelete: boolean;
  canReject: boolean;
};

type JobActionsMenuProps = {
  jobId: string;
  slug: string;
  jobTitle: string;
  status: "draft" | "open" | "closed";
  /** The workspace's public board base (`getPublicBoardBase`): `""` at the site root. */
  boardBase: PublicBoardBase;
  activeApplications: number;
  permissions: JobActionsPermissions;
  /** When true, redirect to the jobs list after trashing (used on the detail page). */
  redirectAfterTrash?: boolean;
  align?: "start" | "end";
  /**
   * The job page header: the menu also holds Unpublish, leaves Edit to the
   * header's own button and uses the header's outline icon button.
   */
  variant?: "row" | "header";
};

export function JobActionsMenu({
  jobId,
  slug,
  jobTitle,
  status,
  boardBase,
  activeApplications,
  permissions,
  redirectAfterTrash = false,
  align = "end",
  variant = "row",
}: JobActionsMenuProps) {
  const t = useTranslations("jobs.actions");
  const tStatus = useTranslations("jobs.status");
  const [unpublishOpen, setUnpublishOpen] = useState(false);
  const header = variant === "header";
  const tErrors = useTranslations("jobs.errors");
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [closeOpen, setCloseOpen] = useState(false);
  const [trashImpact, setTrashImpact] = useState<JobTrashImpact | null>(null);
  const isPublic = status === "open";

  // Canonical public page of THIS workspace's job: `/jobs/<slug>` for the
  // workspace served at the site root, `/board/<workspace>/jobs/<slug>` otherwise.
  const publicPath = publicJobPath(boardBase, slug);

  function copyLink() {
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    void copyText(`${origin}${publicPath}`);
    toast.success(t("publicLinkCopied"));
  }

  function afterTrash() {
    toast.success(t("movedToTrash"), {
      action: {
        label: t("undo"),
        onClick: () => {
          startTransition(async () => {
            await restoreJobAction(jobId);
            toast.info(t("restoredAsDraft"));
            router.refresh();
          });
        },
      },
    });
    if (redirectAfterTrash) {
      router.replace("/dashboard/jobs");
    }
    router.refresh();
  }

  function moveToTrash() {
    startTransition(async () => {
      const impact = await getJobTrashImpactAction(jobId);
      if (!impact.success) {
        toast.error(t("moveToTrashError"));
        return;
      }
      // Anything still alive on the job is resolved first, in a dialog.
      if (!jobTrashImpactIsEmpty(impact.impact)) {
        setTrashImpact(impact.impact);
        return;
      }
      const result = await trashJobAction(jobId);
      if (!result.success) {
        if (result.impact) {
          setTrashImpact(result.impact);
          return;
        }
        const errorKey = getJobActionErrorKey(result.code);
        toast.error(errorKey ? tErrors(errorKey) : t("moveToTrashError"));
        return;
      }
      afterTrash();
    });
  }

  function unpublish() {
    startTransition(async () => {
      const result = await changeJobStatusAction({ jobId, status: "draft" });
      if (!result.success) {
        const errorKey = getJobActionErrorKey(result.code);
        toast.error(errorKey ? tErrors(errorKey) : tStatus("updateError"));
        return;
      }
      toast.success(tStatus("updated", { status: tStatus("draft") }));
      router.refresh();
    });
  }

  function duplicate() {
    startTransition(async () => {
      const result = await duplicateJobAction(jobId);
      if (!result.success || !result.jobId) {
        const errorKey = getJobActionErrorKey(result.code);
        toast.error(errorKey ? tErrors(errorKey) : t("duplicateError"));
        return;
      }
      toast.success(t("duplicated"));
      // The copy is a draft: open it in the editor to adjust it.
      router.push(`/dashboard/jobs/${result.jobId}/edit`);
    });
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant={header ? "outline" : "ghost"}
            size={header ? "icon-sm" : "icon"}
            className={header ? undefined : "size-8 rounded-full text-soft-ink data-[state=open]:bg-row-wash"}
            title={header ? t("jobActions") : undefined}
            aria-label={t("jobActions")}
            disabled={isPending}
            onClick={(event) => event.stopPropagation()}
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align={align} className="w-52">
          {header ? null : (
            <DropdownMenuItem onClick={() => router.push(`/dashboard/jobs/${jobId}/edit`)}>
              <Pencil />
              {t("edit")}
            </DropdownMenuItem>
          )}
          {isPublic ? (
            <>
              <DropdownMenuItem asChild>
                <a href={publicPath} target="_blank" rel="noreferrer">
                  <ExternalLink />
                  {t("viewPublicPage")}
                </a>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={copyLink}>
                <Link2 />
                {t("copyLink")}
              </DropdownMenuItem>
            </>
          ) : null}
          {permissions.canCreate ? (
            <DropdownMenuItem onClick={duplicate}>
              <Copy />
              {t("duplicate")}
            </DropdownMenuItem>
          ) : null}
          {permissions.canEdit && status === "open" ? (
            <DropdownMenuItem onClick={() => setCloseOpen(true)}>
              <Archive />
              {t("close")}
            </DropdownMenuItem>
          ) : null}
          {header && permissions.canEdit && status === "open" ? (
            <DropdownMenuItem onClick={() => setUnpublishOpen(true)}>
              <FileEdit />
              {tStatus("unpublish")}
            </DropdownMenuItem>
          ) : null}
          {permissions.canDelete ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={moveToTrash}>
                <Trash2 />
                {t("moveToTrash")}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      <ConfirmDialog
        open={unpublishOpen}
        onOpenChange={setUnpublishOpen}
        tone="warning"
        title={tStatus("unpublishTitle", { title: jobTitle })}
        description={tStatus("unpublishDescription")}
        confirmLabel={tStatus("unpublishConfirm")}
        onConfirm={unpublish}
      />
      <CloseJobDialog
        open={closeOpen}
        onOpenChange={setCloseOpen}
        jobId={jobId}
        jobTitle={jobTitle}
        activeApplications={activeApplications}
        canReject={permissions.canReject}
      />
      {trashImpact ? (
        <TrashJobDialog
          open
          onOpenChange={(open) => {
            if (!open) setTrashImpact(null);
          }}
          jobId={jobId}
          jobTitle={jobTitle}
          impact={trashImpact}
          canReject={permissions.canReject}
          onTrashed={() => {
            setTrashImpact(null);
            afterTrash();
          }}
        />
      ) : null}
    </>
  );
}
