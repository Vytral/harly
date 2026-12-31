"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Check, ChevronsUpDown, Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

import { departmentKey } from "./department";

type DepartmentComboboxProps = {
  name: string;
  departments: string[];
  defaultValue?: string | null;
  className?: string;
};

/**
 * Select an existing department or create a new one inline. The chosen value is
 * written to a hidden input so the existing server action stays unchanged.
 */
export function DepartmentCombobox({
  name,
  departments,
  defaultValue,
  className,
}: DepartmentComboboxProps) {
  const t = useTranslations("jobs.departmentCombobox");
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(defaultValue ?? "");
  const [query, setQuery] = useState("");

  const trimmed = query.trim();
  // "engineering" is the existing "Engineering", so it is offered as that
  // spelling and never as a new department.
  const exactExists = departments.some(
    (d) => departmentKey(d) === departmentKey(trimmed),
  );

  function choose(next: string) {
    setValue(next);
    setQuery("");
    setOpen(false);
  }

  return (
    <>
      <input type="hidden" name={name} value={value} />
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            role="combobox"
            aria-label={`${t("label")}: ${value || t("selectOrCreate")}`}
            aria-expanded={open}
            className={cn("h-10 w-full justify-between rounded-lg bg-card px-3.5 font-normal", className)}
          >
            <span className={cn("truncate", !value && "text-muted-foreground")}>
              {value || t("selectOrCreate")}
            </span>
            <ChevronsUpDown className="size-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-(--radix-popover-trigger-width) p-0"
        >
          <Command>
            <CommandInput
              placeholder={t("searchOrCreate")}
              value={query}
              onValueChange={setQuery}
            />
            <CommandList>
              <CommandEmpty className="py-3 text-center text-sm text-muted-foreground">
                {t("createHint")}
              </CommandEmpty>
              {departments.length > 0 ? (
                <CommandGroup heading={t("existing")}>
                  {departments.map((d) => (
                    <CommandItem key={d} value={d} onSelect={() => choose(d)}>
                      <Check
                        className={cn(
                          "size-4",
                          value === d ? "opacity-100" : "opacity-0",
                        )}
                      />
                      {d}
                    </CommandItem>
                  ))}
                </CommandGroup>
              ) : null}
              {trimmed && !exactExists ? (
                <CommandGroup heading={t("createNew")}>
                  <CommandItem value={trimmed} onSelect={() => choose(trimmed)}>
                    <Plus className="size-4" />
                    {t("createNamed", { name: trimmed })}
                  </CommandItem>
                </CommandGroup>
              ) : null}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </>
  );
}
