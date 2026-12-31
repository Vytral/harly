"use client";

import { useMemo, useState, useTransition } from "react";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "@/lib/notification-island/toast";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";

import { MAX_JOB_QUESTIONS, type JobApplicationQuestion, type JobQuestionType } from "./config";
import { SCREENING_TEMPLATES, screeningTemplateQuestion, type ScreeningTemplate } from "./screening-templates";
import { generateScreeningQuestionsAction } from "./actions";
import { getJobActionErrorKey } from "./action-errors";
import { AiButton } from "@/components/ui/AiButton";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldBox, fieldBoxControlClassName, fieldBoxSelectTriggerClassName } from "@/components/ui/field-box";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

type SuggestedQuestion = {
  label: string;
  type: "text" | "textarea";
  placeholder: string;
};

type JobQuestionBuilderProps = {
  initialQuestions: JobApplicationQuestion[];
  aiContext?: {
    title: string;
    description: string;
    keywords: string[];
  };
};

function createQuestion(index: number): JobApplicationQuestion {
  return {
    id: `question-${index + 1}`,
    label: "",
    type: "text",
    required: false,
    placeholder: "",
  };
}

function optionsToText(options: readonly string[] | undefined) {
  return options?.join("\n") ?? "";
}

function textToOptions(value: string) {
  return value
    .split("\n")
    .map((option) => option.trim())
    .filter(Boolean);
}

function descriptionsToText(descriptions: readonly string[] | undefined) {
  return descriptions?.join("\n") ?? "";
}

function textToDescriptions(value: string) {
  return value.split("\n").map((description) => description.trim());
}

