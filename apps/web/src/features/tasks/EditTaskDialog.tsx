"use client";

import { useState, useTransition } from "react";
import { Calendar, Flag, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "@/lib/notification-island/toast";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { SidePanel } from "@/components/ui/side-panel";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { InterviewerSelect, type InterviewerOption } from "@/features/candidates/InterviewerSelect";
import { updateTask } from "./actions";
import { TaskLinkFields, type TaskContextOptions, type TaskLinkValues } from "./TaskLinkFields";
import type { TaskItem, TaskPriority } from "./shared";
import { TASK_PRIORITIES } from "./shared";

type Member = { id: string; name: string; image: string | null };

const PRIORITY_COLOR: Record<TaskPriority, string> = {
  low: "border-hairline text-soft-ink",
  medium: "border-status-quiet-ink/40 text-status-quiet-ink",
  high: "border-warning/40 text-warning",
  urgent: "border-destructive/40 text-destructive",
};

function toInterviewerOption(m: Member): InterviewerOption {
  return { userId: m.id, name: m.name, image: m.image };
}

export function EditTaskDialog({
  open,
  onOpenChange,
  task,
  members,
  contextOptions,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  task: TaskItem | null;
  members: Member[];
  contextOptions: TaskContextOptions;
  onSave: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const t = useTranslations("features.tasks.editTaskDialog");
  const [title, setTitle] = useState(task?.title ?? "");
  const [description, setDescription] = useState(task?.description ?? "");
  const [priority, setPriority] = useState<TaskPriority>(task?.priority ?? "medium");
  const [dueDate, setDueDate] = useState(task?.dueDate?.slice(0, 10) ?? "");
  const [ownerId, setOwnerId] = useState(task?.ownerId ?? members[0]?.id ?? "");
  const [links, setLinks] = useState<TaskLinkValues>({
    candidateId: task?.candidateId ?? null,
    applicationId: task?.applicationId ?? null,
    jobId: task?.jobId ?? null,
    interviewId: task?.interviewId ?? null,
  });
  const [error, setError] = useState<string | null>(null);

  function syncFrom(t: TaskItem) {
    setTitle(t.title);
    setDescription(t.description ?? "");
    setPriority(t.priority);
    setDueDate(t.dueDate?.slice(0, 10) ?? "");
    setOwnerId(t.ownerId);
    setLinks({
      candidateId: t.candidateId,
      applicationId: t.applicationId,
      jobId: t.jobId,
      interviewId: t.interviewId,
    });
    setError(null);
  }

  // Filled in each time it opens, from the task as it is then.
  const [syncedId, setSyncedId] = useState<string | null>(null);
  if (open && task && task.id !== syncedId) {
    setSyncedId(task.id);
    syncFrom(task);
  }
  if (!open && syncedId !== null) setSyncedId(null);

  const dirty =
    open && task !== null && syncedId === task.id &&
    (title !== task.title || description !== (task.description ?? "") || priority !== task.priority ||
      dueDate !== (task.dueDate?.slice(0, 10) ?? "") || ownerId !== task.ownerId ||
      links.candidateId !== task.candidateId || links.applicationId !== task.applicationId ||
      links.jobId !== task.jobId || links.interviewId !== task.interviewId);

  function handleOpenChange(v: boolean) {
    if (!v) setError(null);
    onOpenChange(v);
  }

  function handleSubmit() {
    if (!task) return;
    setError(null);

    startTransition(async () => {
      const result = await updateTask({
        taskId: task.id,
        title: title.trim(),
        description: description.trim() || null,
        priority,
        dueDate: dueDate || null,
        ownerId: ownerId || undefined,
        candidateId: links.candidateId,
        applicationId: links.applicationId,
        jobId: links.jobId,
        interviewId: links.interviewId,
      });

      if (result.success) {
        toast.success(t("toastUpdated"));
        onSave();
      } else {
        setError(result.error ?? t("somethingWentWrong"));
      }
    });
  }

  const interviewerMembers = members.map(toInterviewerOption);

  return (
    <SidePanel
      open={open}
      onOpenChange={handleOpenChange}
      title={t("title")}
      description={t("subtitle")}
      dirty={dirty}
      busy={pending}
      onSubmit={handleSubmit}
      footer={
        <>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
              disabled={pending}
            >
              {t("discard")}
            </Button>
            <Button type="submit" disabled={pending || !title.trim()}>
              {pending ? (
                <Loader2 className="mr-1.5 size-4 animate-spin" />
              ) : null}
              {t("saveChanges")}
            </Button>
        </>
      }
    >
          <div className="space-y-4">
          <div>
            <label htmlFor="edit-task-title" className="sr-only">{t("taskTitle")}</label>
            <Input
              id="edit-task-title"
              placeholder={t("taskTitle")}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              autoFocus
              className="text-base font-medium"
            />
          </div>

          <div>
            <label htmlFor="edit-task-description" className="sr-only">{t("descriptionLabel")}</label>
            <Textarea
              id="edit-task-description"
              placeholder={t("descriptionPlaceholder")}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              className="resize-none"
            />
          </div>

          <div className="flex flex-wrap gap-3">
            <div className="flex-1">
              <InterviewerSelect
                value={ownerId}
                onChange={setOwnerId}
                members={interviewerMembers}
                label={t("assignee")}
              />
            </div>

            <div className="flex-1">
              <label htmlFor="edit-task-due-date" className="mb-1.5 block text-[12.5px] font-medium text-soft-ink">
                <Calendar className="mr-1 inline size-3" />
                {t("dueDate")}
              </label>
              <Input
                id="edit-task-due-date"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="h-9"
              />
            </div>
          </div>

          <TaskLinkFields value={links} options={contextOptions} onChange={setLinks} />

          <div>
            <label className="mb-1.5 block text-[12.5px] font-medium text-soft-ink">
              <Flag className="mr-1 inline size-3" />
              {t("priority")}
            </label>
            <div className="flex gap-1.5">
              {TASK_PRIORITIES.map((p) => (
                <button
                  key={p}
                  type="button"
                  aria-pressed={priority === p}
                  onClick={() => setPriority(p)}
                  className={cn(
                    "rounded-[var(--radius-btn)] border px-3 py-1.5 text-xs font-medium capitalize transition-colors",
                    priority === p
                      ? cn(PRIORITY_COLOR[p], "bg-pure-snow")
                      : "border-transparent bg-card-inset text-soft-ink hover:text-near-ink",
                  )}
                >
                  {t(`priorities.${p}`)}
                </button>
              ))}
            </div>
          </div>

          {error && (
            <p role="alert" className="text-sm text-destructive">{error}</p>
          )}

          </div>
    </SidePanel>
  );
}
