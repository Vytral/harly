"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, Plus, SlidersHorizontal, X } from "lucide-react";

import { useShortcut } from "@/components/dashboard/shortcuts/useShortcut";
import { Button } from "@/components/ui/button";
import { FilterBar, SearchPill, ToggleChip } from "@/components/ui/data-table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SidePanel, SidePanelClose } from "@/components/ui/side-panel";
import { filterValues, type FilterValue } from "@/components/ui/url-filters";
import { cn } from "@/lib/utils";

type Base<K> = {
  key: K;
  label: string;
  /** Hidden behind "Add filter" until it has a value. */
  optional?: boolean;
};

export type FilterDef<K extends string = string> = Base<K> &
  (
    | {
        kind: "select";
        options: { value: string; label: string }[];
        multiple?: boolean;
        /** The value that means "no filter"; single selects without one get "All". */
        neutral?: string;
        /** Options are still on their way (lazy facets, see `onOpen`). */
        loading?: boolean;
      }
    | { kind: "toggle" }
    | { kind: "date" }
    | { kind: "number"; min?: number }
  );

export type FiltersProps<K extends string = string> = {
  search?: { key: K; label: string; placeholder: string; debounceMs?: number };
  filters: FilterDef<K>[];
  values: Partial<Record<K, FilterValue>>;
  /** `null` removes the filter. A toggle that is on is `["1"]`. */
  onChange(key: K, value: string[] | null): void;
  onClear(): void;
  /** A filter's options are about to show. */
  onOpen?(key: K): void;
  /** View toggle, export. */
  end?: ReactNode;
};

const SEARCH_THRESHOLD = 8;

export function activeValues(def: FilterDef, value: FilterValue): string[] {
  const neutral = def.kind === "select" ? def.neutral : undefined;
  return filterValues(value).filter((item) => item !== neutral);
}

