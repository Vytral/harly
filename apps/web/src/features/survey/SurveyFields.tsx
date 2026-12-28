import { getTranslations } from "next-intl/server";

const choiceClass =
  "flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl border border-hairline px-3 text-sm text-foreground has-[:checked]:border-foreground has-[:checked]:font-semibold has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring";

/** The three questions, as plain form controls: they work without scripts. */
export async function SurveyFields() {
  const t = await getTranslations("pages.candidateLinks.survey.fields");
  return (
    <div className="mb-4 space-y-5">
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-foreground">{t("rating")}</legend>
        <div className="flex gap-2">
          {[1, 2, 3, 4, 5].map((value) => (
            <label key={value} className={choiceClass}>
              <input type="radio" name="rating" value={value} required className="sr-only" />
              {value}
            </label>
          ))}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">{t("ratingScale")}</p>
      </fieldset>
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-foreground">{t("clarity")}</legend>
        <div className="flex flex-wrap gap-2">
          {(["yes", "partly", "no"] as const).map((value) => (
            <label key={value} className={choiceClass}>
              <input type="radio" name="clarity" value={value} className="sr-only" />
              {t(`clarityOptions.${value}`)}
            </label>
          ))}
        </div>
      </fieldset>
      <div>
        <label htmlFor="survey-comment" className="mb-2 block text-sm font-medium text-foreground">
          {t("comment")}
        </label>
        <textarea
          id="survey-comment"
          name="comment"
          rows={4}
          maxLength={1000}
          aria-describedby="survey-comment-note"
          className="w-full rounded-xl border border-hairline bg-background p-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        />
        <p id="survey-comment-note" className="mt-1 text-xs leading-5 text-muted-foreground">
          {t("commentNote")}
        </p>
      </div>
    </div>
  );
}
