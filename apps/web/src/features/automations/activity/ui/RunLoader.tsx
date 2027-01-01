"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import { ErrorState } from "@/components/ui/error-state";
import { LoadingState } from "@/components/ui/loading-state";
import { useTranslations } from "next-intl";

import { getRunDetailAction } from "../actions";
import type { RunDetail } from "../types";
import { RunDetailView } from "./RunDetailView";

type Members = { id: string; name: string }[];

/** One run on its own page, read again after anything is done to it. */
export function RunPage({ detail, members }: { detail: RunDetail; members: Members }) {
  const router = useRouter();
  return (
    <RunDetailView
      detail={detail}
      members={members}
      onChanged={() => router.refresh()}
      onBack={() => router.push("/dashboard/automations?tab=activity")}
    />
  );
}

/** A run opened inside a list, read when it opens. */
export function RunLoader({ runId, members, onChanged }: { runId: string; members: Members; onChanged(): void }) {
  const t = useTranslations("features.automations.runsTimeline");
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    getRunDetailAction(runId)
      .then((result) => {
        if (result.ok) setDetail(result.detail);
        else setError(result.error);
      })
      .catch(() => setError(t("loadFailed")));
  }, [runId, t]);
  useEffect(load, [load]);

  if (error) return <ErrorState compact description={error} />;
  if (!detail) return <LoadingState label={t("loadingRuns")} shape="timeline" />;
  return (
    <RunDetailView
      detail={detail}
      members={members}
      headingLevel={3}
      onChanged={() => {
        load();
        onChanged();
      }}
    />
  );
}
