"use client";

import { X } from "lucide-react";
import { useTranslations } from "next-intl";

import { AssistantAvatar, useHarlyAI } from "@/components/dashboard/HarlyAIContext";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * Bottom-right launcher for the AI assistant (Harly AI unless the workspace renamed it) (Deel's chat bubble). The panel opens
 * just above it; while open the mark swaps to a close glyph. Always rendered,
 * so the copilot is discoverable before AI is configured.
 */
export function HarlyAILauncher({
  open,
  onToggle,
}: {
  open: boolean;
  onToggle: () => void;
}) {
  const t = useTranslations("shell.aiLauncher");
  const { assistant } = useHarlyAI();
  const label = t(open ? "close" : "ask", { name: assistant.name });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-shell-chrome
          onClick={onToggle}
          aria-label={label}
          aria-expanded={open}
          className={cn(
            "fixed bottom-[calc(1rem+var(--tabbar-offset,0px))] right-[calc(1rem+env(safe-area-inset-right))] z-50 grid size-12 place-items-center rounded-full sm:bottom-[calc(1.25rem+var(--tabbar-offset,0px))] sm:right-[calc(1.5rem+env(safe-area-inset-right))] sm:size-[52px]",
            // White in light mode, elevated charcoal in dark; the mark carries the colour.
            "bg-pure-snow text-near-ink shadow-[var(--shadow-float)] ring-1 ring-hairline",
            "transition-[transform,background-color] duration-150 ease-out hover:scale-105 active:scale-95",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink focus-visible:ring-offset-2 focus-visible:ring-offset-warm-paper",
            "motion-reduce:transition-none motion-reduce:hover:scale-100",
          )}
        >
          <span
            className={cn(
              "col-start-1 row-start-1 grid place-items-center transition-[opacity,transform] duration-200 ease-out",
              open ? "rotate-90 scale-75 opacity-0" : "rotate-0 scale-100 opacity-100",
            )}
          >
            <AssistantAvatar
              avatarUrl={assistant.avatarUrl}
              size={28}
              className={cn("size-7", assistant.avatarUrl && "rounded-full")}
            />
          </span>
          <X
            aria-hidden="true"
            className={cn(
              "col-start-1 row-start-1 size-5 transition-[opacity,transform] duration-200 ease-out",
              open ? "rotate-0 scale-100 opacity-100" : "-rotate-90 scale-75 opacity-0",
            )}
          />
        </button>
      </TooltipTrigger>
      <TooltipContent side="left">{label}</TooltipContent>
    </Tooltip>
  );
}
