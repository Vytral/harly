"use client";

import { useId, useState, useTransition, type ReactNode } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, CheckCircle2, Loader2, ShieldCheck } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { IconTile } from "@/components/ui/icon-tile";
import { UserAvatar } from "@/components/ui/UserAvatar";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/lib/notification-island/toast";
import { cn } from "@/lib/utils";

import { getJobActionErrorKey } from "./action-errors";
import {
  cancelJobApprovalAction,
  decideJobApprovalAction,
  reassignJobApprovalAction,
  requestJobApprovalAction,
  type ApprovalActionState,
} from "./approval-actions";

export type JobApprovalPanelProps = {
  jobId: string;
  jobTitle: string;
  jobStatus: "draft" | "open" | "closed";
  pending: {
    id: string;
    requesterId: string;
    requesterName: string;
    approverId: string;
    approverName: string;
    approverImage?: string | null;
    requestedAt: Date;
  } | null;
  last: {
    status: "approved" | "rejected" | "cancelled";
    approverName: string;
    comment: string | null;
    decidedAt: Date | null;
  } | null;
  /** Who can approve this job, the viewer excluded. */
  approvers: Array<{ userId: string; name: string; email: string }>;
  viewerId: string;
  /** Viewer may ask for approval (edit permission on the job). */
  canRequest: boolean;
  /** Viewer holds `jobs:approve` on the job. */
  canDecide: boolean;
  /** Viewer is an owner or admin: may withdraw or reassign anyone's request. */
  isOversight: boolean;
  /** Viewer may edit roles, so the "nobody can approve" notice links to them. */
  canManageRoles?: boolean;
};

type PanelDialog = "request" | "approve" | "reject" | "reassign" | "withdraw" | null;

/**
 * Approval notice on the job page: ask a named person to sign off on a draft,
 * see who has it and since when, and, for the approver, approve (which
 * publishes) or reject with a reason. The requester can withdraw or hand the
 * request to someone else. When nobody can approve, it says how to fix that and
 * links to the roles for a viewer who can.
 */
