"use client";

import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";

function Toggle({
  pressed,
  onPressedChange,
  children,
}: {
  pressed: boolean;
  onPressedChange: (pressed: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={() => onPressedChange(!pressed)}
      className={cn(
        "h-9 shrink-0 rounded-full px-3.5 text-[13px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-near-ink",
        pressed
          ? "bg-near-ink text-pure-snow"
          : "bg-soft-kraft text-soft-ink hover:bg-row-wash hover:text-near-ink",
      )}
    >
      {children}
    </button>
  );
}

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
      <Toggle pressed={mine} onPressedChange={onMineChange}>
        {t("mine")}
      </Toggle>
      <Toggle pressed={overSla} onPressedChange={onOverSlaChange}>
        {t("overSla")}
      </Toggle>
    </>
  );
}
