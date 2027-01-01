"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { useLocale, useTranslations } from "next-intl";
import { Plus } from "lucide-react";

import { UnsavedChangesDialog } from "@/components/focus-mode/UnsavedChangesDialog";
import { useUnsavedChangesGuard } from "@/components/focus-mode/useUnsavedChangesGuard";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Card } from "@/components/ui/card";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { classifyActionError } from "@/components/ui/use-safe-action";
import { useSafeTransition } from "@/components/ui/use-safe-transition";
import { lintCriteria } from "@/lib/evaluation/criteria-lint";

import type { CriteriaState, CriteriaVersionSummary, SuggestedCriterion } from "../criteria";
import {
  discardCriteriaDraftAction,
  restoreCriteriaVersionAction,
  saveCriteriaDraftAction,
  suggestCriteriaAction,
} from "../rubric-actions";
import { criterionName } from "../default-names";
import { MAX_CRITERIA } from "../rubric-schema";
import { loadCriteriaStateAction } from "./actions";
import { CopyDialog } from "./CopyDialog";
import { CriterionCard } from "./CriterionCard";
import { ModelInputPanel } from "./ModelInputPanel";
import { blankItem, toInput, toItem, weightShares, type EditorItem } from "./model";
import { PreviewPanel } from "./PreviewPanel";
import { PublishDialog } from "./PublishDialog";
import { VersionsPanel } from "./VersionsPanel";
import { useViewerTimeZone } from "@/lib/date-hydration";

const AUTOSAVE_MS = 1200;

function contentOf(state: CriteriaState) {
  const source = state.draft ?? state.published;
  return {
    items: (source?.criteria ?? []).map(toItem),
    publishCriteria: source?.publishCriteria ?? false,
  };
}

const snapshotOf = (items: EditorItem[], publishCriteria: boolean) =>
  JSON.stringify([items.map(toInput), publishCriteria]);

