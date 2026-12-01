"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import type { Route } from "next";
import { toast } from "@/lib/notification-island/toast";

import { cn } from "@/lib/utils";
import { RelativeTime } from "@/lib/date-hydration";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import {
  Bell,
  ChevronRightIcon,
  Filter,
  GitBranch,
  ListChecks,
  PlusIcon,
  Trash2Icon,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

import {
  createWorkflowFromTemplateAction,
  deleteWorkflowAction,
  toggleWorkflowAction,
} from "./actions";
import {
  templateCopy,
  WORKFLOW_TEMPLATES,
  type WorkflowTemplate,
  type WorkflowTemplateCategory,
} from "./builder/templates";
import { IconTile } from "@/components/ui/icon-tile";

const CATEGORY_ICON: Record<WorkflowTemplateCategory, LucideIcon> = {
  Notification: Bell,
  Triage: Filter,
  Pipeline: GitBranch,
  Onboarding: ListChecks,
};
import { describeGraphWorkflow, describeWorkflow, graphActionCount } from "./builder/preview";
import { triggerMeta } from "./builder/catalog";
import type { SerializedWorkflow } from "./builder/types";
import { restoreAtIndex } from "./list-restore";
import { PendingApprovalsPanel } from "./PendingApprovalsPanel";
import type { PendingWorkflowApproval } from "./data";
import { PageHeader } from "@/components/ui/PageHeader";
import { StatusPill } from "@/components/ui/status-pill";

export function AutomationsManager({
  initialWorkflows,
  initialApprovals,
}: {
  initialWorkflows: SerializedWorkflow[];
  initialApprovals: PendingWorkflowApproval[];
}) {
  const t = useTranslations("features.automations.AutomationsManager");
  const tl = useTranslations("labels.automations");
  const searchParams = useSearchParams();
  const wantsRecipes = searchParams.get("recipes") === "1";
  const [workflows, setWorkflows] = useState(initialWorkflows);
  // `?recipes=1` (the onboarding checklist link) opens the recipes picker.
  const [showTemplates, setShowTemplates] = useState(wantsRecipes);
  // Re-open when the link is followed while this page is already mounted.
  // Adjusting state during render avoids an effect that sets state.
  const [seenWantsRecipes, setSeenWantsRecipes] = useState(wantsRecipes);
  if (wantsRecipes !== seenWantsRecipes) {
    setSeenWantsRecipes(wantsRecipes);
    if (wantsRecipes) setShowTemplates(true);
  }
  const [pending, startTransition] = useTransition();
  const [pendingDelete, setPendingDelete] = useState<{
    id: string;
    index: number;
    name: string;
  } | null>(null);

  const isEmpty = workflows.length === 0;

  function toggle(id: string, enabled: boolean, i: number) {
    setWorkflows((prev) =>
      prev.map((w, j) =>
        j === i ? { ...w, enabled, status: enabled ? "published" : "paused" } : w,
      ),
    );
    startTransition(async () => {
      const r = await toggleWorkflowAction(id, enabled);
      if (!r.ok) {
        setWorkflows((prev) =>
          prev.map((w, j) =>
            j === i
              ? { ...w, enabled: !enabled, status: enabled ? "paused" : "published" }
              : w,
          ),
        );
        toast.error(r.error ?? t("toggleError"));
      }
    });
  }

  function confirmRemove() {
    if (!pendingDelete) return;
    const { id, index } = pendingDelete;
    const removed = workflows[index];
    setPendingDelete(null);
    if (!removed) return;
    setWorkflows((prev) => prev.filter((_, j) => j !== index));
    startTransition(async () => {
      const r = await deleteWorkflowAction(id);
      if (!r.ok) {
        setWorkflows((prev) => restoreAtIndex(prev, index, removed));
        toast.error(r.error ?? t("deleteError"));
      } else {
        toast.success(t("deletedToast"));
      }
    });
  }

  function fromTemplate(template: WorkflowTemplate) {
    startTransition(async () => {
      const r = await createWorkflowFromTemplateAction(template.build());
      if (r.ok && r.workflow) {
        toast.success(t("createdToast", { name: templateCopy(template, tl).name }));
        window.location.href = `/dashboard/automations/${r.workflow.id}` as Route;
      } else {
        toast.error(r.error ?? t("templateError"));
      }
    });
  }

  return (
    <div className="w-full">
      <Header
        count={workflows.length}
        showBrowse={!isEmpty && !showTemplates}
        onCreate={() => setShowTemplates(true)}
      />

      <PendingApprovalsPanel initialApprovals={initialApprovals} />

      {/* With no recipe yet, the starter recipes are the page: pick one or start from scratch. */}
      {isEmpty || showTemplates ? (
        <TemplateGallery
          onPick={fromTemplate}
          onClose={isEmpty ? undefined : () => setShowTemplates(false)}
          pending={pending}
          empty={isEmpty}
        />
      ) : null}

      {isEmpty ? null : (
      <Card className="mt-5 gap-0 divide-y divide-hairline overflow-hidden py-0">
        {workflows.map((w, i) => (
          <WorkflowCard
            key={w.id}
            workflow={w}
            onToggle={(enabled) => toggle(w.id, enabled, i)}
            onDelete={() =>
              setPendingDelete({ id: w.id, index: i, name: w.name })
            }
            disabled={pending}
          />
        ))}
      </Card>
      )}

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
        tone="destructive"
        title={t("deleteTitle")}
        description={
          pendingDelete
            ? t("deleteDescription", { name: pendingDelete.name })
            : t("cannotBeUndone")
        }
        confirmLabel={t("deleteConfirm")}
        cancelLabel={t("keepIt")}
        onConfirm={confirmRemove}
      />
    </div>
  );
}

function Header({ count, showBrowse, onCreate }: { count: number; showBrowse: boolean; onCreate: () => void }) {
  const t = useTranslations("features.automations.AutomationsManager");
  return (
    <PageHeader
      title={t("title")}
      meta={count > 0 ? t("recipeCount", { count }) : undefined}
      actions={
      <>
        {showBrowse ? (
          <Button type="button" variant="outline" onClick={onCreate}>
            {t("browseTemplates")}
          </Button>
        ) : null}
        <Button asChild>
          <Link href={"/dashboard/automations/new" as Route}>
            <PlusIcon className="size-4" /> {t("startFromScratch")}
          </Link>
        </Button>
      </>
      }
    />
  );
}

function WorkflowCard({
  workflow,
  onToggle,
  onDelete,
  disabled,
}: {
  workflow: SerializedWorkflow;
  onToggle: (enabled: boolean) => void;
  onDelete: () => void;
  disabled: boolean;
}) {
  const t = useTranslations("features.automations.AutomationsManager");
  const tl = useTranslations("labels.automations");
  const meta = triggerMeta(workflow.trigger.event, tl);
  const graph = workflow.engineVersion === 2 ? workflow.graph : undefined;
  const nl = graph
    ? describeGraphWorkflow(graph, tl)
    : describeWorkflow(
        {
          trigger: workflow.trigger,
          conditions: workflow.conditions,
          actions: workflow.actions,
        },
        tl,
      );
  const actionCount = graph ? graphActionCount(graph) : workflow.actions.length;
  const canToggle = workflow.status === "published" || workflow.status === "paused";

  // Live is success, edits waiting to be published need our action, the rest is neutral.
  const statusTone = workflow.hasUnpublishedChanges
    ? "warning"
    : workflow.status === "published"
      ? "success"
      : "neutral";
  const statusLabel = workflow.hasUnpublishedChanges
    ? t("status.editsPending")
    : workflow.status === "published"
      ? t("status.on")
      : workflow.status === "paused"
        ? t("status.paused")
        : t("status.draft");

  return (
    <div
      className={cn(
        "group flex items-center gap-3 px-4 py-4 transition-colors hover:bg-row-wash",
        !workflow.enabled && "opacity-70",
      )}
    >
      <Link
        href={`/dashboard/automations/${workflow.id}` as Route}
        className="flex min-w-0 flex-1 items-center gap-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
      >
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="truncate text-body font-medium text-near-ink">{workflow.name}</span>
            <StatusPill tone={statusTone}>{statusLabel}</StatusPill>
          </span>
          <span className="mt-0.5 line-clamp-1 block text-small text-soft-ink">{nl}</span>
          <span className="mt-1 block text-xs text-faint-ink">
            {t.rich("workflowMeta", {
              trigger: meta.label,
              count: actionCount,
              edited: (chunks) => (
                <>
                  {chunks} <RelativeTime value={workflow.updatedAt} />
                </>
              ),
            })}
          </span>
        </span>
      </Link>
      <button
        type="button"
        onClick={onDelete}
        disabled={disabled}
        aria-label={t("deleteLabel", { name: workflow.name })}
        className="inline-flex size-8 items-center justify-center rounded-full text-soft-ink transition-colors hover:bg-soft-kraft hover:text-danger-rust focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink disabled:opacity-50"
      >
        <Trash2Icon className="size-4" />
      </button>
      <Switch
        checked={workflow.enabled}
        onCheckedChange={onToggle}
        disabled={disabled || !canToggle}
        aria-label={workflow.enabled ? t("disableLabel") : t("enableLabel")}
      />
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-faint-ink" />
    </div>
  );
}

function TemplateGallery({
  onPick,
  onClose,
  pending,
  empty,
}: {
  onPick: (t: WorkflowTemplate) => void;
  /** Omitted while there is no recipe: the gallery is then the page's content. */
  onClose?: () => void;
  pending: boolean;
  empty: boolean;
}) {
  const t = useTranslations("features.automations.AutomationsManager");
  const tl = useTranslations("labels.automations");
  return (
    <Card className="mt-5 gap-3 p-5">
      <div
        className={cn(
          "flex items-center justify-between gap-3",
          // The empty page opens on Harly's lime wash, as the first screen always has.
          empty && "-mx-2 -mt-2 rounded-[var(--radius-inner)] bg-lime-wash px-3 py-3",
        )}
      >
        <div className="flex min-w-0 items-center gap-3">
          <IconTile icon={Workflow} size={empty ? "lg" : "md"} />
          <div className="min-w-0">
            <h2 className="text-title font-semibold text-near-ink">
              {empty ? t("noRecipesTitle") : t("starterRecipes")}
            </h2>
            <p className="mt-0.5 text-small text-soft-ink">
              {empty
                ? t.rich("emptyBody", { b: (chunks) => <strong className="font-medium text-near-ink">{chunks}</strong> })
                : t("pickTemplateHint")}
            </p>
          </div>
        </div>
        {onClose ? (
          <Button type="button" variant="soft" size="sm" onClick={onClose}>
            {t("close")}
          </Button>
        ) : null}
      </div>
      <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
        {WORKFLOW_TEMPLATES.map((template) => {
          const copy = templateCopy(template, tl);
          return (
          <button
            key={template.id}
            type="button"
            onClick={() => onPick(template)}
            disabled={pending}
            className="group flex items-center gap-3 rounded-[var(--radius-inner)] p-3 text-left transition-colors hover:bg-row-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink disabled:opacity-60"
          >
            {/* The category's glyph: it differs per recipe kind, so it carries meaning. */}
            <IconTile icon={CATEGORY_ICON[template.category]} size="sm" className="self-start" />
            <span className="min-w-0 flex-1">
              <span className="block text-body font-medium text-near-ink">{copy.name}</span>
              <span className="block text-caption text-faint-ink">{copy.category}</span>
              <span className="mt-0.5 line-clamp-2 block text-small text-soft-ink">
                {copy.description}
              </span>
            </span>
            <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-faint-ink transition-transform group-hover:translate-x-0.5" />
          </button>
          );
        })}
      </div>
    </Card>
  );
}
