"use client";

import { useConfirm } from "@/components/ui/confirm-dialog";
import { useState, useTransition, useRef } from "react";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import { toast } from "@/lib/notification-island/toast";
import DOMPurify from "dompurify";
import { useTranslations } from "next-intl";

import {
  createEmailTemplate,
  deleteEmailTemplate,
  setActiveEmailTemplate,
  updateEmailTemplate,
} from "@/features/email-templates/actions";
import {
  SYSTEM_TEMPLATE_TYPES,
  type EmailTemplateItem,
  type TemplateType,
} from "@/features/email-templates/shared";
import {
  findUnknownVariables,
  interpolateTemplate,
  valuesForType,
  variablesForType,
} from "@/features/email-templates/interpolate";
import { ChevronRightIcon, FileTextIcon, MailIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { IconTile } from "@/components/ui/icon-tile";
import { DrawerLayout } from "@/features/candidates/DrawerLayout";
import { RichTextEditor } from "@/components/ui/RichTextEditor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Card } from "@/components/ui/card";
import {
  columnPriority,
  DataTableCard,
  DataTableRow,
  dataTable,
  dataTd,
  dataTh,
  FilterBar,
  FilterChip,
  SearchPill,
  TotalLine,
} from "@/components/ui/data-table";
import { PageHeader } from "@/components/ui/PageHeader";
import { StatusPill } from "@/components/ui/status-pill";
import { activeTone } from "@/lib/status-tone";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Sheet, SheetClose } from "@/components/ui/sheet";
import { RelativeTime } from "@/lib/date-hydration";
import { cn } from "@/lib/utils";

// ─── Constants ───────────────────────────────────────────────────────────────

const TEMPLATE_TYPES: TemplateType[] = ["general", "interview_invite", "rejection", "offer", "screening", "stage_change"];

/** Types with a matching system auto-email , these can be "activated" to override the default. */
const ACTIVATABLE_TYPES = new Set<TemplateType>(SYSTEM_TEMPLATE_TYPES);
const MANUAL_TEMPLATE_TYPES: TemplateType[] = ["general", "screening"];

function isAutomaticTemplateType(type: TemplateType) {
  return ACTIVATABLE_TYPES.has(type);
}

function typeDescriptionKey(type: TemplateType): "typeDescriptionAutomatic" | "typeDescriptionManual" {
  return isAutomaticTemplateType(type) ? "typeDescriptionAutomatic" : "typeDescriptionManual";
}

// Groups for the variable pill picker: only the variables this type of email can fill.
function variableGroups(type: TemplateType) {
  return Array.from(
    variablesForType(type).reduce((map, v) => {
      if (!map.has(v.group)) map.set(v.group, []);
      map.get(v.group)!.push(v);
      return map;
    }, new Map<string, ReturnType<typeof variablesForType>>()),
  );
}

// Starter templates shown when the workspace has no templates yet
// Starter bodies live in the catalog (`starters.<key>.body`), keyed by starter id.
const STARTER_TEMPLATES: Array<{
  key: "interviewInvitation" | "applicationRejection" | "offerExtended" | "screeningCall" | "stageUpdate";
  type: TemplateType;
}> = [
  { key: "interviewInvitation", type: "interview_invite" },
  { key: "applicationRejection", type: "rejection" },
  { key: "offerExtended", type: "offer" },
  { key: "screeningCall", type: "screening" },
  { key: "stageUpdate", type: "stage_change" },
];

const PREVIEW_URLS = {
  interview_location: "https://meet.google.com/abc-xyz",
  offer_url: "https://jobs.acme.com/portal/applications/offer-123",
  portal_link: "https://jobs.acme.com/portal",
};

const EMPTY_DRAFT = {
  name: "",
  type: "general" as TemplateType,
  subject: "",
  body: "",
};

type TemplateDraft = typeof EMPTY_DRAFT;

// ─── TemplatesManager ─────────────────────────────────────────────────────────

