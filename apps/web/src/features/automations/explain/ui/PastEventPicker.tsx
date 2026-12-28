"use client";

import { useCallback, useEffect, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";
import { LoadingState } from "@/components/ui/loading-state";

import { listPastEventsAction } from "../server-actions";
import type { PastEvent } from "../types";
import { useExplainText } from "./use-explain-text";

/** Past events of one trigger, newest first, a page at a time. */
export function PastEventPicker({ event, value, onChange }: { event: string; value: string; onChange: (id: string) => void }) {
  const text = useExplainText();
  const { t } = text;
  const [items, setItems] = useState<PastEvent[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [allowed, setAllowed] = useState(true);
  const [pending, start] = useTransition();

  const load = useCallback(
    (cursor: string | null) =>
      start(async () => {
        const page = await listPastEventsAction({ event, cursor });
        if (!page.ok) return setError(page.error);
        setError(null);
        setAllowed(page.mayUseCandidates);
        setItems((current) => (cursor && current ? [...current, ...page.items] : page.items));
        setNext(page.nextCursor);
      }),
    [event],
  );
  useEffect(() => {
    load(null);
  }, [load]);

  if (error) return <ErrorState compact title={error} onRetry={() => load(null)} />;
  if (!items) return <LoadingState label={t("events.loading")} shape="rows" count={3} />;
  if (!allowed) return <p className="text-xs text-soft-ink">{t("errors.noCandidateAccess")}</p>;
  return (
    <fieldset className="space-y-2">
      <legend className="text-xs font-medium text-foreground">{t("events.legend")}</legend>
      {items.length === 0 && !next ? <p className="text-xs text-soft-ink">{t("events.empty")}</p> : null}
      <ul className="max-h-64 space-y-1 overflow-auto">
        {items.map((item) => (
          <li key={item.id}>
            <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-hairline px-3 py-2 text-xs has-[:checked]:border-foreground/50">
              <input type="radio" name="past-event" className="mt-0.5" checked={value === item.id} onChange={() => onChange(item.id)} />
              <span className="min-w-0 break-words">
                <span className="block font-medium text-near-ink">{item.candidateName ?? item.jobTitle ?? t("events.noRecord")}</span>
                <span className="text-soft-ink">
                  {[item.candidateName ? item.jobTitle : null, text.date(item.at)].filter(Boolean).join(" · ")}
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {next ? (
        <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => load(next)}>
          {t("events.more")}
        </Button>
      ) : null}
      <p className="text-[11px] text-soft-ink">{t("events.kept")}</p>
    </fieldset>
  );
}