export function Filters<K extends string>({
  search,
  filters,
  values,
  onChange,
  onClear,
  onOpen,
  end,
}: FiltersProps<K>) {
  const t = useTranslations("ui.filters");
  const [panel, setPanel] = useState(false);
  const [added, setAdded] = useState<{ key: K; open: boolean }[]>([]);
  const count = filters.filter((def) => activeValues(def, values[def.key]).length > 0).length;
  const searching = search !== undefined && filterValues(values[search.key]).length > 0;
  const shown = filters.filter(
    (def) => !def.optional || activeValues(def, values[def.key]).length > 0 || added.some((a) => a.key === def.key),
  );
  const hidden = filters.filter((def) => !shown.includes(def));
  const clear = () => {
    setAdded([]);
    onClear();
  };

  return (
    <FilterBar className="max-sm:flex-wrap max-sm:overflow-visible">
      {search ? (
        <FilterSearch
          label={search.label}
          placeholder={search.placeholder}
          debounceMs={search.debounceMs}
          value={filterValues(values[search.key])[0] ?? ""}
          onChange={(next) => onChange(search.key, next ? [next] : null)}
        />
      ) : null}

      <div className="contents max-sm:hidden">
        {shown.map((def) => (
          <FilterControl
            key={def.key}
            def={def}
            value={activeValues(def, values[def.key])}
            onChange={(next) => onChange(def.key, next)}
            onOpen={onOpen ? () => onOpen(def.key) : undefined}
            defaultOpen={added.some((a) => a.key === def.key && a.open)}
          />
        ))}
        {hidden.length > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="sm" className="rounded-full">
                <Plus aria-hidden />
                {t("add")}
              </Button>
            </DropdownMenuTrigger>
            {/* The new chip takes focus, not the trigger that may be gone. */}
            <DropdownMenuContent align="start" onCloseAutoFocus={(event) => event.preventDefault()}>
              {hidden.map((def) => (
                <DropdownMenuItem
                  key={def.key}
                  onSelect={() => {
                    onOpen?.(def.key);
                    setAdded((current) => [...current, { key: def.key, open: true }]);
                  }}
                >
                  {def.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {count > 0 || searching ? (
          <Button type="button" variant="ghost" size="sm" className="rounded-full" onClick={clear}>
            <X aria-hidden />
            {t("clear")}
          </Button>
        ) : null}
      </div>

      {filters.length > 0 ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="rounded-full sm:hidden"
          aria-haspopup="dialog"
          aria-expanded={panel}
          onClick={() => {
            for (const def of filters) onOpen?.(def.key);
            setPanel(true);
          }}
        >
          <SlidersHorizontal aria-hidden />
          {t("button", { count })}
        </Button>
      ) : null}

      {end ? <div className="ms-auto flex items-center gap-2">{end}</div> : null}

      <SidePanel
        open={panel}
        onOpenChange={setPanel}
        title={t("title")}
        footer={
          <>
            <Button type="button" variant="outline" onClick={clear} disabled={count === 0 && !searching}>
              {t("clear")}
            </Button>
            <SidePanelClose>
              <Button type="button">{t("done")}</Button>
            </SidePanelClose>
          </>
        }
      >
        <div className="space-y-5">
          {filters.map((def) => (
            <FilterField
              key={def.key}
              def={def}
              value={activeValues(def, values[def.key])}
              onChange={(next) => onChange(def.key, next)}
              showLegend
            />
          ))}
        </div>
      </SidePanel>
    </FilterBar>
  );
}

function FilterSearch({
  label,
  placeholder,
  debounceMs = 300,
  value,
  onChange,
}: {
  label: string;
  placeholder: string;
  debounceMs?: number;
  value: string;
  onChange(next: string): void;
}) {
  const [draft, setDraft] = useState(value);
  const [seen, setSeen] = useState(value);
  const [sent, setSent] = useState(value);
  const [composing, setComposing] = useState(false);
  // Back, a saved view or "clear" changed the URL: show what it says now.
  if (value !== seen) {
    setSeen(value);
    if (value !== sent) {
      setSent(value);
      setDraft(value);
    }
  }

  const submit = () => {
    if (draft === value) return;
    setSent(draft);
    onChange(draft);
  };

  useEffect(() => {
    if (composing || draft === sent) return;
    const timer = setTimeout(() => {
      setSent(draft);
      onChange(draft);
    }, debounceMs);
    return () => clearTimeout(timer);
  }, [draft, sent, composing, debounceMs, onChange]);

  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  useShortcut("list.search", () => root?.querySelector("input")?.focus());

  return (
    <div
      ref={setRoot}
      className="w-full sm:w-auto"
      onCompositionStart={() => setComposing(true)}
      onCompositionEnd={() => setComposing(false)}
    >
      <SearchPill value={draft} onChange={setDraft} onSubmit={submit} label={label} placeholder={placeholder} />
    </div>
  );
}

const chip =
  "inline-flex h-8 max-w-full shrink-0 items-center gap-1.5 rounded-full border bg-card px-3 text-small font-medium outline-none transition-colors hover:bg-card-inset focus-visible:ring-2 focus-visible:ring-near-ink/60";

function FilterControl({
  def,
  value,
  onChange,
  onOpen,
  defaultOpen,
}: {
  def: FilterDef;
  value: string[];
  onChange(next: string[] | null): void;
  onOpen?(): void;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen ?? false);

  if (def.kind === "toggle") {
    return (
      <ToggleChip pressed={value.length > 0} onPressedChange={(next) => onChange(next ? ["1"] : null)}>
        {def.label}
      </ToggleChip>
    );
  }

  const first = def.kind === "select" ? (def.options.find((o) => o.value === value[0])?.label ?? value[0]) : value[0];

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) onOpen?.();
      }}
    >
      <PopoverTrigger asChild>
        <button type="button" className={cn(chip, value.length > 0 ? "border-near-ink" : "border-mist-border")}>
          <span className="truncate text-soft-ink">{def.label}</span>
          {first !== undefined ? <span className="max-w-32 truncate text-near-ink">{first}</span> : null}
          {value.length > 1 ? <span className="tabular-nums text-near-ink">+{value.length - 1}</span> : null}
          <ChevronDown aria-hidden className="size-3.5 shrink-0 text-soft-ink" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label={def.label} className="max-h-80 w-64 overflow-y-auto p-2">
        <FilterField def={def} value={value} onChange={onChange} />
      </PopoverContent>
    </Popover>
  );
}

