"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { toast } from "@/lib/notification-island/toast";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RichTextEditor } from "@/components/ui/RichTextEditor";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supportedEmailLocales } from "@harly/config/email-locale";
import { cn } from "@/lib/utils";
import {
  createEmailTemplate,
  deleteEmailTemplateVariant,
  listEmailTemplateVersions,
  restoreEmailTemplateVersion,
  saveEmailTemplateVariant,
  sendTestEmailTemplate,
  updateEmailTemplate,
} from "@/features/email-templates/actions";
import {
  findUnavailableVariables,
  findUnknownVariables,
  interpolateTemplate,
  valuesForType,
  variablesForType,
} from "@/features/email-templates/interpolate";
import { buildSampleValues } from "@/features/email-templates/sample-values";
import {
  changedLanguages,
  saveTemplate,
  type TemplateSaveOutcome,
  type TemplateText,
} from "@/features/email-templates/save-template";
import {
  SYSTEM_TEMPLATE_TYPES,
  type EmailTemplateItem,
  type EmailTemplateVersionItem,
  type TemplateType,
} from "@/features/email-templates/shared";
import { useViewerTimeZone } from "@/lib/date-hydration";

const MANUAL: TemplateType[] = ["general", "screening"];
type TemplateVariable = ReturnType<typeof variablesForType>[number];
/** Header actions: a 44px touch target that wraps its label on a phone, the regular button from lg. */
const actionSize = "h-auto min-h-11 text-center whitespace-normal lg:h-9 lg:min-h-0 lg:whitespace-nowrap";

/** The variables a type fills, grouped for the reference panel. */
function groupVariables(type: TemplateType) {
  return Array.from(variablesForType(type).reduce((map, variable) => {
    if (!map.has(variable.group)) map.set(variable.group, []);
    map.get(variable.group)!.push(variable);
    return map;
  }, new Map<string, TemplateVariable[]>()));
}

function normalizeTemplateBody(value: string) {
  if (!value.trim() || /<\/?[a-z][\s\S]*>/i.test(value)) return value;
  return marked.parse(value, { async: false });
}

