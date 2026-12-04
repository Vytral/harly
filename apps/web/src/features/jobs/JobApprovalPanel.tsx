"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2, ShieldCheck } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
};

type PanelDialog = "request" | "approve" | "reject" | "reassign" | "withdraw" | null;

/**
 * Approval in the job editor: ask a named person to sign off on a draft, see who
 * has it and since when, and, for the approver, approve (which publishes) or
 * reject with a reason. The requester can withdraw or hand the request to
 * someone else.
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

  return (
    <>
      <Card className="gap-3 bg-card-inset py-4 shadow-none">
        <CardHeader className="px-4">
          <CardTitle className="flex items-center gap-2">
            <ShieldCheck className="size-4 text-soft-ink" aria-hidden />
            {t("title")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 px-4">
          {pending ? (
            <>
              <p className="text-[13px] text-near-ink">
                {t("waitingFor", { approver: pending.approverName })}
              </p>
              <p className="text-[12.5px] text-soft-ink">
                {t("requestedBy", { requester: pending.requesterName, date: requestedOn })}
              </p>
              <div className="flex flex-col gap-1.5">
                {isApprover && canDecide ? (
                  <>
                    <Button size="sm" className="w-full justify-start" onClick={() => setDialog("approve")}>
                      <CheckCircle2 className="size-4" />
                      {t("approve")}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="w-full justify-start"
                      onClick={() => setDialog("reject")}
                    >
                      {t("reject")}
                    </Button>
                  </>
                ) : null}
                {canManage ? (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      className="w-full justify-start"
                      onClick={() => setDialog("reassign")}
                      disabled={approvers.length === 0}
                    >
                      {t("changeApprover")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="w-full justify-start"
                      onClick={() => setDialog("withdraw")}
                    >
                      {t("withdraw")}
                    </Button>
                  </>
                ) : null}
              </div>
            </>
          ) : (
            <>
              {last ? (
                <Callout tone={last.status === "approved" ? "success" : last.status === "rejected" ? "warning" : "info"}>
                  <span className="block font-medium">
                    {t(`last.${last.status}`, { approver: last.approverName })}
                  </span>
                  {last.comment ? <span className="mt-1 block whitespace-pre-line">{last.comment}</span> : null}
                </Callout>
              ) : null}
              {jobStatus === "draft" && canRequest ? (
                approvers.length > 0 ? (
                  <>
                    <p className="text-[12.5px] text-soft-ink">{t("intro")}</p>
                    <Button
                      size="sm"
                      variant="outline"
                      className="w-full justify-start"
                      onClick={() => setDialog("request")}
                    >
                      {t("request")}
                    </Button>
                  </>
                ) : (
                  <p className="text-[12.5px] text-soft-ink">{t("noApprovers")}</p>
                )
              ) : null}
            </>
          )}
        </CardContent>
      </Card>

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