/** The inputs of one filter, shared by the popover and the mobile panel. */
export function FilterField({
  def,
  value,
  onChange,
  showLegend = false,
}: {
  def: FilterDef;
  value: string[];
  onChange(next: string[] | null): void;
  showLegend?: boolean;
}) {
  const t = useTranslations("ui.filters");
  const name = useId();
  const [query, setQuery] = useState("");
  const row =
    "flex min-h-8 cursor-pointer items-start gap-2.5 rounded-[var(--radius-inner)] px-2 py-1.5 text-small text-near-ink hover:bg-card-inset";
  const box = "mt-0.5 size-4 shrink-0 cursor-pointer accent-[var(--near-ink)]";

  if (def.kind === "toggle") {
    return (
      <label className={row}>
        <input
          type="checkbox"
          className={box}
          checked={value.length > 0}
          onChange={(event) => onChange(event.target.checked ? ["1"] : null)}
        />
        {def.label}
      </label>
    );
  }

  if (def.kind === "date" || def.kind === "number") {
    return (
      <label className="flex flex-col gap-1.5 text-small text-near-ink">
        <span className={cn("px-0.5 font-medium", !showLegend && "sr-only")}>{def.label}</span>
        <Input
          type={def.kind}
          min={def.kind === "number" ? (def.min ?? 0) : undefined}
          defaultValue={value[0] ?? ""}
          // Remount when the URL changes under it.
          key={value[0] ?? ""}
          onBlur={(event) => onChange(event.target.value ? [event.target.value] : null)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            const next = event.currentTarget.value;
            onChange(next ? [next] : null);
          }}
        />
      </label>
    );
  }

  const needle = query.trim().toLocaleLowerCase();
  const options = needle
    ? def.options.filter((option) => option.label.toLocaleLowerCase().includes(needle))
    : def.options;
  const toggle = (option: string) =>
    onChange(
      def.multiple
        ? value.includes(option)
          ? value.filter((item) => item !== option).length > 0
            ? value.filter((item) => item !== option)
            : null
          : [...value, option]
        : option === def.neutral
          ? null
          : [option],
    );

  return (
    <fieldset className="min-w-0">
      <legend className={cn("px-0.5 pb-1.5 text-small font-medium text-near-ink", !showLegend && "sr-only")}>
        {def.label}
      </legend>
      {def.options.length > SEARCH_THRESHOLD ? (
        <Input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={t("searchOptions", { label: def.label })}
          placeholder={t("searchOptions", { label: def.label })}
          className="mb-1 h-8 text-base sm:text-small"
        />
      ) : null}
      {def.loading ? (
        <p role="status" className="px-2 py-1.5 text-small text-soft-ink">
          {t("loading")}
        </p>
      ) : options.length === 0 ? (
        <p role="status" className="px-2 py-1.5 text-small text-soft-ink">
          {t("noOptions")}
        </p>
      ) : (
        <>
          {!def.multiple && def.neutral === undefined ? (
            <label className={row}>
              <input type="radio" name={name} className={box} checked={value.length === 0} onChange={() => onChange(null)} />
              {t("all")}
            </label>
          ) : null}
          {options.map((option) => (
            <label key={option.value} className={row}>
              <input
                type={def.multiple ? "checkbox" : "radio"}
                name={name}
                className={box}
                checked={value.includes(option.value) || (value.length === 0 && option.value === def.neutral)}
                onChange={() => toggle(option.value)}
              />
              <span className="min-w-0 break-words">{option.label}</span>
            </label>
          ))}
        </>
      )}
    </fieldset>
  );
}