export function JobQuestionBuilder({ initialQuestions, aiContext }: JobQuestionBuilderProps) {
  const t = useTranslations("jobs.questions");
  const tErrors = useTranslations("jobs.errors");
  const questionTypes: Array<{ value: JobQuestionType; label: string }> = [
    { value: "text", label: t("typeShortText") },
    { value: "textarea", label: t("typeLongText") },
    { value: "url", label: t("typeUrl") },
    { value: "select", label: t("typeSelect") },
    { value: "info", label: t("typeInfo") },
    { value: "consent", label: t("typeConsent") },
  ];
  const tTemplates = useTranslations("jobs.questions.templates");
  const locale = useLocale();
  const router = useRouter();
  const [questions, setQuestions] = useState<JobApplicationQuestion[]>(initialQuestions);
  const [suggestions, setSuggestions] = useState<SuggestedQuestion[]>([]);
  const [isGenerating, startGenerate] = useTransition();
  const hiddenValue = useMemo(() => JSON.stringify(questions), [questions]);

  function updateQuestion(index: number, nextQuestion: Partial<JobApplicationQuestion>) {
    setQuestions((current) =>
      current.map((question, questionIndex) =>
        questionIndex === index ? { ...question, ...nextQuestion } : question,
      ),
    );
  }

  function removeQuestion(index: number) {
    setQuestions((current) =>
      current.filter((_, questionIndex) => questionIndex !== index),
    );
  }

  function addSuggestion(suggestion: SuggestedQuestion) {
    setQuestions((current) => [
      ...current,
      {
        id: `ai-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        label: suggestion.label,
        type: suggestion.type,
        required: false,
        placeholder: suggestion.placeholder,
      },
    ]);
    setSuggestions((current) => current.filter((s) => s.label !== suggestion.label));
  }

  function addAllSuggestions() {
    const toAdd = suggestions.filter(
      (s) => !questions.some((q) => q.label === s.label),
    );
    setQuestions((current) => [
      ...current,
      ...toAdd.map((s) => ({
        id: `ai-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        label: s.label,
        type: s.type,
        required: false,
        placeholder: s.placeholder,
      })),
    ]);
    setSuggestions([]);
  }

  /** One-click common screening question, using the job's country and location as typed so far. */
  function addTemplate(template: ScreeningTemplate, form: HTMLFormElement | null) {
    const read = (name: string) => {
      const field = form?.elements.namedItem(name);
      return field instanceof HTMLInputElement ? field.value.trim() : "";
    };
    const question = screeningTemplateQuestion(template, {
      t: tTemplates,
      locale,
      countryCode: read("jobLocationCountry"),
      location: read("location"),
    });
    setQuestions((current) =>
      current.some((existing) => existing.id === question.id) || current.length >= MAX_JOB_QUESTIONS
        ? current
        : [...current, question],
    );
  }

  function generateWithAI() {
    if (!aiContext?.title?.trim()) {
      toast.error(t("titleRequired"));
      return;
    }
    startGenerate(async () => {
      const result = await generateScreeningQuestionsAction({
        title: aiContext.title,
        description: aiContext.description || null,
        keywords: aiContext.keywords,
      });
      if (!result.ok) {
        const errorKey = getJobActionErrorKey(result.code);
        if (result.reason === "not_configured") {
          toast.error(errorKey ? tErrors(errorKey) : t("setUpAi"), {
            action: { label: t("setUpAi"), onClick: () => router.push("/settings/ai") },
          });
        } else {
          toast.error(errorKey ? tErrors(errorKey) : t("generationFailed"));
        }
        return;
      }
      const fresh = result.questions.filter(
        (s) => !questions.some((q) => q.label === s.label),
      );
      setSuggestions(fresh);
      if (fresh.length === 0) toast.message(t("allSuggestionsAdded"));
    });
  }

  return (
    <div className="space-y-3">
      <input type="hidden" name="applicationQuestionsJson" value={hiddenValue} />

      {/* AI suggestions panel */}
      {suggestions.length > 0 ? (
        <div
          className="rounded-[var(--radius-inner)] bg-lime-wash p-3.5 space-y-2.5"
          style={{ animation: "fadeUp 200ms cubic-bezier(0.23,1,0.32,1) both" }}
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-[12px] font-semibold uppercase tracking-wide text-success-olive">
              {t("aiSuggestions")}
            </p>
            <button
              type="button"
              onClick={addAllSuggestions}
              className="text-[12px] font-medium text-near-ink underline-offset-2 hover:underline"
            >
              {t("addAll")}
            </button>
          </div>
          <div className="flex flex-col gap-1.5">
            {suggestions.map((s, i) => (
              <button
                key={s.label}
                type="button"
                onClick={() => addSuggestion(s)}
                style={{
                  animation: `fadeUp 180ms cubic-bezier(0.23,1,0.32,1) ${i * 35}ms both`,
                }}
                className={cn(
                  "group flex w-full items-start gap-2.5 rounded-lg border bg-background px-3 py-2.5 text-left",
                  "transition-all duration-150 hover:border-mist-border hover:bg-pure-snow active:scale-[0.99]",
                )}
              >
                <Plus className="mt-0.5 size-3.5 shrink-0 text-near-ink opacity-0 transition-opacity group-hover:opacity-100" />
                <div className="min-w-0">
                  <p className="text-sm font-medium leading-snug">{s.label}</p>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">{s.placeholder}</p>
                </div>
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="space-y-2">
        <p className="text-[12.5px] font-medium text-soft-ink">{t("commonQuestions")}</p>
        <div className="flex flex-wrap gap-1.5">
          {SCREENING_TEMPLATES.map((template) => {
            const added = questions.some((question) => question.id === template);
            return (
              <button
                key={template}
                type="button"
                disabled={added || questions.length >= MAX_JOB_QUESTIONS}
                onClick={(event) => addTemplate(template, event.currentTarget.form)}
                aria-pressed={added}
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border px-3 py-1 text-[12.5px] font-medium transition-colors",
                  added
                    ? "border-transparent bg-lime-wash text-near-ink"
                    : "border-hairline bg-pure-snow text-near-ink hover:border-mist-border disabled:opacity-50",
                )}
              >
                {added ? null : <Plus className="size-3" aria-hidden />}
                {tTemplates(`${template}.chip`)}
              </button>
            );
          })}
        </div>
      </div>

      {questions.length === 0 ? (
        <p className="rounded-[var(--radius-inner)] bg-card-inset p-4 text-sm text-soft-ink">
          {t("empty")}
        </p>
      ) : null}

      {questions.map((question, index) => (
        <div key={`${question.id}-${index}`} className="space-y-3 rounded-[var(--radius-inner)] bg-card-inset p-4">
          <div className="grid gap-3 md:grid-cols-[1fr_180px]">
            <FieldBox
              label={
                question.type === "info"
                  ? t("heading")
                  : question.type === "consent"
                    ? t("agreementTitle")
                    : t("questionLabel")
              }
            >
              <Input
                value={question.label}
                onChange={(event) => updateQuestion(index, { label: event.target.value })}
                placeholder={t("questionPlaceholder")}
                className={fieldBoxControlClassName}
              />
            </FieldBox>
            <FieldBox label={t("type")}>
              <Select
                value={question.type}
                onValueChange={(value) =>
                  updateQuestion(index, { type: value as JobQuestionType })
                }
              >
                <SelectTrigger aria-label={t("type")} className={fieldBoxSelectTriggerClassName}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {questionTypes.map((type) => (
                    <SelectItem key={type.value} value={type.value}>
                      {type.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FieldBox>
          </div>

          {question.type === "info" || question.type === "consent" ? (
            <FieldBox label={question.type === "info" ? t("text") : t("agreementDetails")}>
              <Textarea
                value={question.description ?? ""}
                onChange={(event) =>
                  updateQuestion(index, { description: event.target.value })
                }
                rows={question.type === "info" ? 4 : 6}
                placeholder={
                  question.type === "info"
                    ? t("infoPlaceholder")
                    : t("agreementPlaceholder")
                }
                className={fieldBoxControlClassName}
              />
            </FieldBox>
          ) : null}

          {question.type !== "info" && question.type !== "consent" ? <div className="grid gap-3 md:grid-cols-2">
            <FieldBox label={t("placeholder")}>
              <Input
                value={question.placeholder ?? ""}
                onChange={(event) => updateQuestion(index, { placeholder: event.target.value })}
                placeholder={t("helperPlaceholder")}
                className={fieldBoxControlClassName}
              />
            </FieldBox>
            <FieldBox label={t("minimumCharacters")}>
              <Input
                value={question.minLength ?? ""}
                onChange={(event) =>
                  updateQuestion(index, {
                    minLength: event.target.value ? Number(event.target.value) : undefined,
                  })
                }
                type="number"
                min="0"
                className={fieldBoxControlClassName}
              />
            </FieldBox>
          </div> : null}

          {question.type === "select" ? (
            <div className="grid gap-3 md:grid-cols-2">
              <FieldBox label={t("options")}>
                <Textarea
                  value={optionsToText(question.options)}
                  onChange={(event) =>
                    updateQuestion(index, { options: textToOptions(event.target.value) })
                  }
                  rows={4}
                  placeholder={t("optionsPlaceholder")}
                  className={fieldBoxControlClassName}
                />
              </FieldBox>
              <FieldBox label={t("optionDescriptions")}>
                <Textarea
                  value={descriptionsToText(question.optionDescriptions)}
                  onChange={(event) =>
                    updateQuestion(index, {
                      optionDescriptions: textToDescriptions(event.target.value),
                    })
                  }
                  rows={4}
                  placeholder={t("descriptionsPlaceholder")}
                  className={fieldBoxControlClassName}
                />
              </FieldBox>
            </div>
          ) : null}

          {question.type === "consent" ? (
            <div className="grid gap-3 md:grid-cols-2">
              <FieldBox label={t("acceptLabel")}>
                <Input
                  value={question.agreeLabel ?? t("agree")}
                  onChange={(event) => updateQuestion(index, { agreeLabel: event.target.value })}
                  className={fieldBoxControlClassName}
                />
              </FieldBox>
              <FieldBox label={t("declineLabel")}>
                <Input
                  value={question.disagreeLabel ?? t("disagree")}
                  onChange={(event) => updateQuestion(index, { disagreeLabel: event.target.value })}
                  className={fieldBoxControlClassName}
                />
              </FieldBox>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3">
            {question.type !== "info" ? (
              <label className="inline-flex items-center gap-2 text-sm font-medium">
                <Checkbox
                  checked={question.required}
                  onCheckedChange={(checked) =>
                    updateQuestion(index, { required: checked === true })
                  }
                />
                {question.type === "consent" ? t("requireAgreement") : t("required")}
              </label>
            ) : <span />}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground hover:text-destructive"
              onClick={() => removeQuestion(index)}
            >
              <Trash2 className="size-4" />
              {t("remove")}
            </Button>
          </div>
        </div>
      ))}

      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            setQuestions((current) => [...current, createQuestion(current.length)])
          }
        >
          <Plus className="size-4" />
          {t("addQuestion")}
        </Button>
        {aiContext ? (
          <AiButton
            type="button"
            size="sm"
            variant="ghost"
            onClick={generateWithAI}
            loading={isGenerating}
            loadingText={t("suggesting")}
          >
            {t("suggestWithAi")}
          </AiButton>
        ) : null}
      </div>
    </div>
  );
}