export function CriteriaEditor({
  jobId,
  initial,
  canEdit,
  canReadApplications,
  aiConfigured,
}: {
  jobId: string;
  initial: CriteriaState;
  canEdit: boolean;
  canReadApplications: boolean;
  aiConfigured: boolean;
}) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("features.criteriaEditor");
  const tName = useTranslations("features.criteriaEditor.defaultNames");
  const locale = useLocale();
  const confirm = useConfirm();

  const [server, setServer] = useState(initial);
  const [start] = useState(() => contentOf(initial));
  const [items, setItems] = useState(start.items);
  const [publishCriteria, setPublishCriteria] = useState(start.publishCriteria);
  const [saved, setSaved] = useState(() => snapshotOf(start.items, start.publishCriteria));
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [saveError, setSaveError] = useState<{ snapshot: string; message: string } | null>(null);
  const [conflict, setConflict] = useState<{ by: string | null } | null>(null);
  const [dialog, setDialog] = useState<"publish" | "preview" | "copy" | null>(null);
  const [suggestions, setSuggestions] = useState<SuggestedCriterion[] | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState("criteria");
  const [pending, run, failure] = useSafeTransition();

  const snapshot = snapshotOf(items, publishCriteria);
  const dirty = canEdit && snapshot !== saved;
  const valid = items.length > 0 && items.every((item) => item.label.trim());
  const token = useRef(initial.draft?.updatedAt ?? null);
  const savedRef = useRef(saved);
  const inFlight = useRef<Promise<boolean> | null>(null);
  const latest = useRef({ snapshot, items, publishCriteria, published: server.published });
  useEffect(() => {
    latest.current = { snapshot, items, publishCriteria, published: server.published };
  });

  const { discardDialogProps } = useUnsavedChangesGuard(dirty);
  const shares = weightShares(items);
  const warnings = useMemo(
    () =>
      lintCriteria(
        items.map((item) => {
          const input = toInput(item);
          return { ...input, key: item.uid };
        }),
      ),
    [items],
  );

  /** Saves what is on screen. Resolves true when there is nothing left to save. */
  function save(): Promise<boolean> {
    // A save already on its way is followed by one for what changed since.
    if (inFlight.current) return inFlight.current.then((ok) => (ok ? save() : false));
    const now = latest.current;
    const sent = now.snapshot;
    if (sent === savedRef.current) return Promise.resolve(true);
    if (now.items.length === 0 || now.items.some((item) => !item.label.trim())) return Promise.resolve(false);
    setSaving(true);
    const request = (async () => {
      try {
        const result = await saveCriteriaDraftAction({
          jobId,
          criteria: now.items.map(toInput),
          expectedUpdatedAt: token.current,
          expectedPublishedId: now.published?.rubricId ?? null,
          publishCriteria: now.publishCriteria,
        });
        if (!result.success) {
          if (result.code === "conflict") setConflict({ by: result.updatedBy ?? null });
          else setSaveError({ snapshot: sent, message: result.error });
          return false;
        }
        token.current = result.draft.updatedAt;
        savedRef.current = sent;
        setSaved(sent);
        setSavedAt(new Date());
        setSaveError(null);
        setServer((current) => ({ ...current, draft: result.draft }));
        return true;
      } catch (error) {
        const kind = classifyActionError(error, navigator.onLine);
        setSaveError({ snapshot: sent, message: t(kind === "offline" ? "saveOffline" : "saveFailed") });
        return false;
      } finally {
        inFlight.current = null;
        setSaving(false);
      }
    })();
    inFlight.current = request;
    return request;
  }
  useEffect(() => {
    // After a failure, wait for another edit or a retry.
    if (!dirty || !valid || conflict || saving || saveError?.snapshot === snapshot) return;
    const timer = setTimeout(() => void save(), AUTOSAVE_MS);
    return () => clearTimeout(timer);
  });

  function adopt(state: CriteriaState) {
    const content = contentOf(state);
    const next = snapshotOf(content.items, content.publishCriteria);
    token.current = state.draft?.updatedAt ?? null;
    savedRef.current = next;
    setServer(state);
    setItems(content.items);
    setPublishCriteria(content.publishCriteria);
    setSaved(next);
    setSavedAt(null);
    setSaveError(null);
    setConflict(null);
    setSuggestions(null);
    setOpen(new Set());
  }

  async function fetchState(): Promise<CriteriaState | null> {
    const result = await loadCriteriaStateAction(jobId);
    if (result.success) return result.data;
    setNotice(result.error);
    return null;
  }

  async function takeTheirs() {
    if (!(await confirm({ tone: "warning", title: t("conflict.loadTitle"), description: t("conflict.loadBody"), confirmLabel: t("conflict.load") }))) return;
    run(async () => {
      const state = await fetchState();
      if (state) adopt(state);
    });
  }

  async function keepMine() {
    if (!(await confirm({ tone: "warning", title: t("conflict.keepTitle"), description: t("conflict.keepBody"), confirmLabel: t("conflict.keep") }))) return;
    run(async () => {
      const state = await fetchState();
      if (!state) return;
      token.current = state.draft?.updatedAt ?? null;
      latest.current = { ...latest.current, published: state.published };
      setServer(state);
      setConflict(null);
      await save();
    });
  }

  async function publish() {
    setNotice(null);
    if (dirty && !(await save())) return;
    if (token.current) setDialog("publish");
  }

  async function discard() {
    if (!(await confirm({ tone: "destructive", title: t("discardTitle"), description: t("discardBody"), confirmLabel: t("discard") }))) return;
    run(async () => {
      await inFlight.current;
      if (token.current) {
        const result = await discardCriteriaDraftAction({ jobId, expectedUpdatedAt: token.current });
        if (!result.success) {
          if (result.code === "conflict") setConflict({ by: result.updatedBy ?? null });
          else setNotice(result.error);
          return;
        }
      }
      const state = await fetchState();
      if (state) adopt(state);
    });
  }

  async function restore(version: CriteriaVersionSummary) {
    if (
      (server.draft || dirty) &&
      !(await confirm({ tone: "warning", title: t("versions.restoreTitle", { version: version.version }), description: t("versions.restoreBody"), confirmLabel: t("versions.restore") }))
    ) {
      return;
    }
    run(async () => {
      await inFlight.current;
      const result = await restoreCriteriaVersionAction({ jobId, rubricId: version.rubricId, expectedUpdatedAt: token.current });
      if (!result.success) {
        if (result.code === "conflict") setConflict({ by: result.updatedBy ?? null });
        else setNotice(result.error);
        setTab("criteria");
        return;
      }
      const state = await fetchState();
      if (state) adopt(state);
      setTab("criteria");
    });
  }

  function suggest(ai: boolean) {
    setNotice(null);
    run(async () => {
      const result = await suggestCriteriaAction({ jobId, ai });
      if (!result.success) return setNotice(result.error);
      const taken = new Set(items.map((item) => item.label.trim().toLowerCase()));
      setSuggestions(result.suggestions.filter((item) => !taken.has(item.label.toLowerCase())));
      setPicked(new Set());
      if (result.aiProblem) setNotice(t(`suggest.${result.aiProblem}`));
    });
  }

  function addSuggestions() {
    const chosen = (suggestions ?? []).filter((item) => picked.has(item.key));
    // Without their keys: the server names them, and never twice the same.
    setItems((current) => [...current, ...chosen.map((item) => ({ ...toItem(item), key: undefined }))].slice(0, MAX_CRITERIA));
    setSuggestions(null);
  }

  function add() {
    if (items.length >= MAX_CRITERIA) return;
    const item = blankItem();
    setItems([...items, item]);
    setOpen(new Set([...open, item.uid]));
  }

  const update = (uid: string, patch: Partial<EditorItem>) =>
    setItems((current) => current.map((item) => (item.uid === uid ? { ...item, ...patch } : item)));
  const move = (from: number, to: number) =>
    setItems((current) => (to < 0 || to >= current.length ? current : arrayMove(current, from, to)));

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  function dragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    move(
      items.findIndex((item) => item.uid === active.id),
      items.findIndex((item) => item.uid === over.id),
    );
  }
  const nameOf = (uid: string | number) => items.find((item) => item.uid === uid)?.label || t("untitled");
  const positionOf = (uid: string | number) => items.findIndex((item) => item.uid === uid) + 1;
  const announcements = {
    onDragStart: ({ active }: { active: { id: string | number } }) => t("dnd.start", { name: nameOf(active.id) }),
    onDragOver: ({ active, over }: { active: { id: string | number }; over: { id: string | number } | null }) =>
      over ? t("dnd.over", { name: nameOf(active.id), position: positionOf(over.id), total: items.length }) : undefined,
    onDragEnd: ({ active, over }: { active: { id: string | number }; over: { id: string | number } | null }) =>
      over ? t("dnd.end", { name: nameOf(active.id), position: positionOf(over.id), total: items.length }) : undefined,
    onDragCancel: ({ active }: { active: { id: string | number } }) => t("dnd.cancel", { name: nameOf(active.id) }),
  };

  function onKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (!canEdit) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      setSaveError(null);
      void save();
      return;
    }
    const target = event.target as HTMLElement;
    if (tab !== "criteria" || event.metaKey || event.ctrlKey || event.altKey || event.key !== "n") return;
    if (target.closest("input, textarea, select, [role=dialog]")) return;
    event.preventDefault();
    add();
  }

  const status = conflict
    ? t("status.conflict")
    : saving
      ? t("status.saving")
      : saveError
        ? t("status.failed")
        : dirty
          ? valid
            ? t("status.unsaved")
            : t("status.incomplete")
          : savedAt
            ? t("status.savedAt", { time: new Intl.DateTimeFormat(locale, { timeZone: viewerZone, timeStyle: "short" }).format(savedAt) })
            : server.draft
              ? server.draft.updatedBy
                ? t("status.draftBy", { name: server.draft.updatedBy.name })
                : t("status.draft")
              : server.published
                ? t("status.published", { version: server.published.version })
                : t("status.implicit");

  const startActions = canEdit ? (
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" onClick={add} disabled={items.length >= MAX_CRITERIA}>
        <Plus className="size-4" />
        {items.length === 0 ? t("writeOwn") : t("add")}
      </Button>
      <Button type="button" variant="outline" onClick={() => suggest(false)} disabled={pending}>{t("suggest.rules")}</Button>
      {aiConfigured ? (
        <Button type="button" variant="outline" onClick={() => suggest(true)} disabled={pending}>{t("suggest.ai")}</Button>
      ) : null}
      <Button type="button" variant="outline" onClick={() => setDialog("copy")}>{t("copy.open")}</Button>
    </div>
  ) : null;

  return (
    <div className="space-y-4" onKeyDown={onKeys}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p role="status" className="text-[13px] text-soft-ink">{status}</p>
        <div className="flex flex-wrap gap-2">
          {canEdit && server.draft ? (
            <Button type="button" variant="ghost" onClick={discard} disabled={pending}>{t("discard")}</Button>
          ) : null}
          {canEdit && (server.draft || server.published) ? (
            <Button type="button" variant="outline" onClick={async () => { if (!dirty || (await save())) setDialog("preview"); }}>
              {t("preview.open")}
            </Button>
          ) : null}
          {canEdit ? (
            <Button type="button" onClick={publish} disabled={pending || Boolean(conflict) || (!server.draft && !dirty) || (dirty && !valid)}>
              {t("publish.open")}
            </Button>
          ) : null}
        </div>
      </div>

      {!canEdit ? <Callout tone="info">{t("readOnly")}</Callout> : null}
      {conflict ? (
        <Callout tone="warning" title={conflict.by ? t("conflict.by", { name: conflict.by }) : t("conflict.unknown")}>
          <p>{t("conflict.body")}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" onClick={takeTheirs}>{t("conflict.load")}</Button>
            <Button type="button" size="sm" variant="outline" onClick={keepMine}>{t("conflict.keep")}</Button>
          </div>
        </Callout>
      ) : null}
      {saveError && !conflict ? (
        <Callout tone="danger" title={saveError.message}>
          <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => { setSaveError(null); void save(); }}>
            {t("retry")}
          </Button>
        </Callout>
      ) : null}
      {notice || failure ? <Callout tone="warning">{notice ?? failure?.message}</Callout> : null}

      <Tabs value={tab} onValueChange={setTab} className="gap-4">
        <TabsList className="h-auto max-w-full flex-wrap justify-start">
          <TabsTrigger value="criteria" count={items.length}>{t("tabs.criteria")}</TabsTrigger>
          <TabsTrigger value="versions">{t("tabs.versions")}</TabsTrigger>
          <TabsTrigger value="model">{t("tabs.model")}</TabsTrigger>
        </TabsList>

        <TabsContent value="criteria" className="space-y-3">
          {items.length === 0 ? (
            <Card className="gap-3 p-5">
              <h2 className="text-[15px] font-semibold text-near-ink">{t("empty.title")}</h2>
              <p className="text-[13.5px] text-soft-ink">{t(server.implicit.length > 0 ? "empty.body" : "empty.bodyNothingDerived")}</p>
              {server.implicit.length > 0 ? (
                <ul className="flex flex-wrap gap-1.5">
                  {server.implicit.map((item) => (
                    <li key={item.key} className="rounded-full bg-card-inset px-2.5 py-1 text-[12.5px] text-near-ink">{criterionName(item, tName)}</li>
                  ))}
                </ul>
              ) : null}
              {startActions}
              {canEdit && server.implicit.length > 0 ? (
                <Button type="button" variant="ghost" className="self-start" onClick={() => setItems(server.implicit.map((item) => ({ ...toItem(item), key: undefined })))}>
                  {t("empty.useImplicit")}
                </Button>
              ) : null}
            </Card>
          ) : (
            <>
              <p className="text-[12.5px] text-soft-ink">{canEdit ? t("listHint") : t("shareHint")}</p>
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragEnd={dragEnd}
                accessibility={{ announcements, screenReaderInstructions: { draggable: t("dnd.instructions") } }}
              >
                <SortableContext items={items.map((item) => item.uid)} strategy={verticalListSortingStrategy}>
                  <ul className="space-y-2" aria-label={t("tabs.criteria")}>
                    {items.map((item, index) => (
                      <CriterionCard
                        key={item.uid}
                        item={item}
                        index={index}
                        count={items.length}
                        share={shares.get(item.uid) ?? 0}
                        open={open.has(item.uid)}
                        readOnly={!canEdit}
                        warnings={warnings.filter((warning) => warning.key === item.uid)}
                        questions={server.questions}
                        onToggle={() => {
                          const next = new Set(open);
                          if (!next.delete(item.uid)) next.add(item.uid);
                          setOpen(next);
                        }}
                        onChange={(patch) => update(item.uid, patch)}
                        onMove={(by) => move(index, index + by)}
                        onRemove={() => setItems(items.filter((other) => other.uid !== item.uid))}
                      />
                    ))}
                  </ul>
                </SortableContext>
              </DndContext>
              {startActions}
              {canEdit ? (
                <label className="flex items-start gap-2.5 text-[13px] text-near-ink">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 shrink-0 accent-[var(--near-ink)]"
                    checked={publishCriteria}
                    onChange={(event) => setPublishCriteria(event.target.checked)}
                  />
                  <span>
                    {t("publish.showPublic")}
                    <span className="block text-soft-ink">{t("publish.showPublicHint")}</span>
                  </span>
                </label>
              ) : null}
            </>
          )}

          {suggestions ? (
            <Card className="gap-3 p-4">
              <h2 className="text-[15px] font-semibold text-near-ink">{t("suggest.title")}</h2>
              <p className="text-[13px] text-soft-ink">{suggestions.length ? t("suggest.body") : t("suggest.none")}</p>
              <ul className="space-y-2">
                {suggestions.map((item) => (
                  <li key={item.key}>
                    <label className="flex items-start gap-2.5 text-[13.5px] text-near-ink">
                      <input
                        type="checkbox"
                        className="mt-0.5 size-4 shrink-0 accent-[var(--near-ink)]"
                        checked={picked.has(item.key)}
                        onChange={() => {
                          const next = new Set(picked);
                          if (!next.delete(item.key)) next.add(item.key);
                          setPicked(next);
                        }}
                      />
                      <span className="min-w-0 break-words">
                        {item.label}
                        <span className="block text-[12.5px] text-soft-ink">
                          {item.sentence ? t("suggest.from", { sentence: item.sentence }) : (item.description ?? t("suggest.byAi"))}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2">
                <Button type="button" onClick={addSuggestions} disabled={picked.size === 0}>{t("suggest.add", { count: picked.size })}</Button>
                <Button type="button" variant="ghost" onClick={() => setSuggestions(null)}>{t("suggest.dismiss")}</Button>
              </div>
            </Card>
          ) : null}
        </TabsContent>

        <TabsContent value="versions">
          <VersionsPanel jobId={jobId} versions={server.versions} canEdit={canEdit} onRestore={restore} />
        </TabsContent>
        <TabsContent value="model">
          <ModelInputPanel key={server.draft?.updatedAt ?? server.published?.rubricId ?? "none"} jobId={jobId} canReadApplications={canReadApplications} />
        </TabsContent>
      </Tabs>

      {dialog === "publish" && token.current ? (
        <PublishDialog
          jobId={jobId}
          expectedUpdatedAt={token.current}
          publishCriteria={publishCriteria}
          names={items.map((item) => item.label)}
          onClose={() => setDialog(null)}
          onConflict={() => {
            setDialog(null);
            setConflict({ by: null });
          }}
          onPublished={() => {
            setDialog(null);
            run(async () => {
              const state = await fetchState();
              if (state) adopt(state);
            });
          }}
        />
      ) : null}
      {dialog === "preview" ? (
        <PreviewPanel jobId={jobId} canReadApplications={canReadApplications} aiConfigured={aiConfigured} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === "copy" ? (
        <CopyDialog
          jobId={jobId}
          replaces={items.length > 0}
          onClose={() => setDialog(null)}
          onCopied={(criteria) => {
            setItems(criteria.map((item) => toItem(item)));
            setDialog(null);
          }}
        />
      ) : null}
      <UnsavedChangesDialog {...discardDialogProps} />
    </div>
  );
}
