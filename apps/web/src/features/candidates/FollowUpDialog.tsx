"use client";

import { useId, useState, useTransition } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { createTask } from "@/features/tasks/actions";
import { toast } from "@/lib/notification-island/toast";

export type FollowUpMember = { userId: string; name: string };

export type FollowUpTarget = {
  candidateId: string;
  /** The application in focus, when there is one. */
  applicationId: string | null;
  jobId: string | null;
  jobTitle: string | null;
};

/** `YYYY-MM-DD` for a date `days` from today, in the viewer's calendar day. */
function inDays(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * Add a follow-up task to the candidate: linked to the candidate and to the
 * application in focus, assigned to me by default, with a due date. The task
 * lives in Tasks; when it falls due its owner gets an in-app reminder.
 */
export function FollowUpDialog({
  open,
  onOpenChange,
  name,
  target,
  members,
  currentUserId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  target: FollowUpTarget;
  members: readonly FollowUpMember[];
  currentUserId: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        {/* Unmounts when closed, so every open starts with fresh defaults. */}
        {open ? (
          <FollowUpForm
            name={name}
            target={target}
            members={members}
            currentUserId={currentUserId}
            onDone={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function FollowUpForm({
  name,
  target,
  members,
  currentUserId,
  onDone,
}: {
  name: string;
  target: FollowUpTarget;
  members: readonly FollowUpMember[];
  currentUserId: string;
  onDone: () => void;
}) {
  const t = useTranslations("features.candidates.followUp");
  const ids = useId();
  const [title, setTitle] = useState(() => t("defaultTitle", { name }));
  const [dueDate, setDueDate] = useState(() => inDays(2));
  const [ownerId, setOwnerId] = useState(currentUserId);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await createTask({
        title,
        dueDate: dueDate || undefined,
        ownerId,
        candidateId: target.candidateId,
        applicationId: target.applicationId,
        jobId: target.jobId,
      });
      if (!result.success) {
        setError(result.error ?? t("error"));
        return;
      }
      toast.success(t("created"));
      onDone();
    });
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>{t("title")}</DialogTitle>
        <DialogDescription>
          {t("description", { name, job: target.jobTitle ?? "none" })}
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-1.5">
        <Label htmlFor={`${ids}-title`}>{t("taskTitleLabel")}</Label>
        <Input
          id={`${ids}-title`}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          maxLength={200}
          autoFocus
          required
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={`${ids}-due`}>{t("dueLabel")}</Label>
          <Input
            id={`${ids}-due`}
            type="date"
            value={dueDate}
            onChange={(event) => setDueDate(event.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${ids}-owner`}>{t("assigneeLabel")}</Label>
          <Select value={ownerId} onValueChange={setOwnerId}>
            <SelectTrigger id={`${ids}-owner`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {members.map((member) => (
                <SelectItem key={member.userId} value={member.userId}>
                  {member.userId === currentUserId
                    ? t("me", { name: member.name })
                    : member.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {error ? <Callout tone="danger">{error}</Callout> : null}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone} disabled={pending}>
          {t("cancel")}
        </Button>
        <Button type="submit" disabled={pending || title.trim().length === 0}>
          {pending ? t("creating") : t("create")}
        </Button>
      </DialogFooter>
    </form>
  );
}
