"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";

import { toast } from "@/lib/notification-island/toast";
import { cn } from "@/lib/utils";

import { FocusModeShell } from "@/components/focus-mode/FocusModeShell";
import { useUnsavedChangesGuard } from "@/components/focus-mode/useUnsavedChangesGuard";
import { UnsavedChangesDialog } from "@/components/focus-mode/UnsavedChangesDialog";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { PreviewFrame, PREVIEW_DEVICE_WIDTH, type PreviewDevice } from "@/components/preview/PreviewFrame";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, useConfirm } from "@/components/ui/confirm-dialog";
import {
  createCareerPreviewLinkAction,
  discardCareerPageDraftAction,
  publishCareerPageAction,
  saveCareerPageDraftAction,
  type CareerPageActionResult,
} from "@/features/career-page/actions";
import {
  CAREER_PRESETS,
  type CareerPageConfig,
  type CareerTemplate,
  type PresetCopy,
} from "@/features/career-page/config";
import type { JobAlertFormProps } from "@/features/job-alerts/JobAlertForm";
import type { Locale } from "@/i18n/config";
import { CareerPreviewLocale } from "@/features/career-page/CareerPreviewLocale";
import type { CareerPreviewMessages } from "@/features/career-page/preview-messages";
import { CareerPageRender } from "@/features/career-page/CareerPageRender";
import {
  publicBoardPath,
  staffBoardPreviewHref,
  type PublicBoardBase,
} from "@/lib/public-board-urls";

import type { BuilderSection, BuilderWorkspace, Job } from "./types";
import { BuilderTopBar, type PublishState } from "./BuilderTopBar";
import { BuilderSidebar } from "./BuilderSidebar";
import { errorsBySection, sectionOfPath, validateConfig } from "./builder-logic";
import { FieldErrorsContext } from "./primitives";
import { templateLabel } from "./template-capabilities";
import {
  TemplatePanel,
  ContentPanel,
  SectionsPanel,
  JobsPanel,
  DesignPanel,
  FooterPanel,
  DiscoveryPanel,
} from "./panels";
import { MonitorIcon, SmartphoneIcon, TabletIcon } from "./builder-icons";

const DEVICES = [
  { value: "desktop", icon: MonitorIcon },
  { value: "tablet", icon: TabletIcon },
  { value: "mobile", icon: SmartphoneIcon },
] as const;

type Write = "save" | "publish" | "discard";
type Conflict = Extract<CareerPageActionResult, { conflict: true }> & { write: Write };

