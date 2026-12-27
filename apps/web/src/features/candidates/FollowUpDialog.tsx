"use client";

import { useEffect, useId, useState, useTransition } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Checkbox } from "@/components/ui/checkbox";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { createTask } from "@/features/tasks/actions";
import {
  finishFollowUpAction,
  getFollowUpStateAction,
  setFollowUpAction,
} from "@/features/tasks/follow-up-actions";
import type { FollowUpState } from "@/features/tasks/follow-up";
import { FOLLOW_UP_PRESETS, followUpPresetDate } from "@/features/tasks/follow-up-presets";
import { toast } from "@/lib/notification-island/toast";

import { useFollowUpDay } from "@/features/tasks/use-follow-up-day";

export type FollowUpMember = { userId: string; name: string };

export type FollowUpTarget = {
  candidateId: string;
  /** The application in focus, when there is one. */
  applicationId: string | null;
  jobId: string | null;
  jobTitle: string | null;
};

type Props = {
  name: string;
  target: FollowUpTarget;
  /** For a task on a closed application, where no follow-up can be set. */
  members?: readonly FollowUpMember[];
  currentUserId?: string;
};

/**
 * "Follow up": on an active application, its follow-up (set, postpone, finish);
 * otherwise an ordinary task linked to the candidate, assigned to me by default.
 */
