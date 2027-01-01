import { definePortalSection } from "./slot";

export const questionsSection = definePortalSection({
  id: "questions",
  region: "aside",
  order: 30,
  Component: ({ context: { t, company } }) => (
    <p className="px-1 text-[12.5px] leading-5 text-soft-ink">
      {t("questions", { company })}
    </p>
  ),
});
