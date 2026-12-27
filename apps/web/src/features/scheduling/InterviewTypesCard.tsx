"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { UnsavedChangesDialog } from "@/components/focus-mode/UnsavedChangesDialog";
import { useUnsavedChangesGuard } from "@/components/focus-mode/useUnsavedChangesGuard";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { toast } from "@/lib/notification-island/toast";

import { archiveTemplateAction, createStarterTemplatesAction, saveTemplateAction } from "./dialog-actions";
import type { SchedulingErrorCode } from "./invitation-shared";
import type { BookingRules } from "./rules";
import { EMPTY_RULES, formOf, Labelled, RulesFields, rulesOf, type RulesForm } from "./RulesFields";

export type InterviewTypeRow = {
  id: string;
  name: string;
  /** Null when the stored rules can no longer be read; saving the editor repairs it. */
  rules: BookingRules | null;
  jobs: number;
  stages: number;
};

type Editing = { row: InterviewTypeRow | null };

/** Settings card: the interview types a team reuses. */
export function InterviewTypesCard({
  types,
  members,
}: {
  types: InterviewTypeRow[];
  members: { userId: string; name: string }[];
}) {
  const t = useTranslations("features.scheduling.types");
  const errors = useTranslations("features.scheduling.invitations.errors");
  const router = useRouter();
  const [editing, setEditing] = useState<Editing>();
  const [archiving, setArchiving] = useState<InterviewTypeRow>();
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const { confirmDiscard, discardDialogProps } = useUnsavedChangesGuard(Boolean(editing) && dirty);
  const active = new Set(members.map((member) => member.userId));

  async function close() {
    if (!(await confirmDiscard())) return;
    setDirty(false);
    setEditing(undefined);
  }

  async function addStarters() {
    setBusy(true);
    try {
      const result = await createStarterTemplatesAction();
      if (!result.ok) toast.error(errors(result.error));
      router.refresh();
    } catch {
      toast.error(errors("failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section id="interview-types" className="scroll-mt-24 space-y-4 rounded-[var(--radius-card)] bg-card p-5 shadow-[var(--shadow-card)]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-56 space-y-1">
          <h2 className="text-title font-semibold text-near-ink">{t("title")}</h2>
          <p className="text-sm text-soft-ink">{t("description")}</p>
        </div>
        <Button size="sm" variant="outline" className="h-auto min-h-9 whitespace-normal" onClick={() => setEditing({ row: null })}>
          {t("add")}
        </Button>
      </div>

      {types.length === 0 ? (
        <div className="space-y-3 rounded-[var(--radius-inner)] bg-card-inset p-5 text-center">
          <p className="text-sm text-soft-ink">{t("empty")}</p>
          <Button size="sm" className="h-auto min-h-9 whitespace-normal" disabled={busy} onClick={addStarters}>
            {t("addStarters")}
          </Button>
          <p className="text-caption text-soft-ink">{t("startersHint")}</p>
        </div>
      ) : (
        <ul className="space-y-2">
          {types.map((type) => {
            const panel = type.rules?.groups.flatMap((group) => group.userIds) ?? [];
            return (
              <li key={type.id} className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-inner)] bg-card-inset p-3">
                <div className="min-w-0 flex-1 basis-48">
                  <p className="font-medium text-near-ink [overflow-wrap:anywhere]">{type.name}</p>
                  <p className="text-sm text-soft-ink">
                    {[
                      type.rules ? t("minutes", { count: type.rules.durationMins }) : null,
                      t("usedBy", { jobs: type.jobs, stages: type.stages }),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {panel.some((userId) => !active.has(userId)) ? (
                    <p className="text-sm text-danger-rust">{t("peopleGone")}</p>
                  ) : null}
                </div>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" className="h-auto min-h-8 whitespace-normal" aria-label={t("editNamed", { name: type.name })} onClick={() => setEditing({ row: type })}>
                    {t("edit")}
                  </Button>
                  <Button size="sm" variant="ghost" className="h-auto min-h-8 whitespace-normal" aria-label={t("archiveNamed", { name: type.name })} onClick={() => setArchiving(type)}>
                    {t("archive")}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <Dialog open={Boolean(editing)} onOpenChange={(open) => !open && void close()}>
        <DialogContent size="lg" className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t(editing?.row ? "editTitle" : "addTitle")}</DialogTitle>
            <DialogDescription>{t("editorDescription")}</DialogDescription>
          </DialogHeader>
          {editing ? (
            <TypeForm
              row={editing.row}
              members={members}
              onDirty={() => setDirty(true)}
              onSaved={() => {
                setDirty(false);
                setEditing(undefined);
                router.refresh();
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      <UnsavedChangesDialog {...discardDialogProps} />
      <ConfirmDialog
        open={Boolean(archiving)}
        onOpenChange={(open) => !open && setArchiving(undefined)}
        tone="destructive"
        title={t("archiveTitle")}
        description={t("archiveDescription")}
        confirmLabel={t("archive")}
        onConfirm={async () => {
          const result = await archiveTemplateAction(archiving!.id);
          if (!result.ok) toast.error(errors(result.error));
          router.refresh();
        }}
      />
    </section>
  );
}

function TypeForm({
  row,
  members,
  onDirty,
  onSaved,
}: {
  row: InterviewTypeRow | null;
  members: { userId: string; name: string }[];
  onDirty: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations("features.scheduling.types");
  const errors = useTranslations("features.scheduling.invitations.errors");
  const [name, setName] = useState(row?.name ?? "");
  const [form, setForm] = useState<RulesForm>(() => {
    if (!row?.rules) return EMPTY_RULES;
    const stored = formOf(row.rules);
    // People who left cannot be unticked, so they are dropped here; the list says so.
    const here = (ids: string[]) => ids.filter((id) => members.some((member) => member.userId === id));
    return { ...stored, everyone: here(stored.everyone), oneOf: here(stored.oneOf) };
  });
  const [error, setError] = useState<SchedulingErrorCode | "failed">();
  const [busy, setBusy] = useState(false);
  const ready = name.trim() !== "" && form.everyone.length + form.oneOf.length > 0;

  async function save() {
    setBusy(true);
    setError(undefined);
    try {
      const here = new Set(members.map((member) => member.userId));
      const base = row?.rules
        ? {
            ...row.rules,
            groups: row.rules.groups.map((group) => ({
              ...group,
              observerIds: group.observerIds.filter((id) => here.has(id)),
            })),
          }
        : undefined;
      const result = await saveTemplateAction({
        id: row?.id,
        name,
        publicName: form.publicName.trim() || null,
        rules: rulesOf(form, base),
      });
      if (result.ok) onSaved();
      else setError(result.error);
    } catch {
      setError("failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !busy) void save();
      }}
    >
      <Labelled label={t("name")}>
        <Input
          value={name}
          maxLength={120}
          onChange={(event) => {
            setName(event.target.value);
            onDirty();
          }}
        />
      </Labelled>
      <RulesFields
        form={form}
        members={members}
        candidateChanges
        update={(change) => {
          setForm((current) => ({ ...current, ...change }));
          onDirty();
        }}
      />
      {error ? <p role="alert" className="text-sm text-danger-rust">{errors(error)}</p> : null}
      <DialogFooter>
        <Button type="submit" disabled={!ready || busy}>{t("save")}</Button>
      </DialogFooter>
    </form>
  );
}
