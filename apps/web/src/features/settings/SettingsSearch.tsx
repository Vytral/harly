"use client";

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Search } from "lucide-react";
import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";

import {
  SETTINGS_SECTION_LABELS,
  searchSettings,
  type SettingsEntry,
} from "./settings-index";

/** Search over the settings this viewer may open, for both the menu and the palette. */
export function useSettingsSearch(entries: readonly SettingsEntry[], query: string) {
  const t = useTranslations("shell.settingsSearch");
  const nav = useTranslations("shell.settingsNav");
  return useMemo(() => {
    const section = (item: SettingsEntry) => nav(SETTINGS_SECTION_LABELS[item.section]!);
    return searchSettings(query, entries, (key) => t(key), section).map((item) => ({
      entry: item,
      title: t(item.titleKey),
      section: section(item),
    }));
  }, [entries, query, t, nav]);
}

/**
 * A combobox over the settings. While it is empty it shows `children` (the
 * section list) where the results would go.
 */
export function SettingsSearch({
  entries,
  onSelect,
  children,
  inputRef,
}: {
  entries: readonly SettingsEntry[];
  onSelect(entry: SettingsEntry): void;
  children: ReactNode;
  inputRef?: React.RefObject<HTMLInputElement | null>;
}) {
  const t = useTranslations("shell.settingsSearch.ui");
  const id = useId();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const ownRef = useRef<HTMLInputElement>(null);
  const input = inputRef ?? ownRef;
  const results = useSettingsSearch(entries, query);
  const searching = query.trim() !== "";
  const current = results[active] ?? results[0];
  const optionId = (entry: SettingsEntry) => `${id}-${entry.id}`;

  function choose(entry: SettingsEntry) {
    setQuery("");
    setActive(0);
    onSelect(entry);
  }

  // On the window, ahead of a surrounding panel that closes on Escape.
  useEffect(() => {
    if (!searching) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.target !== input.current) return;
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
      setActive(0);
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [searching, input]);

  function move(step: number) {
    if (results.length === 0) return;
    const next = (Math.max(results.indexOf(current!), 0) + step + results.length) % results.length;
    setActive(next);
    document.getElementById(optionId(results[next]!.entry))?.scrollIntoView({ block: "nearest" });
  }

  return (
    <>
      <div className="relative mb-3">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint-ink"
        />
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-label={t("label")}
          aria-autocomplete="list"
          aria-expanded={results.length > 0}
          aria-controls={`${id}-list`}
          aria-activedescendant={current ? optionId(current.entry) : undefined}
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="go"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              move(event.key === "ArrowDown" ? 1 : -1);
            } else if (event.key === "Enter" && current) {
              event.preventDefault();
              choose(current.entry);
            }
          }}
          placeholder={t("placeholder")}
          className="h-10 w-full rounded-full border border-transparent bg-card-inset pl-9 pr-3 text-base text-near-ink placeholder:text-quiet-mist focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink lg:text-small"
        />
      </div>

      <ul id={`${id}-list`} role="listbox" aria-label={t("results")} hidden={results.length === 0}>
        {results.map((result) => (
          <li
            key={result.entry.id}
            id={optionId(result.entry)}
            role="option"
            aria-selected={result === current}
            // Focus stays in the field.
            onMouseDown={(event) => event.preventDefault()}
            onMouseMove={() => setActive(results.indexOf(result))}
            onClick={() => choose(result.entry)}
            className={cn(
              "cursor-pointer rounded-[var(--radius-inner)] px-2.5 py-2 [overflow-wrap:anywhere]",
              result === current && "bg-card-inset",
            )}
          >
            <span className="block text-body font-medium text-near-ink">{result.title}</span>
            <span className="block text-caption text-soft-ink">{result.section}</span>
          </li>
        ))}
      </ul>
      {searching && results.length === 0 ? (
        <p className="px-2.5 py-3 text-[13px] text-soft-ink [overflow-wrap:anywhere]">
          {t("noMatches", { query: query.trim() })}
        </p>
      ) : null}
      <p role="status" className="sr-only">
        {searching ? (results.length ? t("count", { count: results.length }) : t("noMatches", { query: query.trim() })) : ""}
      </p>
      {searching ? null : children}
    </>
  );
}