export function TemplateEditorPage({ template, workspaceName }: { template: EmailTemplateItem | null; workspaceName: string }) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("features.emailTemplates.templateEditorPage");
  const tLabels = useTranslations("labels.emailTemplates");
  const router = useRouter();
  const uiLocale = useLocale();
  const [pending, startTransition] = useTransition();
  const [name, setName] = useState(template?.name ?? "");
  const [type, setType] = useState<TemplateType>(template?.type ?? "general");
  const [subject, setSubject] = useState(template?.subject ?? "");
  const [body, setBody] = useState(() => normalizeTemplateBody(template?.body ?? ""));
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const editorRef = useRef<{ insertText: (text: string) => void } | null>(null);
  const unknown = findUnknownVariables(`${subject}\n${body}`);
  const unavailable = findUnavailableVariables(`${subject}\n${body}`, type);
  const tSamples = useTranslations("labels.emailTemplates.samples");
  // The preview shows exactly the variables this type fills: the rest arrive blank, as they would in the real email.
  const previewValues = valuesForType(type, buildSampleValues((key) => tSamples(key), workspaceName));

  // Other languages. `locale` is the language being edited (null: the template itself, the workspace default);
  // the text of every language not on screen is kept in `stash`.
  const [locale, setLocale] = useState<string | null>(null);
  const [variantLocales, setVariantLocales] = useState<string[]>(() => (template?.variants ?? []).map((variant) => variant.locale));
  const stash = useRef<Record<string, TemplateText>>(
    Object.fromEntries((template?.variants ?? []).map((variant) => [variant.locale, { subject: variant.subject, body: normalizeTemplateBody(variant.body) }])),
  );
  // What the server holds, so Save writes only what changed. Null until a new template is created.
  const stored = useRef<{ id: string; name: string; type: TemplateType; base: TemplateText; variants: Record<string, TemplateText> } | null>(
    template
      ? {
          id: template.id,
          name: template.name,
          type: template.type,
          base: { subject: template.subject, body: template.body },
          variants: Object.fromEntries(template.variants.map((variant) => [variant.locale, { subject: variant.subject, body: variant.body }])),
        }
      : null,
  );
  // Set when a save left something unsaved; the page stays open with every language's text.
  const [incomplete, setIncomplete] = useState<TemplateSaveOutcome | null>(null);
  const [editorVersion, setEditorVersion] = useState(0);
  const languageName = (code: string) => new Intl.DisplayNames([uiLocale], { type: "language" }).of(code) ?? code;
  const versionName = (code: string | null) => (code === null ? t("defaultLanguage") : languageName(code));

  function switchLanguage(next: string | null) {
    if (next === locale) return;
    stash.current[locale ?? "default"] = { subject, body };
    const target = stash.current[next ?? "default"];
    // A new language starts from the default text, ready to translate.
    setSubject(target?.subject ?? stash.current.default?.subject ?? subject);
    setBody(target?.body ?? stash.current.default?.body ?? body);
    setLocale(next);
    setEditorVersion((version) => version + 1);
  }

  function addLanguage(code: string) {
    if (!variantLocales.includes(code)) setVariantLocales((current) => [...current, code]);
    switchLanguage(code);
  }

  /** One save for the template and every language that changed, whichever one is on screen. */
  function save() {
    stash.current[locale ?? "default"] = { subject, body };
    const texts = { ...stash.current };
    const base = texts.default ?? { subject, body };
    const before = stored.current;
    const baseChanged =
      !before ||
      before.name !== name ||
      before.type !== type ||
      before.base.subject !== base.subject ||
      before.base.body !== base.body;
    // Another type fills other variables, so every language is checked against it again.
    const unchangedVariants = before && before.type === type ? before.variants : {};
    startTransition(async () => {
      const outcome = await saveTemplate(
        {
          templateId: before?.id ?? null,
          name,
          type,
          base: baseChanged ? base : null,
          variants: changedLanguages(variantLocales, texts, unchangedVariants),
        },
        { create: createEmailTemplate, update: updateEmailTemplate, saveVariant: saveEmailTemplateVariant },
        t("saveFailed"),
      );

      // Remember what did save, so the next attempt does not create or write it twice.
      if (outcome.templateId) {
        const variants = { ...before?.variants };
        for (const code of outcome.saved) if (code !== null) variants[code] = texts[code]!;
        stored.current =
          before && !outcome.saved.includes(null)
            ? { ...before, variants }
            : { id: outcome.templateId, name, type, base, variants };
      }

      if (outcome.failed.length > 0 || outcome.skipped.length > 0) {
        setIncomplete(outcome);
        toast.error(t("saveIncomplete"));
        return;
      }
      setIncomplete(null);
      toast.success(template ? t("templateUpdated") : t("templateCreated"));
      router.push("/dashboard/templates");
      router.refresh();
    });
  }

  function removeLanguage() {
    if (!locale) return;
    const removed = locale;
    startTransition(async () => {
      // A language that was never saved has nothing to delete on the server.
      if (stored.current?.variants[removed]) {
        const result = await deleteEmailTemplateVariant({ templateId: stored.current.id, locale: removed });
        if (!result.success) {
          toast.error(result.error ?? t("saveFailed"));
          return;
        }
        delete stored.current.variants[removed];
      }
      delete stash.current[removed];
      setIncomplete(null);
      setVariantLocales((current) => current.filter((code) => code !== removed));
      setLocale(null);
      setSubject(stash.current.default?.subject ?? "");
      setBody(stash.current.default?.body ?? "");
      setEditorVersion((version) => version + 1);
      toast.success(t("languageRemoved", { language: languageName(removed) }));
      router.refresh();
    });
  }

  function sendTest() {
    startTransition(async () => {
      const result = await sendTestEmailTemplate({ type, subject, body, locale });
      if (result.success) toast.success(t("testSent"));
      else toast.error(result.error ?? t("testFailed"));
    });
  }

  // History: earlier saved states of this template, loaded when the panel opens.
  const [historyOpen, setHistoryOpen] = useState(false);
  const [versions, setVersions] = useState<EmailTemplateVersionItem[] | null>(null);

  function toggleHistory() {
    if (!template) return;
    const next = !historyOpen;
    setHistoryOpen(next);
    if (next) {
      startTransition(async () => {
        const result = await listEmailTemplateVersions({ templateId: template.id });
        if (result.success) setVersions(result.versions);
        else toast.error(result.error);
      });
    }
  }

  function restore(version: EmailTemplateVersionItem) {
    if (!template) return;
    startTransition(async () => {
      const result = await restoreEmailTemplateVersion({ templateId: template.id, versionId: version.id });
      if (!result.success) {
        toast.error(result.error ?? t("saveFailed"));
        return;
      }
      toast.success(t("versionRestored"));
      router.refresh();
      router.push("/dashboard/templates");
    });
  }

  const addableLocales = supportedEmailLocales.filter((code) => !variantLocales.includes(code));

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-warm-paper">
      <header className="shrink-0 bg-pure-snow shadow-[var(--shadow-card)]">
        {/* Below lg the actions take their own rows: translated labels do not fit beside the title. */}
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1 px-4 py-2 sm:px-6 lg:h-16 lg:grid-cols-[1fr_auto_1fr] lg:gap-4 lg:py-0">
          <Link href="/dashboard/templates" className="inline-flex min-h-11 w-fit items-center text-sm font-medium text-soft-ink transition-colors hover:text-near-ink lg:block lg:min-h-0">{t("backToTemplates")}</Link>
          <h1 className="justify-self-end text-right font-display text-base lg:justify-self-auto lg:text-left">{template ? t("editTitle") : t("newTitle")}</h1>
          <div className="col-span-2 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:justify-end lg:col-span-1 lg:flex-nowrap lg:justify-self-end [&>*:last-child:nth-child(odd)]:col-span-2">
            <Link href="/dashboard/templates" className={cn("inline-flex items-center justify-center rounded-[var(--radius-btn)] px-3 text-sm font-medium text-soft-ink transition hover:bg-soft-kraft hover:text-near-ink", actionSize)}>{t("discard")}</Link>
            {template ? <Button variant="outline" className={actionSize} onClick={toggleHistory} disabled={pending}>{t("history")}</Button> : null}
            <Button variant="outline" className={actionSize} onClick={sendTest} disabled={pending || !subject.trim() || !body.trim()}>{t("sendTest")}</Button>
            <Button className={actionSize} onClick={save} disabled={pending || !name.trim() || !subject.trim() || !body.trim()}>{pending ? t("saving") : t("save")}</Button>
          </div>
        </div>
      </header>

      <main className="grid min-h-0 flex-1 overflow-y-auto lg:grid-cols-[minmax(0,1fr)_minmax(30rem,0.8fr)] lg:overflow-hidden">
        <section className="min-w-0 space-y-7 px-4 py-8 sm:px-6 lg:overflow-y-auto lg:px-10 xl:px-14">
          <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_13rem]">
            <div className="space-y-2"><Label htmlFor="template-name">{t("nameLabel")}</Label><Input id="template-name" value={name} onChange={(event) => setName(event.target.value)} placeholder={t("namePlaceholder")} /></div>
            <div className="space-y-2"><Label>{t("typeLabel")}</Label><Select value={type} onValueChange={(value) => setType(value as TemplateType)}><SelectTrigger aria-label={t("typeLabel")} className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectGroup><SelectLabel>{t("automaticGroup")}</SelectLabel>{SYSTEM_TEMPLATE_TYPES.map((value) => <SelectItem key={value} value={value}>{t(`typeLabels.${value}`)}</SelectItem>)}</SelectGroup><SelectSeparator /><SelectGroup><SelectLabel>{t("manualGroup")}</SelectLabel>{MANUAL.map((value) => <SelectItem key={value} value={value}>{t(`typeLabels.${value}`)}</SelectItem>)}</SelectGroup></SelectContent></Select></div>
          </div>
          {incomplete ? (
            <div role="alert" className="space-y-1.5 rounded-[var(--radius-card)] bg-pure-snow p-4 text-sm shadow-[var(--shadow-card)]">
              <p className="font-medium text-warning-clay">{t("saveIncomplete")}</p>
              <ul className="space-y-1 text-soft-ink">
                {incomplete.failed.map(({ locale: code, error }) => <li key={code ?? "default"}>{t("saveIncompleteFailed", { language: versionName(code), error })}</li>)}
                {incomplete.skipped.map((code) => <li key={code}>{t("saveIncompleteSkipped", { language: versionName(code) })}</li>)}
                {incomplete.saved.length > 0 ? <li>{t("saveIncompleteSaved", { languages: new Intl.ListFormat(uiLocale, { type: "conjunction" }).format(incomplete.saved.map(versionName)) })}</li> : null}
              </ul>
            </div>
          ) : null}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Label>{t("languageLabel")}</Label>
              <button type="button" onClick={() => switchLanguage(null)} className={locale === null ? "rounded-full bg-near-ink px-3 py-1 text-xs font-medium text-pure-snow" : "rounded-full bg-soft-kraft px-3 py-1 text-xs font-medium text-soft-ink hover:text-near-ink"}>{t("defaultLanguage")}</button>
              {variantLocales.map((code) => <button key={code} type="button" onClick={() => switchLanguage(code)} className={locale === code ? "rounded-full bg-near-ink px-3 py-1 text-xs font-medium text-pure-snow" : "rounded-full bg-soft-kraft px-3 py-1 text-xs font-medium text-soft-ink hover:text-near-ink"}>{languageName(code)}</button>)}
              {addableLocales.length > 0 ? (
                <Select value="" onValueChange={addLanguage}>
                  <SelectTrigger size="sm" className="w-44" aria-label={t("addLanguage")}><SelectValue placeholder={t("addLanguage")} /></SelectTrigger>
                  <SelectContent>{addableLocales.map((code) => <SelectItem key={code} value={code}>{languageName(code)}</SelectItem>)}</SelectContent>
                </Select>
              ) : null}
              {locale ? <Button variant="ghost" size="sm" onClick={removeLanguage} disabled={pending}>{t("removeLanguage")}</Button> : null}
            </div>
            <p className="text-xs text-soft-ink">{locale ? t("languageHelpVariant", { language: languageName(locale) }) : t("languageHelpDefault")}</p>
          </div>
          <div className="space-y-2"><Label htmlFor="template-subject">{t("subjectLabel")}</Label><Input id="template-subject" value={subject} onChange={(event) => setSubject(event.target.value)} placeholder={t("subjectPlaceholder")} /></div>
          <div className="space-y-2"><div className="flex items-start justify-between gap-4"><div><Label>{t("messageLabel")}</Label><p className="mt-1 text-xs text-soft-ink">{t("messageHelp")}</p></div><div className="flex shrink-0 rounded-full bg-soft-kraft p-0.5"><button type="button" onClick={() => setMode("edit")} className={mode === "edit" ? "rounded-full bg-pure-snow px-3 py-1.5 text-xs font-medium text-near-ink" : "rounded-full px-3 py-1.5 text-xs font-medium text-soft-ink hover:text-near-ink"}>{t("edit")}</button><button type="button" onClick={() => setMode("preview")} className={mode === "preview" ? "rounded-full bg-pure-snow px-3 py-1.5 text-xs font-medium text-near-ink" : "rounded-full px-3 py-1.5 text-xs font-medium text-soft-ink hover:text-near-ink"}>{t("preview")}</button></div></div>{mode === "edit" ? <RichTextEditor label={t("messageLabel")} key={`${template?.id ?? "new"}-${editorVersion}`} defaultValue={body} onChange={setBody} editorRef={editorRef} placeholder={t("bodyPlaceholder")} minHeight="34rem" /> : <div className="min-h-[34rem] rounded-[var(--radius-card)] bg-pure-snow p-8 shadow-[var(--shadow-card)] sm:p-10"><p className="border-b border-hairline pb-5 text-lg font-semibold">{interpolateTemplate(subject || t("previewSubjectFallback"), previewValues)}</p><div className="prose prose-sm mt-6 max-w-none text-sm leading-relaxed dark:prose-invert" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(interpolateTemplate(body || `<p>${t("startWriting")}</p>`, previewValues), { ALLOWED_TAGS: ["p", "br", "strong", "em", "s", "ul", "ol", "li", "h1", "h2", "h3", "blockquote", "a"], ALLOWED_ATTR: ["href"] }) }} /></div>}</div>
          {unknown.length > 0 ? <p className="text-xs text-warning-clay">{t("unknownVariables", { count: unknown.length, variables: unknown.map((value) => `{{${value}}}`).join(", ") })}</p> : null}
          {unavailable.length > 0 ? <p role="alert" className="text-xs text-warning-clay">{t("unavailableVariables", { count: unavailable.length, variables: unavailable.map((value) => `{{${value}}}`).join(", ") })}</p> : null}
        </section>

        <aside className="border-t border-hairline bg-card-inset px-4 py-8 sm:px-6 lg:overflow-y-auto lg:border-l lg:border-t-0 lg:px-8 xl:px-10">
          <section><h2 className="text-sm font-semibold">{t("variablesTitle")}</h2><p className="mt-1 text-xs leading-5 text-soft-ink">{t("variablesHelp")}</p><div className="mt-6 space-y-5">{groupVariables(type).map(([group, variables]) => <div key={group}><p className="mb-2 text-xs font-medium text-soft-ink">{tLabels(`groups.${group}`)}</p><div className="flex flex-wrap gap-1.5">{variables.map((variable) => <button key={variable.key} type="button" onClick={() => { setMode("edit"); editorRef.current?.insertText(`{{${variable.key}}}`); }} className="rounded-full bg-pure-snow px-2.5 py-1.5 text-xs font-medium text-near-ink shadow-[var(--shadow-card)] transition hover:bg-row-wash">{`{{${variable.key}}}`}</button>)}</div></div>)}</div></section>
          {historyOpen ? (
            <section className="mt-8" aria-label={t("historyTitle")}>
              <h2 className="text-sm font-semibold">{t("historyTitle")}</h2>
              <p className="mt-1 text-xs leading-5 text-soft-ink">{t("historyHelp")}</p>
              {versions === null ? <p className="mt-4 text-xs text-soft-ink">{t("historyLoading")}</p> : versions.length === 0 ? <p className="mt-4 text-xs text-soft-ink">{t("historyEmpty")}</p> : (
                <ul className="mt-4 space-y-3">
                  {versions.map((version) => (
                    <li key={version.id} className="rounded-[var(--radius-card)] bg-pure-snow p-3 shadow-[var(--shadow-card)]">
                      <p className="text-xs text-soft-ink">{new Intl.DateTimeFormat(uiLocale, { timeZone: viewerZone, dateStyle: "medium", timeStyle: "short" }).format(new Date(version.savedAt))}{version.savedByName ? ` · ${version.savedByName}` : ""}{version.locale ? ` · ${languageName(version.locale)}` : ""}</p>
                      <p className="mt-1 truncate text-sm font-medium">{version.subject}</p>
                      <Button className="mt-2" size="sm" variant="outline" onClick={() => restore(version)} disabled={pending}>{t("restore")}</Button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : null}
        </aside>
      </main>
    </div>
  );
}