export function CareerPageBuilder({
  initialConfig,
  initialDraft,
  initialVersion,
  published,
  workspace,
  boardBase,
  presetCopies,
  previewMessages,
  jobs,
  availableLegalPages = [],
  jobAlerts = null,
}: {
  /** The draft when there is one, else the live page. */
  initialConfig: CareerPageConfig;
  initialDraft: boolean;
  /** Names what the builder loaded; writes are refused if it has moved. */
  initialVersion: string;
  /** Whether the live page was ever published. */
  published: boolean;
  workspace: BuilderWorkspace;
  /** Public board base (`getPublicBoardBase`): `""` when this workspace is served at the site root. */
  boardBase: PublicBoardBase;
  /** Seed text per language (preset-copy.ts), so new and reset pages start in the site language. */
  presetCopies: Record<Locale, PresetCopy>;
  /** Career-page messages per language: the preview renders in the site language. */
  previewMessages: Record<Locale, CareerPreviewMessages>;
  jobs: Job[];
  availableLegalPages?: string[];
  /** The inert job alert form, when the board offers one. */
  jobAlerts?: JobAlertFormProps | null;
}) {
  const router = useRouter();
  const t = useTranslations("features.careerPage.careerPageBuilder");
  const tTopBar = useTranslations("features.careerPage.builderTopBar");
  // A never-configured workspace starts from the Minimal preset, and that
  // preset can be published as-is (what you see is what goes live).
  const startingConfig = useCallback(
    (from: CareerPageConfig) =>
      from.template === ""
        ? CAREER_PRESETS.minimal(presetCopies[from.language], from.language)
        : from,
    [presetCopies],
  );
  const [neverPublished, setNeverPublished] = useState(!published);
  const [config, setConfig] = useState<CareerPageConfig>(() => startingConfig(initialConfig));
  const [hasDraft, setHasDraft] = useState(initialDraft);
  const [version, setVersion] = useState(initialVersion);
  // What the server holds for this editor; null while nothing has been stored.
  const [baseline, setBaseline] = useState<string | null>(() =>
    initialConfig.template === "" ? null : JSON.stringify(initialConfig),
  );
  const [activeSection, setActiveSection] = useState<BuilderSection>("template");
  const [device, setDevice] = useState<PreviewDevice>("desktop");
  const [mobileView, setMobileView] = useState<"edit" | "preview">("edit");
  const [busy, setBusy] = useState<Write | "preview" | null>(null);
  const busyRef = useRef(false);
  const [flash, setFlash] = useState<"saved" | "published" | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  // Errors are shown from the first failed save on, then live.
  const [showErrors, setShowErrors] = useState(false);
  // Bumped on reset so uncontrolled editors (rich text) reload their value.
  const [contentKey, setContentKey] = useState(0);
  const editorRef = useRef<HTMLDivElement>(null);

  const unsaved = useMemo(
    () => baseline === null || JSON.stringify(config) !== baseline,
    [config, baseline],
  );
  const { confirmDiscard, discardDialogProps } = useUnsavedChangesGuard(unsaved);
  const confirm = useConfirm();
  const format = useFormatter();

  const tLogic = useTranslations("labels.careerPage.builderLogic");
  const tTemplates = useTranslations("labels.careerPage.templates");
  const errors = useMemo(
    () => (showErrors ? validateConfig(config, tLogic) : {}),
    [showErrors, config, tLogic],
  );
  const errorCounts = useMemo(() => errorsBySection(errors), [errors]);

  const update = useCallback((producer: (draft: CareerPageConfig) => void) => {
    setConfig((prev) => {
      const next = structuredClone(prev);
      producer(next);
      return next;
    });
    setFlash(null);
  }, []);

  const replaceConfig = useCallback((next: CareerPageConfig) => {
    setConfig(next);
    setContentKey((k) => k + 1);
    setFlash(null);
  }, []);

  function handleTemplateChange(t: CareerTemplate) {
    if (t === config.template) return;
    // Content carries over; controls the new template ignores are hidden.
    update((d) => void (d.template = t));
  }

  async function handleExit() {
    if (!(await confirmDiscard())) return;
    router.push("/dashboard");
  }

  /** Whether the fields pass the server's rules; shows the first that does not. */
  const validate = useCallback(() => {
    const issues = validateConfig(config, tLogic);
    const paths = Object.keys(issues);
    if (paths.length === 0) return true;
    setShowErrors(true);
    const first = paths[0];
    setActiveSection(sectionOfPath(first));
    toast.error(t("fixFields", { count: paths.length }));
    // Wait for the panel to render (and its card to open), then reveal the field.
    window.setTimeout(() => {
      const el = editorRef.current?.querySelector<HTMLElement>(`[data-field-path="${CSS.escape(first)}"]`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
      el?.querySelector<HTMLElement>("input, textarea, [contenteditable=true]")?.focus({ preventScroll: true });
    }, 80);
    return false;
  }, [config, t, tLogic]);

  /** Sends one write and applies its answer. True when the server took it. */
  const send = useCallback(
    async (write: Write, fromVersion: string) => {
      if (busyRef.current) return false;
      busyRef.current = true;
      setBusy(write);
      const snapshot = config;
      const failed = write === "publish" ? t("publishFailed") : t("saveFailed");
      try {
        const result =
          write === "save"
            ? await saveCareerPageDraftAction(snapshot, fromVersion)
            : write === "publish"
              ? await publishCareerPageAction(snapshot, fromVersion)
              : await discardCareerPageDraftAction(fromVersion);
        if (!result.success) {
          if (result.conflict) setConflict({ ...result, write });
          else toast.error(result.error);
          return false;
        }
        setVersion(result.version);
        setHasDraft(result.hasDraft);
        setShowErrors(false);
        if (write === "discard") {
          replaceConfig(startingConfig(result.config));
          setBaseline(result.config.template === "" ? null : JSON.stringify(result.config));
          toast.success(t("draftDiscarded"));
          return true;
        }
        setBaseline(JSON.stringify(snapshot));
        if (write === "publish") setNeverPublished(false);
        setFlash(write === "publish" ? "published" : "saved");
        toast.success(write === "publish" ? t("published") : t("draftSaved"));
        return true;
      } catch {
        toast.error(failed);
        return false;
      } finally {
        busyRef.current = false;
        setBusy(null);
      }
    },
    [config, replaceConfig, startingConfig, t],
  );

  const canSave = unsaved && !busy;
  const canPublish = (unsaved || hasDraft || neverPublished) && !busy;
  const canDiscard = (hasDraft || (unsaved && baseline !== null)) && !busy;
  const canPreview = (unsaved || hasDraft) && !busy;

  const handleSave = useCallback(() => {
    if (canSave && validate()) void send("save", version);
  }, [canSave, validate, send, version]);

  function handlePublish() {
    if (canPublish && validate()) void send("publish", version);
  }

  async function handleDiscard() {
    if (!canDiscard) return;
    const ok = await confirm({
      tone: "destructive",
      title: t("discardTitle"),
      description: t("discardDescription"),
      confirmLabel: t("discardConfirm"),
      cancelLabel: t("keepEditing"),
    });
    if (!ok) return;
    if (hasDraft) return void send("discard", version);
    // Nothing stored: only this window's edits go.
    replaceConfig(JSON.parse(baseline!) as CareerPageConfig);
  }

  async function handlePreview() {
    if (!canPreview || (unsaved && !validate())) return;
    // Opened inside the click, or the browser treats it as a pop-up.
    const tab = window.open("", "_blank");
    if (!tab) return void toast.error(t("popupBlocked"));
    tab.opener = null;
    if (unsaved && !(await send("save", version))) return tab.close();
    setBusy("preview");
    try {
      const link = await createCareerPreviewLinkAction();
      if (link.success) return tab.location.replace(link.path);
      tab.close();
      toast.error(link.error);
    } catch {
      tab.close();
      toast.error(t("saveFailed"));
    } finally {
      setBusy(null);
    }
  }

  function loadTheirs(theirs: Conflict) {
    replaceConfig(startingConfig(theirs.config));
    setBaseline(theirs.config.template === "" ? null : JSON.stringify(theirs.config));
    if (!theirs.hasDraft && theirs.config.template !== "") setNeverPublished(false);
    setHasDraft(theirs.hasDraft);
    setVersion(theirs.version);
    setShowErrors(false);
    setConflict(null);
  }

  // ⌘S / Ctrl+S saves the draft; always swallow the browser's "save page".
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        handleSave();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleSave]);

  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), 4000);
    return () => window.clearTimeout(timer);
  }, [flash]);

  const handlePreviewLink = useCallback(
    (href: string) => {
      const url = new URL(href);
      const isBoard =
        url.origin === window.location.origin &&
        (boardBase === "" || url.pathname === boardBase || url.pathname.startsWith(`${boardBase}/`));
      toast(isBoard ? t("linkInactive") : t("externalLinkDisabled"), {
        description: isBoard ? t("jobPageNewTab") : url.host,
        action: {
          label: t("openInNewTab"),
          onClick: () => window.open(href, "_blank", "noopener,noreferrer"),
        },
      });
    },
    [boardBase, t],
  );

  const state: PublishState =
    busy === "publish"
      ? "publishing"
      : busy === "save"
        ? "saving"
        : neverPublished
          ? "never"
          : unsaved
            ? "dirty"
            : hasDraft
              ? "draft"
              : "live";
  const panelProps = { config, update, workspace };

  return (
    <>
      <FocusModeShell
        title={tTopBar("title")}
        topBar={
          <BuilderTopBar
            state={state}
            flash={flash}
            templateLabel={templateLabel(config.template, tTemplates)}
            onExit={handleExit}
            canSave={canSave}
            canPublish={canPublish}
            canDiscard={canDiscard}
            canPreview={canPreview}
            onSave={handleSave}
            onPublish={handlePublish}
            onDiscard={() => void handleDiscard()}
            onPreview={() => void handlePreview()}
            onTemplateClick={() => {
              setActiveSection("template");
              setMobileView("edit");
            }}
            boardUrl={staffBoardPreviewHref(boardBase)}
          />
        }
      >
        <div className="flex min-h-0 w-full flex-1 flex-col md:flex-row">
          <BuilderSidebar
            active={activeSection}
            onChange={(s) => {
              setActiveSection(s);
              setMobileView("edit");
            }}
            errorCounts={errorCounts}
          />

          <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
          {/* Below lg the editor and preview share the screen through a toggle. */}
          <div className="flex items-center justify-center border-b border-hairline bg-warm-paper px-4 py-2 lg:hidden">
            <SegmentedControl
              aria-label={t("viewLabel")}
              value={mobileView}
              onValueChange={setMobileView}
              options={[
                { value: "edit", label: t("edit") },
                { value: "preview", label: t("preview") },
              ]}
              className="w-56"
            />
          </div>

          {/* Editor column */}
          <div
            ref={editorRef}
            className={cn(
              "min-h-0 w-full flex-1 overflow-y-auto border-hairline bg-warm-paper lg:block lg:w-[400px] lg:flex-none lg:border-r min-[87.5rem]:w-[420px]",
              mobileView === "edit" ? "block" : "hidden",
            )}
          >
            <FieldErrorsContext.Provider value={errors}>
              <div className="mx-auto max-w-xl px-5 py-6 lg:max-w-none">
                {activeSection === "template" && (
                  <TemplatePanel
                    config={config}
                    presetCopy={presetCopies[config.language]}
                    onLanguageChange={(language) => update((draft) => void (draft.language = language))}
                    onTemplateChange={handleTemplateChange}
                    onReset={replaceConfig}
                  />
                )}
                {activeSection === "content" && <ContentPanel {...panelProps} contentKey={contentKey} />}
                {activeSection === "sections" && <SectionsPanel {...panelProps} />}
                {activeSection === "jobs" && <JobsPanel config={config} update={update} jobs={jobs} />}
                {activeSection === "design" && <DesignPanel {...panelProps} />}
                {activeSection === "footer" && (
                  <FooterPanel config={config} update={update} availableLegalPages={availableLegalPages} />
                )}
                {activeSection === "discovery" && <DiscoveryPanel {...panelProps} boardPath={publicBoardPath(boardBase)} />}
              </div>
            </FieldErrorsContext.Provider>
          </div>

          {/* Live preview */}
          <div
            className={cn(
              "min-h-0 min-w-0 flex-1 flex-col bg-card-inset lg:flex",
              mobileView === "preview" ? "flex" : "hidden",
            )}
          >
            <div className="flex items-center justify-between gap-3 border-b border-hairline bg-pure-snow px-4 py-2">
              <p className="min-w-0 truncate text-[12px] text-soft-ink">
                <span className="font-medium text-near-ink">{t("preview")}</span>
                <span className="hidden xl:inline">
                  {" "}{t("previewMeta", { width: PREVIEW_DEVICE_WIDTH[device] })}
                </span>
              </p>
              <div role="radiogroup" aria-label={t("previewSize")} className="flex items-center gap-0.5 rounded-full bg-card-inset p-0.5">
                {DEVICES.map(({ value, icon: Icon }) => {
                  const label = t(`devices.${value}`);
                  return (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={device === value}
                    aria-label={t("devicePreview", { device: label })}
                    title={t("deviceWidth", { device: label, width: PREVIEW_DEVICE_WIDTH[value] })}
                    onClick={() => setDevice(value)}
                    className={cn(
                      "rounded-full p-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      device === value
                        ? "bg-pure-snow text-near-ink shadow-[var(--shadow-card)]"
                        : "text-soft-ink hover:text-near-ink",
                    )}
                  >
                    <Icon className="size-4" />
                  </button>
                  );
                })}
              </div>
            </div>

            <div className="min-h-0 flex-1 p-4 xl:p-6">
              <PreviewFrame
                device={device}
                background={config.theme.background}
                onLinkClick={handlePreviewLink}
              >
                <CareerPreviewLocale locale={config.language} messages={previewMessages[config.language]}>
                  <CareerPageRender
                    config={config}
                    workspace={workspace}
                    jobs={jobs}
                    boardRoot={boardBase}
                    jobAlerts={jobAlerts}
                  />
                </CareerPreviewLocale>
              </PreviewFrame>
            </div>
          </div>
          </div>
        </div>
      </FocusModeShell>
      <UnsavedChangesDialog
        open={discardDialogProps.open}
        onConfirm={discardDialogProps.onConfirm}
        onCancel={discardDialogProps.onCancel}
      />
      <ConfirmDialog
        open={conflict !== null}
        onOpenChange={(open) => !open && setConflict(null)}
        tone="warning"
        title={t("conflictTitle")}
        description={
          conflict?.changedBy && conflict.changedAt
            ? t("conflictDraftBy", {
                name: conflict.changedBy,
                date: format.dateTime(new Date(conflict.changedAt), { dateStyle: "medium", timeStyle: "short" }),
              })
            : t("conflictOther")
        }
        confirmLabel={conflict?.write === "discard" ? t("discardConfirm") : t("conflictOverwrite")}
        cancelLabel={t("keepEditing")}
        onConfirm={() => {
          if (!conflict) return;
          setConflict(null);
          void send(conflict.write, conflict.version);
        }}
      >
        {conflict ? (
          <Button variant="outline" size="sm" onClick={() => loadTheirs(conflict)}>
            {t("conflictLoad")}
          </Button>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