export function JobApprovalPanel({
  jobId,
  jobTitle,
  jobStatus,
  pending,
  last,
  approvers,
  viewerId,
  canRequest,
  canDecide,
  isOversight,
  canManageRoles = false,
}: JobApprovalPanelProps) {
  const t = useTranslations("jobs.approval");
  const tErrors = useTranslations("jobs.errors");
  const format = useFormatter();
  const router = useRouter();
  const ids = useId();
  const [dialog, setDialog] = useState<PanelDialog>(null);
  const [approverId, setApproverId] = useState("");
  const [comment, setComment] = useState("");
  const [busy, startTransition] = useTransition();
  const [commentMissing, setCommentMissing] = useState(false);

  const isApprover = pending?.approverId === viewerId;
  const isRequester = pending?.requesterId === viewerId;
  const canManage = Boolean(pending) && (isRequester || isOversight);

  // Nothing to show for a live or closed job with no history.
  if (jobStatus !== "draft" && !pending && !last) return null;
  if (jobStatus === "draft" && !pending && !canRequest && !last) return null;

  function close() {
    setDialog(null);
    setApproverId("");
    setComment("");
    setCommentMissing(false);
  }

  function run(
    action: () => Promise<ApprovalActionState>,
    successMessage: string,
  ) {
    startTransition(async () => {
      const result = await action();
      if (!result.success) {
        const key = getJobActionErrorKey(result.code);
        toast.error(key ? tErrors(key) : t("genericError"));
        return;
      }
      toast.success(successMessage);
      close();
      router.refresh();
    });
  }

  const requestedOn = pending
    ? format.dateTime(pending.requestedAt, { dateStyle: "medium" })
    : "";

  const canAskAgain = jobStatus === "draft" && canRequest && approvers.length > 0;
  const requestButton = (label: string) => (
    <Button size="sm" variant="outline" onClick={() => setDialog("request")}>
      {label}
    </Button>
  );

  let callout: {
    title: ReactNode;
    body?: ReactNode;
    actions?: ReactNode;
    tone?: "neutral" | "warning";
  } | null = null;
  if (pending) {
    callout = {
      title: (
        <span className="inline-flex min-w-0 items-center gap-2">
          <UserAvatar
            name={pending.approverName}
            src={pending.approverImage}
            size="sm"
            className="size-5 text-[8px]"
          />
          <span className="truncate">{t("callout.pendingTitle", { approver: pending.approverName })}</span>
        </span>
      ),
      body: t("requestedBy", { requester: pending.requesterName, date: requestedOn }),
      actions: (
        <>
          {isApprover && canDecide ? (
            <>
              <Button size="sm" onClick={() => setDialog("approve")}>
                <CheckCircle2 className="size-4" />
                {t("approve")}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setDialog("reject")}>
                {t("reject")}
              </Button>
            </>
          ) : null}
          {canManage ? (
            <>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setDialog("reassign")}
                disabled={approvers.length === 0}
              >
                {t("changeApprover")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setDialog("withdraw")}>
                {t("withdraw")}
              </Button>
            </>
          ) : null}
        </>
      ),
    };
  } else if (last) {
    callout = {
      tone: last.status === "rejected" ? "warning" : "neutral",
      title: t(`last.${last.status}`, { approver: last.approverName }),
      body: last.comment ? <span className="whitespace-pre-line">{last.comment}</span> : undefined,
      actions: canAskAgain ? requestButton(t("callout.requestAgain")) : undefined,
    };
  } else if (jobStatus === "draft" && canRequest) {
    callout =
      approvers.length > 0
        ? {
            title: t("callout.requestTitle"),
            body: t("intro"),
            actions: requestButton(t("request")),
          }
        : {
            title: t("callout.noApproversTitle"),
            body: canManageRoles ? t("callout.noApproversFix") : t("callout.noApproversAskAdmin"),
            actions: canManageRoles ? (
              <Button size="sm" variant="outline" asChild>
                <Link href={"/settings/roles" as Route}>
                  {t("callout.openRoles")}
                  <ArrowRight className="size-4" />
                </Link>
              </Button>
            ) : undefined,
          };
  }

  return (
    <>
      {callout ? (
        <section
          aria-labelledby={`${ids}-title`}
          className={cn(
            "flex flex-col gap-3 rounded-[var(--radius-card)] p-4 sm:flex-row sm:items-center sm:gap-4",
            callout.tone === "warning"
              ? "border border-warning-clay/25 bg-warning-clay/10"
              : "bg-card shadow-[var(--shadow-card)]",
          )}
        >
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <IconTile icon={ShieldCheck} />
            <div className="min-w-0 flex-1 pt-0.5">
              <h2 id={`${ids}-title`} className="text-body font-semibold text-near-ink">
                {callout.title}
              </h2>
              {callout.body ? <p className="mt-0.5 text-small text-soft-ink">{callout.body}</p> : null}
            </div>
          </div>
          {callout.actions ? (
            <div className="flex flex-wrap gap-2 sm:shrink-0 sm:justify-end">{callout.actions}</div>
          ) : null}
        </section>
      ) : null}

      <Dialog
        open={dialog === "request" || dialog === "reassign"}
        onOpenChange={(next) => {
          if (!next && !busy) close();
        }}
      >
        <DialogContent size="md" showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle>
              {dialog === "reassign" ? t("reassignTitle") : t("requestTitle")}
            </DialogTitle>
            <DialogDescription>
              {dialog === "reassign"
                ? t("reassignDescription", { title: jobTitle })
                : t("requestDescription", { title: jobTitle })}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor={`${ids}-approver`}>{t("approverLabel")}</Label>
            <Select value={approverId} onValueChange={setApproverId} disabled={busy}>
              <SelectTrigger id={`${ids}-approver`} className="w-full">
                <SelectValue placeholder={t("approverPlaceholder")} />
              </SelectTrigger>
              <SelectContent position="popper">
                {approvers
                  .filter((approver) => approver.userId !== pending?.approverId)
                  .map((approver) => (
                    <SelectItem key={approver.userId} value={approver.userId}>
                      {approver.name}
                      <span className="ml-2 text-soft-ink">{approver.email}</span>
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={close} disabled={busy}>
              {t("cancel")}
            </Button>
            <Button
              disabled={busy || !approverId}
              onClick={() =>
                dialog === "reassign" && pending
                  ? run(
                      () => reassignJobApprovalAction({ requestId: pending.id, approverId }),
                      t("reassigned"),
                    )
                  : run(
                      () => requestJobApprovalAction({ jobId, approverId }),
                      t("requested"),
                    )
              }
            >
              {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
              {dialog === "reassign" ? t("reassignConfirm") : t("requestConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={dialog === "approve" || dialog === "reject"}
        onOpenChange={(next) => {
          if (!next && !busy) close();
        }}
      >
        <DialogContent size="md" showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle>
              {dialog === "reject" ? t("rejectTitle") : t("approveTitle")}
            </DialogTitle>
            <DialogDescription>
              {dialog === "reject"
                ? t("rejectDescription", { title: jobTitle })
                : t("approveDescription", { title: jobTitle })}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor={`${ids}-comment`}>
              {dialog === "reject" ? t("rejectCommentLabel") : t("approveCommentLabel")}
            </Label>
            <Textarea
              id={`${ids}-comment`}
              value={comment}
              onChange={(event) => {
                setComment(event.target.value);
                setCommentMissing(false);
              }}
              rows={3}
              maxLength={2000}
              disabled={busy}
              aria-invalid={commentMissing || undefined}
            />
            {commentMissing ? (
              <p className="text-[12.5px] text-danger-rust" role="alert">
                {tErrors("commentRequired")}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={close} disabled={busy}>
              {t("cancel")}
            </Button>
            <Button
              variant={dialog === "reject" ? "destructive" : "default"}
              disabled={busy}
              onClick={() => {
                if (!pending) return;
                if (dialog === "reject" && !comment.trim()) {
                  setCommentMissing(true);
                  return;
                }
                run(
                  () =>
                    decideJobApprovalAction({
                      requestId: pending.id,
                      decision: dialog === "reject" ? "rejected" : "approved",
                      comment,
                    }),
                  dialog === "reject" ? t("rejected") : t("approved"),
                );
              }}
            >
              {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
              {dialog === "reject" ? t("rejectConfirm") : t("approveConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={dialog === "withdraw"}
        onOpenChange={(next) => {
          if (!next && !busy) close();
        }}
      >
        <DialogContent size="sm" showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle>{t("withdrawTitle")}</DialogTitle>
            <DialogDescription>{t("withdrawDescription")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={close} disabled={busy}>
              {t("cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() =>
                pending &&
                run(() => cancelJobApprovalAction({ requestId: pending.id }), t("withdrawn"))
              }
            >
              {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
              {t("withdrawConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
