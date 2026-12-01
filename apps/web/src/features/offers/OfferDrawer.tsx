"use client";

import { useEffect, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Search } from "lucide-react";
import { toast } from "@/lib/notification-island/toast";

import {
  createOffer,
  getOfferFormDefaults,
  updateOffer,
  type OfferFormDefaults,
} from "@/features/offers/actions";
import {
  calendarDayInTimeZone,
  endOfDayInTimeZone,
  startDayOf,
  startOfWorkDay,
} from "@/features/offers/dates";
import type { CandidateOfferItem } from "@/features/offers/shared";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Sheet, SheetClose, SheetContent } from "@/components/ui/sheet";
import { SubjectRow } from "@/components/ui/subject-row";
import { Textarea } from "@/components/ui/textarea";

const CURRENCIES = ["USD", "EUR", "GBP", "CLP", "MXN", "ARS", "BRL", "CAD", "AUD", "JPY"];
const DEFAULT_TEMPLATE = "__default__";
const NO_PREVIOUS = "__none__";

export function OfferDrawer({
  open,
  onOpenChange,
  applications,
  offer,
  reissueFrom,
  documents,
  subject,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  applications: Array<{ id: string; jobTitle: string }>;
  /** When set, the drawer edits this draft offer instead of creating one. */
  offer: CandidateOfferItem | null;
  /** A closed offer to start a replacement from (terms copied, dates left to set). */
  reissueFrom?: CandidateOfferItem | null;
  documents: Array<{ id: string; name: string; mimeType: string }>;
  /** Who the offer is for, shown at the top (the job follows the selected application). */
  subject?: { name: string; avatarUrl?: string | null; stageName?: string | null };
}) {
  const t = useTranslations("features.offers.offerDrawer");
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [applicationId, setApplicationId] = useState(applications[0]?.id ?? "");
  const [title, setTitle] = useState("");
  const [salary, setSalary] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [period, setPeriod] = useState<"annual" | "monthly">("annual");
  const [equity, setEquity] = useState("");
  const [startDate, setStartDate] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [notes, setNotes] = useState("");
  const [documentIds, setDocumentIds] = useState<string[]>([]);
  const [documentQuery, setDocumentQuery] = useState("");
  const [defaults, setDefaults] = useState<OfferFormDefaults | null>(null);
  const [letterTemplateId, setLetterTemplateId] = useState(DEFAULT_TEMPLATE);
  const [supersedesId, setSupersedesId] = useState(NO_PREVIOUS);
  const timeZone = defaults?.timeZone ?? "UTC";

  // Hydrate fields when switching into edit mode (or reset for create). Done as
  // a render-time sync keyed on the drawer target , the React-recommended
  // "adjust state when a prop changes" pattern, no effect/cascading render.
  const syncKey = open ? (offer?.id ?? `__new__:${reissueFrom?.id ?? ""}:${applicationId}`) : "__closed__";
  const [syncedKey, setSyncedKey] = useState<string | null>(null);
  if (syncKey !== syncedKey) {
    const switchingApplication =
      open && !offer && !reissueFrom && syncedKey?.startsWith("__new__:") === true;
    setSyncedKey(syncKey);
    setDefaults(null);
    if (open) {
      if (!switchingApplication) {
        const source = offer ?? reissueFrom ?? null;
        setApplicationId(source?.applicationId ?? applications[0]?.id ?? "");
        setTitle(source?.title ?? "");
        setSalary(source?.salaryAmount?.toString() ?? "");
        setCurrency(source?.currency ?? "USD");
        setPeriod(source?.salaryPeriod ?? "annual");
        setEquity(source?.equity ?? "");
        setStartDate(offer?.startDate ? startDayOf(new Date(offer.startDate)) : "");
        setExpiresAt("");
        setNotes(source?.notes ?? "");
        setDocumentIds([]);
        setDocumentQuery("");
        setLetterTemplateId(source?.letterTemplateId ?? DEFAULT_TEMPLATE);
        setSupersedesId(!offer && reissueFrom ? reissueFrom.id : NO_PREVIOUS);
      }
    }
  }

  // Load the job's defaults (time zone, title, pay) for the drawer target. A
  // server action updates router state, so it must run after render, not in the
  // render-time sync above.
  const defaultsTarget = open
    ? (offer?.applicationId ?? reissueFrom?.applicationId ?? applicationId ?? applications[0]?.id ?? "")
    : "";
  const editingExpiresAt = offer ? (offer.expiresAt ?? "") : null;
  useEffect(() => {
    if (!defaultsTarget) return;
    let cancelled = false;
    void getOfferFormDefaults(defaultsTarget).then((loaded) => {
      if (cancelled) return;
      setDefaults(loaded);
      if (!loaded) return;
      if (editingExpiresAt !== null) {
        setExpiresAt(
          editingExpiresAt ? calendarDayInTimeZone(new Date(editingExpiresAt), loaded.timeZone) : "",
        );
        return;
      }
      // Start a new offer from what the job already says.
      setTitle((current) => current || loaded.title);
      if (loaded.salaryAmount !== null) {
        setSalary((current) => current || String(loaded.salaryAmount));
        if (loaded.currency) setCurrency(loaded.currency);
        if (loaded.salaryPeriod) setPeriod(loaded.salaryPeriod);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [defaultsTarget, editingExpiresAt, syncKey]);

  function submit() {
    if (!title.trim()) {
      toast.error(t("roleTitleRequired"));
      return;
    }
    const salaryAmount = salary.trim() ? Number(salary) : null;
    if (salaryAmount !== null && (!Number.isInteger(salaryAmount) || salaryAmount <= 0)) {
      toast.error(t("salaryInvalid"));
      return;
    }

    const fields = {
      title: title.trim(),
      salaryAmount,
      currency: salaryAmount !== null ? currency : null,
      salaryPeriod: salaryAmount !== null ? period : null,
      equity: equity.trim() || null,
      startDate: startDate ? (startOfWorkDay(startDate)?.toISOString() ?? null) : null,
      // The respond-by day ends at midnight in the workspace timezone.
      expiresAt: expiresAt ? (endOfDayInTimeZone(expiresAt, timeZone)?.toISOString() ?? null) : null,
      notes: notes.trim() || null,
      letterTemplateId: letterTemplateId === DEFAULT_TEMPLATE ? null : letterTemplateId,
    };

    startTransition(async () => {
      const result = offer
        ? await updateOffer({ offerId: offer.id, ...fields })
        : await createOffer({
            applicationId,
            ...fields,
            documentIds,
            supersedesOfferId: supersedesId === NO_PREVIOUS ? null : supersedesId,
          });

      if (!result.success) {
        toast.error(result.error ?? t("saveFailed"));
        return;
      }
      toast.success(offer ? t("updated") : t("drafted"));
      onOpenChange(false);
      router.refresh();
    });
  }

  const matchingDocuments = documents.filter((document) =>
    document.name.toLowerCase().includes(documentQuery.trim().toLowerCase()),
  );

  const subjectApplication =
    applications.find((application) => application.id === applicationId) ?? null;
  const subjectJobTitle = offer?.jobTitle ?? subjectApplication?.jobTitle ?? null;

  return (
    <Sheet open={open} onOpenChange={onOpenChange} mobilePresentation="bottom-on-mobile">
      <SheetContent
        size="wide"
        title={offer ? t("editTitle") : t("newTitle")}
        description={offer ? t("editDescription") : t("newDescription")}
        footer={
          <>
            <SheetClose asChild>
              <Button variant="outline" disabled={isPending}>
                {t("cancel")}
              </Button>
            </SheetClose>
            <Button onClick={submit} disabled={isPending}>
              {isPending ? t("saving") : offer ? t("saveChanges") : t("createDraft")}
            </Button>
          </>
        }
      >
        <div className="space-y-6">
          {subject ? (
            <SubjectRow
              name={subject.name}
              avatarUrl={subject.avatarUrl}
              jobTitle={subjectJobTitle}
              stageName={subject.stageName}
            />
          ) : null}

          {!offer && applications.length > 1 ? (
            <div className="space-y-2">
              <Label>{t("application")}</Label>
              <Select
                value={applicationId}
                onValueChange={(value) => {
                  setApplicationId(value);
                  setSupersedesId(NO_PREVIOUS);
                }}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {applications.map((application) => (
                    <SelectItem key={application.id} value={application.id}>
                      {application.jobTitle}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          <FormSection title={t("sectionTerms")}>
            <div className="space-y-2">
              <Label htmlFor="offer-title">{t("roleTitle")}</Label>
              <Input
                id="offer-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t("rolePlaceholder")}
              />
            </div>

            <div className="grid grid-cols-[minmax(0,1fr)_6rem_8rem] gap-3 max-sm:grid-cols-2 max-sm:[&>:first-child]:col-span-2">
              <div className="space-y-2">
                <Label htmlFor="offer-salary">{t("salary")}</Label>
                <Input
                  id="offer-salary"
                  inputMode="numeric"
                  value={salary}
                  onChange={(e) => setSalary(e.target.value.replace(/[^0-9]/g, ""))}
                  placeholder="120000"
                  aria-describedby={defaults?.salaryRange ? "offer-salary-range" : undefined}
                />
              </div>
              <div className="space-y-2">
                <Label>{t("currency")}</Label>
                <Select value={currency} onValueChange={setCurrency}>
                  <SelectTrigger className="w-full" aria-label={t("currency")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(CURRENCIES.includes(currency) ? CURRENCIES : [currency, ...CURRENCIES]).map((code) => (
                      <SelectItem key={code} value={code}>
                        {code}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>{t("period")}</Label>
                <Select
                  value={period}
                  onValueChange={(v) => setPeriod(v as "annual" | "monthly")}
                >
                  <SelectTrigger className="w-full" aria-label={t("period")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="annual">{t("annual")}</SelectItem>
                    <SelectItem value="monthly">{t("monthly")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            {defaults?.salaryRange ? (
              <p id="offer-salary-range" className="-mt-2 text-caption text-soft-ink">
                {t("salaryRangeHint", {
                  range: [defaults.salaryRange.min, defaults.salaryRange.max]
                    .filter((value) => value !== null)
                    .map((value) => new Intl.NumberFormat().format(value as number))
                    .join(" – "),
                })}
              </p>
            ) : null}

            <div className="space-y-2">
              <Label htmlFor="offer-equity">{t("equity")}</Label>
              <Input
                id="offer-equity"
                value={equity}
                onChange={(e) => setEquity(e.target.value)}
                placeholder={t("equityPlaceholder")}
              />
            </div>
          </FormSection>

          <FormSection title={t("sectionDates")}>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="offer-start">{t("startDate")}</Label>
                <DatePicker id="offer-start" value={startDate} onChange={setStartDate} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="offer-expires">{t("offerExpires")}</Label>
                <DatePicker
                  id="offer-expires"
                  value={expiresAt}
                  max={startDate || undefined}
                  onChange={setExpiresAt}
                  aria-describedby="offer-expires-help"
                />
              </div>
            </div>
            <p id="offer-expires-help" className="-mt-2 text-caption text-soft-ink">
              {t("respondByHelp", { timeZone })}
            </p>
          </FormSection>

          {(defaults && defaults.templates.length > 0) ||
          (!offer && documents.length > 0) ||
          (!offer && defaults && defaults.supersedable.length > 0) ? (
            <FormSection title={t("sectionLetter")}>
              {defaults && defaults.templates.length > 0 ? (
                <div className="space-y-2">
                  <Label>{t("letterTemplate")}</Label>
                  <Select value={letterTemplateId} onValueChange={setLetterTemplateId}>
                    <SelectTrigger className="w-full" aria-label={t("letterTemplate")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={DEFAULT_TEMPLATE}>{t("defaultLetter")}</SelectItem>
                      {defaults.templates.map((template) => (
                        <SelectItem key={template.id} value={template.id}>
                          {template.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-caption text-soft-ink">{t("letterTemplateHelp")}</p>
                </div>
              ) : null}

              {!offer && documents.length > 0 ? (
                <div className="space-y-2">
                  <Label>{t("attachDocuments")}</Label>
                  <div className="relative">
                    <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-soft-ink" />
                    <Input
                      value={documentQuery}
                      onChange={(event) => setDocumentQuery(event.target.value)}
                      placeholder={t("searchDocuments")}
                      className="pl-9"
                      aria-label={t("searchDocumentsLabel")}
                    />
                  </div>
                  <div className="max-h-48 divide-y divide-hairline overflow-y-auto rounded-[var(--radius-inner)] border border-hairline">
                    {matchingDocuments.length === 0 ? (
                      <p className="px-3 py-4 text-caption text-soft-ink">{t("noMatchingDocuments")}</p>
                    ) : (
                      matchingDocuments.map((document) => {
                        const checked = documentIds.includes(document.id);
                        return (
                          <label
                            key={document.id}
                            className="flex cursor-pointer items-center gap-3 px-3 py-2 text-body hover:bg-row-wash/60"
                          >
                            <Checkbox
                              checked={checked}
                              onCheckedChange={() =>
                                setDocumentIds((current) =>
                                  checked
                                    ? current.filter((id) => id !== document.id)
                                    : [...current, document.id],
                                )
                              }
                            />
                            <span className="min-w-0 flex-1 truncate">{document.name}</span>
                            <span className="text-caption text-soft-ink">
                              {document.mimeType === "application/pdf" ? t("pdf") : t("file")}
                            </span>
                          </label>
                        );
                      })
                    )}
                  </div>
                  <p className="text-caption text-soft-ink">{t("attachHelp")}</p>
                </div>
              ) : null}

              {!offer && defaults && defaults.supersedable.length > 0 ? (
                <div className="space-y-2">
                  <Label>{t("supersedes")}</Label>
                  <Select value={supersedesId} onValueChange={setSupersedesId}>
                    <SelectTrigger className="w-full" aria-label={t("supersedes")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_PREVIOUS}>{t("supersedesNone")}</SelectItem>
                      {defaults.supersedable.map((previous) => (
                        <SelectItem key={previous.id} value={previous.id}>
                          {t("supersedesOption", { title: previous.title, status: previous.status })}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
            </FormSection>
          ) : null}

          <div className="space-y-2">
            <Label htmlFor="offer-notes">{t("notes")}</Label>
            <Textarea
              id="offer-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t("notesPlaceholder")}
              className="min-h-24"
            />
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** A titled group of fields inside the sheet (terms, dates, letter). */
function FormSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-4 border-t border-hairline pt-5 first:border-t-0 first:pt-0">
      <h3 className="text-title font-semibold text-near-ink">{title}</h3>
      {children}
    </section>
  );
}
