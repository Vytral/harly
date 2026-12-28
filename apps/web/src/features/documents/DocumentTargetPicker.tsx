"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Check, ChevronsUpDown, X } from "lucide-react";

import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

import type { DocumentTarget } from "./list";
import { searchDocumentTargetsAction } from "./list-actions";

/**
 * Picks a candidate or a job. The server searches as the user types, so a large
 * workspace never sends everybody to the browser.
 */
export function DocumentTargetPicker({
  id,
  only,
  value,
  onChange,
  trigger,
  triggerClassName,
  triggerLabel,
}: {
  id?: string;
  only?: DocumentTarget["type"];
  value: DocumentTarget | null;
  onChange: (next: DocumentTarget | null) => void;
  trigger: React.ReactNode;
  triggerClassName: string;
  triggerLabel?: string;
}) {
  const t = useTranslations("features.documents.documentsHub.linkedPicker");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ query: string; options: DocumentTarget[] } | null>(null);

  useEffect(() => {
    if (!open) return;
    let current = true;
    const timer = setTimeout(() => {
      searchDocumentTargetsAction({ query, type: only })
        .catch(() => [])
        .then((options) => {
          if (current) setFound({ query, options });
        });
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [open, query, only]);

  const options = found?.options ?? [];
  const choose = (next: DocumentTarget | null) => {
    onChange(next);
    setOpen(false);
  };

  return (
    // Modal, so the list scrolls when the picker sits inside a dialog.
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <button type="button" id={id} aria-label={triggerLabel} className={triggerClassName}>
          {trigger}
          <ChevronsUpDown className="size-3.5 shrink-0 text-quiet-mist" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 max-w-[calc(100vw-2rem)] p-0">
        <Command shouldFilter={false}>
          <CommandInput value={query} onValueChange={setQuery} placeholder={t("searchPlaceholder")} />
          <CommandList>
            {found && found.query === query ? <CommandEmpty>{t("nothingFound")}</CommandEmpty> : null}
            {value ? (
              <CommandGroup>
                <CommandItem onSelect={() => choose(null)}>
                  <X className="size-4" />
                  {t("clearSelection")}
                </CommandItem>
              </CommandGroup>
            ) : null}
            {(["candidate", "job"] as const).map((type) => {
              const group = options.filter((option) => option.type === type);
              return group.length ? (
                <CommandGroup key={type} heading={type === "candidate" ? t("candidates") : t("jobs")}>
                  {group.map((option) => (
                    <CommandItem key={option.id} value={option.id} onSelect={() => choose(option)}>
                      <span className="min-w-0 flex-1 truncate">{option.label}</span>
                      {value?.id === option.id ? <Check className="size-4" /> : null}
                    </CommandItem>
                  ))}
                </CommandGroup>
              ) : null;
            })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
