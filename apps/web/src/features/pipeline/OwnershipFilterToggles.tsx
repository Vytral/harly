"use client";

import { useTranslations } from "next-intl";

import { ToggleChip } from "@/components/ui/data-table";

/** "My candidates" and "No movement" toggles shared by the board and the list. */
export function OwnershipFilterToggles({
  mine,
  overSla,
  onMineChange,
  onOverSlaChange,
}: {
  mine: boolean;
  overSla: boolean;
  onMineChange: (mine: boolean) => void;
  onOverSlaChange: (overSla: boolean) => void;
}) {
  const t = useTranslations("features.pipeline.ownershipFilters");
  return (
    <>
      <ToggleChip pressed={mine} onPressedChange={onMineChange}>
        {t("mine")}
      </ToggleChip>
      <ToggleChip pressed={overSla} onPressedChange={onOverSlaChange}>
        {t("overSla")}
      </ToggleChip>
    </>
  );
}
