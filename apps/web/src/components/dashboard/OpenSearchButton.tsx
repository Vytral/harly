"use client";

import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";

/** Opens the command menu, which the header owns and binds to ⌘K. */
export function OpenSearchButton() {
  const t = useTranslations("pages.dashboardRoot.notFound");
  return (
    <Button
      type="button"
      variant="outline"
      onClick={() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }))}
    >
      {t("search")}
    </Button>
  );
}