export function FollowUpDialog({
  open,
  onOpenChange,
  ...props
}: Props & { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        {/* Unmounts when closed, so every open starts with fresh defaults. */}
        {open ? <FollowUpBody {...props} onDone={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

type Loaded = { state: FollowUpState; userId: string };

function FollowUpBody({ onDone, ...props }: Props & { onDone: () => void }) {
  const t = useTranslations("features.followUps");
  const { applicationId } = props.target;
  const [loaded, setLoaded] = useState<Loaded | { error: string } | null>(null);

  useEffect(() => {
    if (!applicationId) return;
    let current = true;
    void getFollowUpStateAction(applicationId)
      .then((result) => {
        if (current) setLoaded(result.success ? result : { error: result.error });
      })
      .catch(() => {
        if (current) setLoaded({ error: t("errors.failed") });
      });
    return () => {
      current = false;
    };
  }, [applicationId, t]);

  const closed = !applicationId || (loaded && "state" in loaded && loaded.state.status === "closed");
  if (closed && props.members && props.currentUserId) {
    return (
      <TaskForm
        name={props.name}
        target={props.target}
        members={props.members}
        currentUserId={props.currentUserId}
        onDone={onDone}
      />
    );
  }
  if (loaded && "state" in loaded && loaded.state.status === "open") {
    return (
      <FollowUpForm
        name={props.name}
        job={props.target.jobTitle}
        applicationId={applicationId!}
        state={loaded.state}
        userId={loaded.userId}
        onDone={onDone}
      />
    );
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("title", { name: props.name })}</DialogTitle>
        <DialogDescription>{props.target.jobTitle}</DialogDescription>
      </DialogHeader>
      {loaded && "error" in loaded ? (
        <Callout tone="danger">{loaded.error}</Callout>
      ) : closed ? (
        <Callout tone="info">{t("errors.closed")}</Callout>
      ) : (
        <div role="status" aria-label={t("loading")} className="space-y-3">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      )}
    </>
  );
}

function FollowUpForm({
  name,
  job,
  applicationId,
  state,
  userId,
  onDone,
}: {
  name: string;
  job: string | null;
  applicationId: string;
  state: Extract<FollowUpState, { status: "open" }>;
  userId: string;
  onDone: () => void;
}) {
  const t = useTranslations("features.followUps");
  const formatDay = useFollowUpDay();
  const ids = useId();
  const [ownerId, setOwnerId] = useState(
    () => state.assignees.find((row) => row.userId === userId)?.userId ?? state.assignees[0]?.userId ?? "",
  );
  const owner = state.assignees.find((row) => row.userId === ownerId);
  const today = owner?.today ?? "";
  const of = (id: string) => state.followUps.find((row) => row.ownerId === id);
  const existing = of(ownerId);
  const draftFor = (id: string) => {
    const found = of(id);
    const day = state.assignees.find((row) => row.userId === id)?.today ?? "";
    return {
      dueDate: found?.dueDate ?? (day ? followUpPresetDate("tomorrow", day) : ""),
      wakeOnReply: found ? found.wakeOnReply : state.awaitingReply,
      note: found?.note ?? "",
    };
  };
  const [draft, setDraft] = useState(() => draftFor(ownerId));
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function run(action: () => Promise<{ success: boolean; error?: string }>, done: string) {
    setError(null);
    startTransition(async () => {
      try {
        const result = await action();
        if (!result.success) {
          setError(result.error ?? t("errors.failed"));
          return;
        }
        toast.success(done);
        onDone();
      } catch {
        setError(t("errors.failed"));
      }
    });
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    run(
      () => setFollowUpAction({ applicationId, ownerId, ...draft }),
      t("saved", { date: formatDay(draft.dueDate) }),
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>{t("title", { name })}</DialogTitle>
        <DialogDescription>{job}</DialogDescription>
      </DialogHeader>

      {existing?.dueDate ? (
        <Callout tone={existing.dueDate <= today ? "warning" : "info"}>
          {t(existing.dueDate <= today ? "overdue" : "current", { date: formatDay(existing.dueDate) })}
        </Callout>
      ) : null}

      <fieldset className="space-y-2">
        <legend className="mb-1.5 text-sm font-medium text-near-ink">{t("when")}</legend>
        <div className="flex flex-wrap gap-2">
          {FOLLOW_UP_PRESETS.map((preset, index) => {
            const value = today ? followUpPresetDate(preset, today) : "";
            return (
              <Button
                key={preset}
                type="button"
                size="sm"
                variant={draft.dueDate === value ? "default" : "outline"}
                aria-pressed={draft.dueDate === value}
                autoFocus={index === 0}
                onClick={() => setDraft({ ...draft, dueDate: value })}
              >
                {t(`presets.${preset}`)}
              </Button>
            );
          })}
        </div>
        <Label htmlFor={`${ids}-due`} className="sr-only">
          {t("date")}
        </Label>
        <Input
          id={`${ids}-due`}
          type="date"
          min={existing?.dueDate && existing.dueDate < today ? existing.dueDate : today}
          value={draft.dueDate}
          onChange={(event) => setDraft({ ...draft, dueDate: event.target.value })}
          required
        />
      </fieldset>

      <label className="flex items-start gap-2.5 text-sm text-near-ink">
        <Checkbox
          checked={draft.wakeOnReply}
          onCheckedChange={(checked) => setDraft({ ...draft, wakeOnReply: checked === true })}
          className="mt-0.5"
        />
        <span>{t("wake")}</span>
      </label>

      <div className="space-y-1.5">
        <Label htmlFor={`${ids}-note`}>{t("note")}</Label>
        <Textarea
          id={`${ids}-note`}
          value={draft.note}
          onChange={(event) => setDraft({ ...draft, note: event.target.value })}
          maxLength={2000}
          rows={3}
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={`${ids}-owner`}>{t("owner")}</Label>
        <Select
          value={ownerId}
          onValueChange={(next) => {
            setOwnerId(next);
            setDraft(draftFor(next));
          }}
        >
          <SelectTrigger id={`${ids}-owner`} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {state.assignees.map((row) => (
              <SelectItem key={row.userId} value={row.userId}>
                {row.userId === userId ? t("me", { name: row.name }) : row.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {draft.dueDate > today ? (
        <p className="text-[13px] text-soft-ink">{t("effect", { date: formatDay(draft.dueDate) })}</p>
      ) : null}
      {error ? <Callout tone="danger">{error}</Callout> : null}

      <DialogFooter>
        {existing ? (
          <Button
            type="button"
            variant="outline"
            className="sm:mr-auto"
            disabled={pending}
            onClick={() =>
              run(() => finishFollowUpAction({ applicationId, taskId: existing.id }), t("finished"))
            }
          >
            {t("done")}
          </Button>
        ) : null}
        <Button type="button" variant="ghost" onClick={onDone} disabled={pending}>
          {t("cancel")}
        </Button>
        <Button type="submit" disabled={pending || !ownerId || !draft.dueDate}>
          {pending ? t("saving") : existing ? t("update") : t("save")}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** `YYYY-MM-DD` for a date `days` from today, in the viewer's calendar day. */
function inDays(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function TaskForm({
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