export function TemplatesManager({
  templates,
  workspaceName,
}: {
  templates: EmailTemplateItem[];
  workspaceName: string;
}) {
  const t = useTranslations("features.emailTemplates.templatesManager");
  const tLabels = useTranslations("labels.emailTemplates");
  const typeLabel = (type: TemplateType) => t(`typeLabels.${type}`);
  const tSamples = useTranslations("labels.emailTemplates.samples");
  const previewValues = {
    candidate_first_name: "Ava",
    candidate_last_name: "Thompson",
    candidate_full_name: "Ava Thompson",
    job_title: tSamples("jobTitle"),
    stage_name: tSamples("stageName"),
    interview_date: tSamples("interviewDate"),
    interview_time: tSamples("interviewTime"),
    interview_location: PREVIEW_URLS.interview_location,
    offer_salary: tSamples("offerSalary"),
    offer_expiry: tSamples("offerExpiry"),
    offer_url: PREVIEW_URLS.offer_url,
    company_name: workspaceName,
    portal_link: PREVIEW_URLS.portal_link,
    sender_name: tSamples("senderName"),
  };
  const router = useRouter();
  const confirm = useConfirm();
  const [isPending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<EmailTemplateItem | null>(null);
  const [search, setSearch] = useState("");
  const [filterType, setFilterType] = useState<TemplateType | "all">("all");
  const [tab, setTab] = useState<"edit" | "preview">("edit");
  const [showStarters, setShowStarters] = useState(false);
  const [editorKey] = useState(0);

  const [name, setName] = useState(EMPTY_DRAFT.name);
  const [type, setType] = useState<TemplateType>(EMPTY_DRAFT.type);
  const [subject, setSubject] = useState(EMPTY_DRAFT.subject);
  const [body, setBody] = useState(EMPTY_DRAFT.body);
  const [initialDraft] = useState<TemplateDraft>(EMPTY_DRAFT);

  // Ref handle exposed by RichTextEditor , lets us insert at cursor
  const editorRef = useRef<{ insertText: (text: string) => void } | null>(null);

  const isDirty =
    name.trim() !== initialDraft.name ||
    type !== initialDraft.type ||
    subject.trim() !== initialDraft.subject ||
    body !== initialDraft.body;

  const filteredTemplates = templates.filter((t) => {
    const matchesSearch = t.name.toLowerCase().includes(search.toLowerCase());
    const matchesType = filterType === "all" || t.type === filterType;
    return matchesSearch && matchesType;
  });

  const unknownVariables = findUnknownVariables(`${subject}\n${body}`);

  function openNew(prefill?: typeof STARTER_TEMPLATES[number]) {
    void prefill;
    router.push("/dashboard/templates/new" as Route);
    setShowStarters(false);
  }

  function openEdit(template: EmailTemplateItem) {
    router.push(`/dashboard/templates/${template.id}` as Route);
  }

  function closeEditor() {
    setOpen(false);
    setEditing(null);
  }

  function save() {
    startTransition(async () => {
      const fields = { name, type, subject, body };
      const result = editing
        ? await updateEmailTemplate({ templateId: editing.id, ...fields })
        : await createEmailTemplate(fields);

      if (!result.success) {
        toast.error(result.error ?? t("saveFailed"));
        return;
      }
      toast.success(editing ? t("templateUpdated") : t("templateCreated"));
      closeEditor();
      router.refresh();
    });
  }

  async function remove(template: EmailTemplateItem) {
    if (
      !(await confirm({
        tone: "destructive",
        title: t("deleteTitle", { name: template.name }),
        description: t("deleteDescription"),
        confirmLabel: t("deleteConfirm"),
      }))
    )
      return;
    startTransition(async () => {
      const result = await deleteEmailTemplate({ templateId: template.id });
      if (!result.success) {
        toast.error(result.error ?? t("deleteFailed"));
        return;
      }
      toast.success(t("templateDeleted"));
      router.refresh();
    });
  }

  function toggleActive(template: EmailTemplateItem) {
    startTransition(async () => {
      const result = await setActiveEmailTemplate({
        templateId: template.id,
        active: !template.isActive,
      });
      if (!result.success) {
        toast.error(result.error ?? t("updateFailed"));
        return;
      }
      toast.success(
        template.isActive
          ? t("revertedNotice")
          : t("activatedNotice", { type: typeLabel(template.type).toLowerCase() }),
      );
      router.refresh();
    });
  }

  const typeOptions = TEMPLATE_TYPES;

  function renderStarter(starter: (typeof STARTER_TEMPLATES)[number]) {
    return (
      <button
        key={starter.key}
        type="button"
        onClick={() => openNew(starter)}
        className="group flex w-full items-center gap-3 rounded-[var(--radius-inner)] px-3 py-3 text-left transition-colors hover:bg-row-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
      >
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-body font-medium text-near-ink">{t(`starters.${starter.key}.name`)}</span>
            <Badge variant="secondary">{typeLabel(starter.type)}</Badge>
          </span>
          <span className="mt-0.5 block truncate text-small text-soft-ink">{t(`starters.${starter.key}.subject`)}</span>
        </span>
        <ChevronRightIcon className="size-4 shrink-0 text-faint-ink transition-transform group-hover:translate-x-0.5" />
      </button>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("pageTitle")}
        actions={
          <>
            {templates.length > 0 ? (
              <Button variant="outline" onClick={() => setShowStarters((visible) => !visible)}>
                {showStarters ? t("hideStarters") : t("useStarter")}
              </Button>
            ) : null}
            <Button onClick={() => openNew()}>
              <PlusIcon className="size-4" />
              {t("newTemplate")}
            </Button>
          </>
        }
      />

      <Callout tone="info">{t("automaticNotice")}</Callout>

      {templates.length === 0 || showStarters ? (
        <Card className="gap-2 p-4">
          <div className="flex items-center gap-3 rounded-[var(--radius-inner)] bg-lime-wash px-3 py-3">
            <IconTile icon={MailIcon} size="lg" />
            <div className="min-w-0">
              <p className="text-title font-semibold text-near-ink">{t("startersTitle")}</p>
              <p className="text-small text-soft-ink">
                {t.rich("startersHelp", {
                  variable: "{{candidate_first_name}}",
                  code: (chunks) => <code className="rounded bg-pure-snow px-1 py-0.5 text-caption">{chunks}</code>,
                })}
              </p>
            </div>
          </div>
          <div className="space-y-0.5">{STARTER_TEMPLATES.map(renderStarter)}</div>
        </Card>
      ) : null}

      {templates.length === 0 ? null : (
        <DataTableCard>
          <FilterBar>
            <SearchPill
              value={search}
              onChange={setSearch}
              placeholder={t("searchPlaceholder")}
              label={t("searchLabel")}
            />
            <FilterChip
              label={t("typeFilter")}
              value={filterType}
              onChange={(v) => setFilterType(v as TemplateType | "all")}
              options={["all", ...typeOptions]}
              labelMap={{ all: t("allTypes"), ...Object.fromEntries(typeOptions.map((type) => [type, typeLabel(type)])) }}
              allValue="all"
            />
          </FilterBar>
          <TotalLine total={filteredTemplates.length} noun={t("templateNoun")} pluralNoun={t("templatesNoun")} />
          {filteredTemplates.length === 0 ? (
            <EmptyState
              variant="filtered"
              icon={FileTextIcon}
              title={t("noMatchTitle")}
              description={t("noMatchDescription")}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className={dataTable}>
                <thead>
                  <tr>
                    <th className={dataTh}>{t("columns.name")}</th>
                    <th className={dataTh}>{t("columns.type")}</th>
                    <th className={cn(dataTh, columnPriority.lg)}>{t("columns.sending")}</th>
                    <th className={cn(dataTh, columnPriority.xl)}>{t("columns.languages")}</th>
                    <th className={cn(dataTh, columnPriority.md)}>{t("columns.updated")}</th>
                    <th className={cn(dataTh, "text-right")}>
                      <span className="sr-only">{t("columns.actions")}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTemplates.map((template) => (
                    <DataTableRow key={template.id} onActivate={() => openEdit(template)} className="h-16">
                      <td className={dataTd}>
                        <button
                          type="button"
                          disabled={isPending}
                          onClick={() => openEdit(template)}
                          className="block max-w-[28rem] truncate rounded-sm text-left font-medium text-near-ink hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                        >
                          {template.name}
                        </button>
                        <span className="block max-w-[28rem] truncate text-caption text-soft-ink">{template.subject}</span>
                      </td>
                      <td className={dataTd}>
                        <Badge variant="secondary">{typeLabel(template.type)}</Badge>
                      </td>
                      <td className={cn(dataTd, columnPriority.lg, "text-small")}>
                        {isAutomaticTemplateType(template.type) ? (
                          template.isActive ? (
                            <StatusPill tone={activeTone(true)}>{t("activeAutomatic")}</StatusPill>
                          ) : (
                            <span className="text-soft-ink">{t("automaticOff")}</span>
                          )
                        ) : (
                          <span className="text-soft-ink">{t("manualOnly")}</span>
                        )}
                      </td>
                      <td className={cn(dataTd, columnPriority.xl, "text-small tabular-nums text-soft-ink")}>
                        {template.variants.length > 0
                          ? t("languagesCount", { count: template.variants.length + 1 })
                          : t("defaultLanguageOnly")}
                      </td>
                      <td className={cn(dataTd, columnPriority.md, "whitespace-nowrap text-small text-soft-ink")}>
                        <RelativeTime value={template.updatedAt} />
                      </td>
                      <td className={cn(dataTd, "text-right")}>
                        <div className="flex items-center justify-end gap-1">
                          {ACTIVATABLE_TYPES.has(template.type) ? (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={isPending}
                              aria-label={
                                template.isActive
                                  ? t("stopUsingAria", { name: template.name })
                                  : t("useForAria", { name: template.name, type: typeLabel(template.type).toLowerCase() })
                              }
                              onClick={() => toggleActive(template)}
                            >
                              {template.isActive ? t("stopUsing") : t("useAutomatically")}
                            </Button>
                          ) : null}
                          <Button
                            size="icon"
                            variant="ghost"
                            className="size-8 text-soft-ink hover:text-danger-rust"
                            aria-label={t("deleteAria", { name: template.name })}
                            title={t("deleteAria", { name: template.name })}
                            disabled={isPending}
                            onClick={() => remove(template)}
                          >
                            <Trash2Icon className="size-4" />
                          </Button>
                        </div>
                      </td>
                    </DataTableRow>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </DataTableCard>
      )}

      {/* Editor sheet */}
      <Sheet
        open={open}
        mobilePresentation="side"
        onOpenChange={async (next) => {
          if (
            !next &&
            isDirty &&
            !(await confirm({
              tone: "warning",
              title: t("discardChangesTitle"),
              description: t("discardChangesDescription"),
              confirmLabel: t("discardChangesConfirm"),
              cancelLabel: t("keepEditing"),
            }))
          )
            return;
          if (!next) closeEditor();
          else setOpen(true);
        }}
      >
        <DrawerLayout
          title={editing ? t("editTitle") : t("newTitle")}
          description={t("sheetDescription")}
          className="inset-0 h-dvh max-h-none w-screen max-w-none rounded-none border-0 sm:max-w-none"
          footer={
            <>
              <SheetClose asChild>
                <Button variant="outline" disabled={isPending}>{t("cancel")}</Button>
              </SheetClose>
              <Button
                onClick={save}
                disabled={isPending || !name.trim() || !subject.trim() || !body.trim()}
              >
                {isPending ? t("saving") : t("save")}
              </Button>
            </>
          }
        >
          <div className="space-y-5">
            {/* Name + type row */}
            <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_14rem]">
              <div className="flex-1 space-y-2">
                <Label htmlFor="template-name">{t("nameLabel")}</Label>
                <Input
                  id="template-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t("namePlaceholder")}
                />
              </div>
              <div className="space-y-2">
                <Label>{t("typeLabel")}</Label>
                <Select value={type} onValueChange={(v) => setType(v as TemplateType)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectLabel>{t("automaticGroup")}</SelectLabel>
                      {SYSTEM_TEMPLATE_TYPES.map((t) => (
                        <SelectItem key={t} value={t}>{typeLabel(t)}</SelectItem>
                      ))}
                    </SelectGroup>
                    <SelectSeparator />
                    <SelectGroup>
                      <SelectLabel>{t("manualGroup")}</SelectLabel>
                      {MANUAL_TEMPLATE_TYPES.map((t) => (
                        <SelectItem key={t} value={t}>{typeLabel(t)}</SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <p className="text-xs leading-4 text-muted-foreground">{t(typeDescriptionKey(type))}</p>
              </div>
            </div>

            {/* Subject */}
            <div className="space-y-2">
              <Label htmlFor="template-subject">{t("subjectLabel")}</Label>
              <Input
                id="template-subject"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder={t("subjectPlaceholder")}
              />
            </div>

            {/* Body , edit / preview tabs */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>{t("bodyLabel")}</Label>
                <div className="flex rounded-full bg-soft-kraft p-0.5">
                  <button
                    type="button"
                    onClick={() => setTab("edit")}
                    className={cn(
                      "rounded-full px-2.5 py-0.5 text-xs font-medium transition",
                      tab === "edit" ? "bg-pure-snow text-near-ink" : "text-soft-ink hover:text-near-ink",
                    )}
                  >
                    {t("edit")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab("preview")}
                    className={cn(
                      "rounded-full px-2.5 py-0.5 text-xs font-medium transition",
                      tab === "preview" ? "bg-pure-snow text-near-ink" : "text-soft-ink hover:text-near-ink",
                    )}
                  >
                    {t("preview")}
                  </button>
                </div>
              </div>

              {tab === "edit" ? (
                <>
                  <RichTextEditor
                key={editorKey}
                    defaultValue={body}
                    onChange={setBody}
                    editorRef={editorRef}
                    placeholder={t("bodyPlaceholder")}
                    minHeight="min(56vh,42rem)"
                  />

                  {/* Variable pills grouped */}
                  <div className="space-y-2 pt-1">
                    {variableGroups(type).map(([group, vars]) => (
                      <div key={group}>
                        <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{tLabels(`groups.${group}`)}</p>
                        <div className="flex flex-wrap gap-1.5">
                          {vars.map((variable) => (
                            <button
                              key={variable.key}
                              type="button"
                              onClick={() => editorRef.current?.insertText(`{{${variable.key}}}`)}
                              className="cursor-pointer rounded-full bg-card-inset px-2.5 py-0.5 text-xs font-medium text-soft-ink transition hover:bg-row-wash hover:text-near-ink"
                              title={tLabels(`variables.${variable.labelKey}`)}
                            >
                              {`{{${variable.key}}}`}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>

                  {unknownVariables.length > 0 && (
                    <p className="text-xs text-warning-clay">
                      {t("unknownVariables", { count: unknownVariables.length, variables: unknownVariables.map((v) => `{{${v}}}`).join(", ") })}
                    </p>
                  )}
                </>
              ) : (
                /* Preview panel */
                <div className="rounded-[var(--radius-card)] bg-pure-snow p-5 shadow-[var(--shadow-card)]">
                  {subject.trim() && (
                    <p className="mb-4 border-b border-border/50 pb-3 text-[13px] font-semibold text-foreground">
                      {interpolateTemplate(subject, valuesForType(type, previewValues))}
                    </p>
                  )}
                  {body ? (
                    <div
                      className="prose prose-sm max-w-none text-[13px] leading-relaxed text-foreground/90 prose-p:my-2 prose-ul:my-2 prose-ol:my-2"
                      dangerouslySetInnerHTML={{
                        __html: DOMPurify.sanitize(
                          interpolateTemplate(body, valuesForType(type, previewValues)),
                          { ALLOWED_TAGS: ["p","br","strong","em","s","ul","ol","li","h1","h2","blockquote","a"], ALLOWED_ATTR: ["href"] },
                        ),
                      }}
                    />
                  ) : (
                    <p className="text-sm text-muted-foreground">{t("nothingToPreview")}</p>
                  )}
                </div>
              )}
            </div>
          </div>
        </DrawerLayout>
      </Sheet>
    </div>
  );
}
